import type { Playbook } from '../shared/playbook'
import { PLAYBOOKS } from '../shared/playbooks'
import { GOALS, type GoalId } from '../shared/profile'
import type { Release, ReleaseOverrides, ReleaseToday, ReleaseWithPlan, StartRelease } from '../shared/release'
import {
  buildPlan,
  checkReleaseDay,
  isCadence,
  isCalendarDate,
  hiddenSteps,
  localDay,
  playbookStepId,
  rebuildPostingDays,
  type BudgetSplit,
  type Cadence,
  type NewRelease,
  type PlanStep,
  type PlanStepStatus,
  type ReleasePlan
} from '../shared/release-plan'
import { applyProposals, type BudgetBoost, type ProposalChange } from '../shared/proposals'
import { applyStepAction, markMissed, moveReleaseDay, type StepAction } from '../shared/release-plan-actions'
import { isSubgenreId } from '../shared/subgenres'
import type { SuiteDatabase } from './db/database'
import type { ProfileStore } from './profile'
import type { TrackLibrary } from './tracks'

export interface ReleaseStore {
  /** Builds the plan from the newest playbook and saves the release with its steps. */
  start(input: StartRelease): ReleaseWithPlan
  /** A release and its plan, read through the playbook version that built it. Null if unknown. */
  get(releaseId: number): ReleaseWithPlan | null
  /** Every release, newest first. */
  list(): Release[]
  /** Sets the release's posting cadence and rebuilds its posting days from today on. */
  setCadence(releaseId: number, cadence: Cadence): ReleaseWithPlan
  /**
   * Brings a release up to today (open steps that passed become missed, a missed hard deadline
   * drops what depends on it), saves that, and returns it. Null if unknown.
   */
  openToday(releaseId: number): ReleaseToday | null
  /** Ticks off, skips, moves or reopens one step, then brings the plan up to today. */
  actOnStep(releaseId: number, stepId: string, action: StepAction): ReleaseToday
  /** Moves release day: every step shifts, done steps stay done. Then brings the plan up to today. */
  moveReleaseDay(releaseId: number, newDay: string): ReleaseToday
  /**
   * Applies accepted R+7 proposals through the plan engine and saves the new plan: added and moved
   * steps, a changed cadence and held-back budget spent. Throws if one can't be applied.
   */
  applyProposals(releaseId: number, accepted: ProposalChange[]): ReleaseToday
  /** Closes a release (the R+28 retrospective is written): reminders stop for it. */
  close(releaseId: number): void
}

export interface ReleaseStoreDeps {
  tracks: TrackLibrary
  profile: ProfileStore
  /** Every playbook version the app ships; the newest builds new plans. */
  playbooks?: readonly Playbook[]
  now?: () => Date
  /** The owner's calendar day, YYYY-MM-DD. Defaults to the local day of now(). */
  today?: () => string
}

interface ReleaseRow {
  id: number
  track_id: number
  track_title: string
  release_day: string
  playbook_version: number
  subgenre_override: string | null
  budget_override: number | null
  goal_override: string | null
  status: 'active' | 'closed'
  started_at: string
  planned_on: string | null
  compressed: number
  cadence: string | null
  hidden_steps: string
  budget_boosts: string
}

interface PlanStepRow {
  step_id: string
  offset_days: number
  due_date: string
  hard_deadline: number
  status: PlanStepStatus
  moved_from: string | null
}

const SELECT_RELEASE = `
  SELECT r.*, t.title AS track_title FROM releases r JOIN tracks t ON t.id = r.track_id
`

export function createReleaseStore(
  db: SuiteDatabase,
  { tracks, profile, playbooks = PLAYBOOKS, now = () => new Date(), today = () => localDay(now()) }: ReleaseStoreDeps
): ReleaseStore {
  if (playbooks.length === 0) throw new Error('The Release Assistant needs at least one playbook')
  const newest = playbooks.reduce((a, b) => (b.version > a.version ? b : a))

  const insertRelease = db.prepare(`
    INSERT INTO releases (
      track_id, release_day, playbook_version, subgenre_override, budget_override, goal_override,
      started_at, planned_on, compressed, hidden_steps
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const updateHidden = db.prepare('UPDATE releases SET hidden_steps = ? WHERE id = ?')
  const updateCadence = db.prepare('UPDATE releases SET cadence = ? WHERE id = ?')
  const updatePosition = db.prepare('UPDATE plan_steps SET position = ? WHERE release_id = ? AND step_id = ?')
  const insertStep = db.prepare(`
    INSERT INTO plan_steps (release_id, position, step_id, offset_days, due_date, hard_deadline, status, moved_from)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const readRelease = db.prepare(`${SELECT_RELEASE} WHERE r.id = ?`)
  const readAll = db.prepare(`${SELECT_RELEASE} ORDER BY r.started_at DESC, r.id DESC`)
  const readSteps = db.prepare('SELECT * FROM plan_steps WHERE release_id = ? ORDER BY position')
  const updateReleaseDay = db.prepare('UPDATE releases SET release_day = ? WHERE id = ?')
  const updateStep = db.prepare(`
    UPDATE plan_steps SET position = ?, due_date = ?, status = ?, moved_from = ? WHERE release_id = ? AND step_id = ?
  `)
  const readStepIds = db.prepare('SELECT step_id FROM plan_steps WHERE release_id = ?')
  const deleteStep = db.prepare('DELETE FROM plan_steps WHERE release_id = ? AND step_id = ?')
  const updateBoosts = db.prepare('UPDATE releases SET budget_boosts = ? WHERE id = ?')
  const updateStatus = db.prepare('UPDATE releases SET status = ? WHERE id = ?')

  const transaction = (work: () => void) => {
    db.exec('BEGIN')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /** Saves a plan's steps over what is stored: drops the gone, adds the new, keeps the order. */
  const saveSteps = (releaseId: number, before: PlanStep[], after: PlanStep[]) => {
    const afterIds = new Set(after.map((s) => s.stepId))
    const beforeIds = new Set(before.map((s) => s.stepId))
    for (const s of before) if (!afterIds.has(s.stepId)) deleteStep.run(releaseId, s.stepId)
    after.forEach((s, position) => {
      if (beforeIds.has(s.stepId)) updatePosition.run(position, releaseId, s.stepId)
      else insertStep.run(releaseId, position, s.stepId, s.offset, s.dueDate, s.hardDeadline ? 1 : 0, s.status, s.movedFrom)
    })
  }

  const find = (releaseId: number): { row: ReleaseRow; playbook: Playbook } | null => {
    const row = readRelease.get(releaseId) as unknown as ReleaseRow | undefined
    if (!row) return null
    const playbook = playbooks.find((p) => p.version === row.playbook_version)
    if (!playbook) {
      throw new Error(
        `This release was planned with playbook version ${row.playbook_version}, which this version of the app doesn’t have`
      )
    }
    return { row, playbook }
  }

  const get = (releaseId: number): ReleaseWithPlan | null => {
    const found = find(releaseId)
    if (!found) return null
    const { row, playbook } = found
    const stored = (readSteps.all(releaseId) as unknown as PlanStepRow[]).map((s) => toPlanStep(s, playbook))
    // Rebuilt from the same inputs, so warnings, budget and cadence read the same every time,
    // and steps the owner has since qualified for (Marquee, Showcase) join the plan.
    const rebuilt = buildPlan(playbook, profile.get(), newRelease(row))
    const hidden: string[] = JSON.parse(row.hidden_steps)
    const steps = withNewlyEligible(stored, rebuilt.steps, hidden)
    if (steps.length !== stored.length) {
      const shown = new Set(steps.map((s) => s.step.id))
      transaction(() => {
        saveSteps(releaseId, stored, steps)
        updateHidden.run(JSON.stringify(hidden.filter((id) => !shown.has(id))), releaseId)
      })
    }
    return { release: toRelease(row), plan: { ...rebuilt, steps, budget: withBoosts(rebuilt.budget, row.budget_boosts) } }
  }

  /** Saves a changed plan: release day, each step's dates and status, and steps it dropped. */
  const save = (releaseId: number, plan: ReleasePlan): void => {
    const kept = new Set(plan.steps.map((s) => s.stepId))
    db.exec('BEGIN')
    try {
      updateReleaseDay.run(plan.releaseDay, releaseId)
      plan.steps.forEach((s, position) => {
        updateStep.run(position, s.dueDate, s.status, s.movedFrom, releaseId, s.stepId)
      })
      for (const { step_id } of readStepIds.all(releaseId) as unknown as { step_id: string }[]) {
        if (!kept.has(step_id)) deleteStep.run(releaseId, step_id)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /** Applies a change to a release's plan, brings it up to today, saves and returns it. */
  const change = (releaseId: number, edit: (plan: ReleasePlan) => ReleasePlan): ReleaseToday | null => {
    const current = get(releaseId)
    if (!current) return null
    const day = today()
    const { plan, lost } = markMissed(edit(current.plan), day)
    if (plan !== current.plan) save(releaseId, plan)
    return { ...(get(releaseId) as ReleaseWithPlan), today: day, lost }
  }

  const mustChange = (releaseId: number, edit: (plan: ReleasePlan) => ReleasePlan): ReleaseToday => {
    const result = change(releaseId, edit)
    if (!result) throw new Error(`No release with id ${releaseId}`)
    return result
  }

  return {
    start({ trackId, releaseDay, overrides: input = {}, compress = false }) {
      if (!tracks.get(trackId)) throw new Error(`No track with id ${trackId}`)
      if (!isCalendarDate(releaseDay)) throw new Error('Pick a release day (year, month and day)')
      const day = today()
      if (releaseDay < day) throw new Error('Pick a release day from today on')
      const shortNotice = checkReleaseDay(releaseDay, day).find((w) => w.kind === 'short-notice')
      if (shortNotice && !compress) {
        throw new Error(
          `${shortNotice.message} The first Friday that still works is ${shortNotice.suggestedDay}.`
        )
      }
      const overrides = checkOverrides(input)
      const plan = buildPlan(newest, profile.get(), { releaseDay, today: day, compress, overrides })

      let releaseId = 0
      transaction(() => {
        releaseId = Number(
          insertRelease.run(
            trackId,
            releaseDay,
            plan.playbookVersion,
            overrides.subgenre,
            overrides.budget,
            overrides.goal,
            now().toISOString(),
            day,
            plan.compressed ? 1 : 0,
            JSON.stringify(hiddenSteps(newest, profile.get(), overrides))
          ).lastInsertRowid
        )
        saveSteps(releaseId, [], plan.steps)
      })
      return get(releaseId) as ReleaseWithPlan
    },
    get,
    setCadence(releaseId, cadence) {
      if (!isCadence(cadence)) throw new Error('Set each posting cadence to 0 to 7 posts a week')
      const current = get(releaseId)
      const found = find(releaseId)
      if (!current || !found) throw new Error(`No release with id ${releaseId}`)
      const next = rebuildPostingDays(current.plan, found.playbook, cadence, today())
      transaction(() => {
        updateCadence.run(JSON.stringify(cadence), releaseId)
        saveSteps(releaseId, current.plan.steps, next.steps)
      })
      return get(releaseId) as ReleaseWithPlan
    },
    list() {
      return (readAll.all() as unknown as ReleaseRow[]).map(toRelease)
    },
    openToday: (releaseId) => change(releaseId, (plan) => plan),
    actOnStep: (releaseId, stepId, action) => mustChange(releaseId, (plan) => applyStepAction(plan, stepId, action)),
    moveReleaseDay: (releaseId, newDay) => mustChange(releaseId, (plan) => moveReleaseDay(plan, newDay)),
    applyProposals(releaseId, accepted) {
      const current = get(releaseId)
      const found = find(releaseId)
      if (!current || !found) throw new Error(`No release with id ${releaseId}`)
      const next = applyProposals(current.plan, found.playbook, accepted, today())
      transaction(() => {
        if (JSON.stringify(next.cadence) !== JSON.stringify(current.plan.cadence)) {
          updateCadence.run(JSON.stringify(next.cadence), releaseId)
        }
        updateBoosts.run(JSON.stringify(next.budget.boosts ?? []), releaseId)
        saveSteps(releaseId, current.plan.steps, next.steps)
        // Moved steps keep their row; their new day and status are saved here.
        next.steps.forEach((s, position) => updateStep.run(position, s.dueDate, s.status, s.movedFrom, releaseId, s.stepId))
      })
      return mustChange(releaseId, (plan) => plan)
    },
    close(releaseId) {
      if (!find(releaseId)) throw new Error(`No release with id ${releaseId}`)
      updateStatus.run('closed', releaseId)
    }
  }
}

/** What buildPlan needs to rebuild a stored release's plan exactly as it was built. */
function newRelease(row: ReleaseRow): NewRelease {
  const cadence: unknown = row.cadence === null ? null : JSON.parse(row.cadence)
  return {
    releaseDay: row.release_day,
    ...(row.planned_on === null ? {} : { today: row.planned_on }),
    compress: row.compressed === 1,
    overrides: toRelease(row).overrides,
    ...(isCadence(cadence) ? { cadence } : {})
  }
}

/**
 * Steps hidden when the plan was built that the rebuilt plan now has (the owner qualifies),
 * put in date order among the stored ones. Steps the plan dropped for other reasons stay out.
 */
function withNewlyEligible(stored: PlanStep[], rebuilt: PlanStep[], hidden: string[]): PlanStep[] {
  const have = new Set(stored.map((s) => s.stepId))
  const added = rebuilt.filter((s) => hidden.includes(s.stepId) && !have.has(s.stepId))
  const steps = [...stored]
  for (const s of added) {
    const at = steps.findIndex((t) => t.dueDate > s.dueDate)
    steps.splice(at === -1 ? steps.length : at, 0, s)
  }
  return steps
}

/** The budget split with the boosts accepted proposals spent taken out of the held-back money. */
function withBoosts(budget: BudgetSplit, stored: string): BudgetSplit {
  const boosts = JSON.parse(stored) as BudgetBoost[]
  if (boosts.length === 0) return budget
  const spent = boosts.reduce((sum, b) => sum + b.amount, 0)
  return { ...budget, heldBack: Math.round((budget.heldBack - spent) * 100) / 100, boosts }
}

function checkOverrides(input: Partial<ReleaseOverrides>): ReleaseOverrides {
  const subgenre = input.subgenre ?? null
  if (subgenre !== null && !isSubgenreId(subgenre)) throw new Error(`Unknown subgenre: ${String(subgenre)}`)
  const goal = input.goal ?? null
  if (goal !== null && !GOALS.some((g) => g.id === goal)) throw new Error(`Unknown goal: ${String(goal)}`)
  const budget = input.budget ?? null
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) throw new Error('Budget must be 0 or more')
  return { subgenre, budget: budget === null ? null : Math.round(budget * 100) / 100, goal }
}

function toRelease(row: ReleaseRow): Release {
  return {
    id: row.id,
    trackId: row.track_id,
    trackTitle: row.track_title,
    releaseDay: row.release_day,
    playbookVersion: row.playbook_version,
    overrides: {
      subgenre: isSubgenreId(row.subgenre_override) ? row.subgenre_override : null,
      budget: row.budget_override,
      goal: row.goal_override as GoalId | null
    },
    status: row.status,
    startedAt: row.started_at
  }
}

function toPlanStep(row: PlanStepRow, playbook: Playbook): PlanStep {
  const step = playbook.steps.find((s) => s.id === playbookStepId(row.step_id))
  if (!step) throw new Error(`Playbook version ${playbook.version} has no step "${row.step_id}"`)
  return {
    stepId: row.step_id,
    offset: row.offset_days,
    dueDate: row.due_date,
    phase: step.phase,
    hardDeadline: row.hard_deadline === 1,
    status: row.status,
    movedFrom: row.moved_from,
    step
  }
}
