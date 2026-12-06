import { PHASES, type Eligibility, type PhaseId, type Playbook, type PlaybookStep } from './playbook'
import { DEFAULT_GOAL, type ArtistProfile, type GoalId } from './profile'
import type { BudgetBoost } from './proposals'
import type { ReleaseOverrides } from './release'
import type { SubgenreId } from './subgenres'

/**
 * The plan engine (see #45): pure, no I/O. Turns the playbook, the artist profile and a release
 * into a dated release plan. All dates are calendar days (YYYY-MM-DD), counted from release day.
 */

/** What the owner picks when starting a release. */
export interface NewRelease {
  /** YYYY-MM-DD; a Friday in a normal release. */
  releaseDay: string
  /**
   * The day the plan is built, YYYY-MM-DD. Turns on the Friday and short-notice checks; without
   * it the plan is built as if there were time for everything.
   */
  today?: string
  /** At short notice, build the compressed plan the owner agreed to. Ignored with enough notice. */
  compress?: boolean
  /** Per-release choices that win over the artist profile; null or missing uses the profile. */
  overrides?: Partial<ReleaseOverrides>
  /** Posts a week per stretch of the plan; DEFAULT_CADENCE when missing. */
  cadence?: Cadence
}

export type PlanStepStatus = 'open' | 'done' | 'skipped' | 'missed'

/** One dated step of a release plan, with the playbook step it came from. */
export interface PlanStep {
  /** The playbook step id. */
  stepId: string
  /** Days from release day: −28 is four weeks before. */
  offset: number
  /** YYYY-MM-DD. */
  dueDate: string
  phase: PhaseId
  hardDeadline: boolean
  status: PlanStepStatus
  /** The due date before the owner moved the step; null if never moved. */
  movedFrom: string | null
  /** The fixed What/Why/How, tag, lane and so on, from the playbook version that built the plan. */
  step: PlaybookStep
}

export interface ReleasePlan {
  releaseDay: string
  playbookVersion: number
  /** In date order; steps on the same day keep playbook order. */
  steps: PlanStep[]
  /** Release-day rules the chosen day breaks, worked out on the day the plan was built. */
  warnings: PlanWarning[]
  /** True when the plan was built at short notice without the pitch-dependent steps. */
  compressed: boolean
  /** The posting cadence the posting days were made from. */
  cadence: Cadence
  /** The release's budget (override, else the profile's, else $0) and how it is split. */
  budget: BudgetSplit
  /** The subgenre and goal drafts and proposals use: the release's override, else the profile's. */
  subgenre: SubgenreId | null
  goal: GoalId
}

/** In US dollars. Paid placement is never part of it: curator reviews buy listens, not playlist spots. */
export interface BudgetSplit {
  total: number
  /** SubmitHub or Groover reviews around R−14. */
  curatorReviews: number
  /** A DJ promo pool on release day. */
  djPool: number
  /** Kept for a boost once something starts working (the R+7 check-in can propose spending it). */
  heldBack: number
  /** What accepted R+7 proposals spent from the held-back budget; missing when nothing was spent. */
  boosts?: BudgetBoost[]
}

/** The default split: about $50 for curator reviews and $10 for a DJ pool, scaled down below $60. */
export function splitBudget(total: number): BudgetSplit {
  const curatorReviews = total >= 60 ? 50 : Math.round((total * 5) / 6)
  const djPool = total >= 60 ? 10 : Math.round(total - curatorReviews)
  const heldBack = Math.round((total - curatorReviews - djPool) * 100) / 100
  return { total, curatorReviews, djPool, heldBack }
}

/** Which outreach steps the budget lines pay for. */
const BUDGET_STEPS: Record<string, keyof Omit<BudgetSplit, 'total' | 'heldBack' | 'boosts'>> = {
  'curator-reviews': 'curatorReviews',
  'dj-promo-pool': 'djPool'
}

/** The dollars set aside for a step, or null for a step the budget doesn't pay for. */
export function stepBudget(plan: ReleasePlan, stepId: string): number | null {
  const line = BUDGET_STEPS[playbookStepId(stepId)]
  return line ? plan.budget[line] : null
}

export function buildPlan(playbook: Playbook, profile: ArtistProfile, release: NewRelease): ReleasePlan {
  const { releaseDay, today } = release
  const warnings = today ? checkReleaseDay(releaseDay, today) : []
  const compressed = Boolean(today && release.compress && isShortNotice(releaseDay, today))

  const budget = release.overrides?.budget ?? profile.budgetPerRelease

  const cadence = release.cadence ?? DEFAULT_CADENCE

  const eligible: Playbook = {
    ...playbook,
    steps: playbook.steps.filter((s) => isEligible(s.eligibility, profile, budget))
  }
  const posting = postingSteps(eligible, cadence, releaseDay)
  // Posting days stand where their playbook step stands, so same-day steps keep playbook order.
  let steps = eligible.steps.flatMap((s) =>
    isPostingStep(s.id) ? posting.filter((p) => p.step.id === s.id) : [planStep(s, releaseDay)]
  )
  if (compressed && today) steps = compress(steps, playbook, releaseDay, today)
  // Array sort is stable, so steps on the same day keep playbook order.
  steps.sort((a, b) => a.offset - b.offset)
  return {
    releaseDay,
    playbookVersion: playbook.version,
    steps,
    warnings,
    compressed,
    cadence,
    budget: splitBudget(budget ?? 0),
    subgenre: release.overrides?.subgenre ?? profile.subgenres.main,
    goal: release.overrides?.goal ?? profile.defaultGoal ?? DEFAULT_GOAL
  }
}

// ---------------------------------------------------------------- Posting cadence

/** The stretches of a plan the owner sets a posting cadence for, in posts a week (0 to 7). */
export const CADENCE_WINDOWS = [
  { id: 'buildUp', name: 'Build-up, R−14 to R−8', from: -14, to: -8 },
  { id: 'launch', name: 'Launch, R−7 to R+7', from: -7, to: 7 },
  { id: 'after', name: 'After, R+8 to R+28', from: 8, to: 28 }
] as const

export type CadenceWindowId = (typeof CADENCE_WINDOWS)[number]['id']
export type Cadence = Record<CadenceWindowId, number>

/** 3 a week from R−14, daily from R−7 to R+7, 3 a week until R+28. */
export const DEFAULT_CADENCE: Cadence = { buildUp: 3, launch: 7, after: 3 }

/**
 * The playbook steps a posting day is made from, by the days they cover. The first day of each
 * range keeps the playbook id; other days are "<id>#<offset>", so every plan step id is unique.
 */
const POSTING_TEMPLATES = [
  { stepId: 'start-teasers', from: -14, to: -8 },
  { stepId: 'daily-teasers', from: -7, to: -1 },
  { stepId: 'release-day-posts', from: 0, to: 0 },
  { stepId: 'keep-posting', from: 1, to: 28 }
] as const

/** True for a posting day: a step the cadence makes. */
export function isPostingStep(stepId: string): boolean {
  const id = playbookStepId(stepId)
  return POSTING_TEMPLATES.some((t) => t.stepId === id)
}

/** Checks a cadence the owner typed: whole posts a week from 0 to 7 for every window. */
export function isCadence(value: unknown): value is Cadence {
  const c = value as Record<string, unknown> | null
  return (
    typeof c === 'object' &&
    c !== null &&
    CADENCE_WINDOWS.every((w) => Number.isInteger(c[w.id]) && (c[w.id] as number) >= 0 && (c[w.id] as number) <= 7)
  )
}

/** The days from R a cadence posts on. Release day is always one; each week's posts are spread out. */
export function postingOffsets(cadence: Cadence): number[] {
  const offsets = new Set<number>([0])
  for (const w of CADENCE_WINDOWS) {
    const perWeek = cadence[w.id]
    for (let weekStart = w.from; weekStart <= w.to; weekStart += 7) {
      for (let i = 0; i < perWeek; i++) {
        const offset = weekStart + Math.floor((i * 7) / perWeek)
        if (offset <= w.to) offsets.add(offset)
      }
    }
  }
  return [...offsets].sort((a, b) => a - b)
}

/** The dated posting steps a cadence makes, for the templates the playbook has. */
function postingSteps(playbook: Playbook, cadence: Cadence, releaseDay: string): PlanStep[] {
  const steps: PlanStep[] = []
  for (const offset of postingOffsets(cadence)) {
    const template = POSTING_TEMPLATES.find((t) => offset >= t.from && offset <= t.to)
    const step = template && playbook.steps.find((s) => s.id === template.stepId)
    if (!template || !step) continue
    const stepId = offset === template.from ? step.id : `${step.id}#${offset}`
    steps.push({ ...planStep(step, releaseDay), stepId, offset, dueDate: addDays(releaseDay, offset) })
  }
  return steps
}

/**
 * The owner changed the cadence: posting days from today on are rebuilt from it. Days already
 * past, done, skipped or moved by the owner are kept as they are; nothing else changes.
 */
export function rebuildPostingDays(plan: ReleasePlan, playbook: Playbook, cadence: Cadence, today: string): ReleasePlan {
  const keep = (s: PlanStep) =>
    !isPostingStep(s.stepId) || s.dueDate < today || s.status !== 'open' || s.movedFrom !== null
  const kept = plan.steps.filter(keep)
  const keptIds = new Set(kept.map((s) => s.stepId))
  const fresh = postingSteps(playbook, cadence, plan.releaseDay).filter(
    (s) => s.dueDate >= today && !keptIds.has(s.stepId)
  )
  const steps = [...kept, ...fresh].sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  return { ...plan, cadence, steps }
}

/** The playbook step a plan step comes from: posting days are "keep-posting#5" and so on. */
export function playbookStepId(planStepId: string): string {
  return planStepId.split('#')[0] ?? planStepId
}

/**
 * Whether the owner qualifies for a step. A number the profile hasn't filled in never qualifies
 * (Marquee and Showcase stay hidden until the numbers are in). Platforms and the SoundCloud plan
 * not filled in yet keep the step, so a half-filled profile still gets the whole plan.
 */
export function isEligible(e: Eligibility, profile: ArtistProfile, budget: number | null): boolean {
  const atLeast = (value: number | null | undefined, min: number | undefined) =>
    min === undefined || (value !== null && value !== undefined && value >= min)
  const plan = profile.setupCheck.soundcloudPlan
  return (
    !e.notForSingles &&
    atLeast(profile.audience.spotifyMonthlyListeners, e.minSpotifyMonthlyListeners) &&
    atLeast(profile.audience.spotifyStreamsLast28Days, e.minStreamsLast28Days) &&
    atLeast(budget, e.minBudget) &&
    (!e.platforms || profile.platforms.length === 0 || e.platforms.some((p) => profile.platforms.includes(p))) &&
    (!e.soundcloudPlans || plan === null || e.soundcloudPlans.includes(plan))
  )
}

/** The playbook steps a release leaves out because the owner doesn't qualify for them yet. */
export function hiddenSteps(playbook: Playbook, profile: ArtistProfile, overrides?: Partial<ReleaseOverrides>): string[] {
  const budget = overrides?.budget ?? profile.budgetPerRelease
  return playbook.steps.filter((s) => !isEligible(s.eligibility, profile, budget)).map((s) => s.id)
}

/**
 * The short-notice rule: the Spotify pitch (any step that drafts one), hard deadlines already
 * passed, and every step that depends on one of those are dropped. Steps still possible but
 * already overdue are pulled to today.
 */
function compress(steps: PlanStep[], playbook: Playbook, releaseDay: string, today: string): PlanStep[] {
  const lost = new Set(
    steps
      .filter((s) => s.step.draftKinds.includes('spotify-pitch') || (s.hardDeadline && s.dueDate < today))
      .map((s) => s.stepId)
  )
  for (let grew = true; grew; ) {
    grew = false
    for (const s of playbook.steps) {
      if (!lost.has(s.id) && s.dependsOn.some((d) => lost.has(d))) {
        lost.add(s.id)
        grew = true
      }
    }
  }
  const todayOffset = daysBetween(releaseDay, today)
  return steps
    .filter((s) => !lost.has(s.step.id))
    .filter((s) => !(isPostingStep(s.stepId) && s.dueDate < today))
    .map((s) => (s.dueDate < today ? { ...s, offset: todayOffset, dueDate: today } : s))
}

function planStep(step: PlaybookStep, releaseDay: string): PlanStep {
  const offset = step.when.offset
  return {
    stepId: step.id,
    offset,
    dueDate: addDays(releaseDay, offset),
    phase: step.phase,
    hardDeadline: step.hardDeadline,
    status: 'open',
    movedFrom: null,
    step
  }
}

export interface PhaseGroup {
  phase: PhaseId
  name: string
  /** First and last day of the phase, YYYY-MM-DD. */
  from: string
  to: string
  steps: PlanStep[]
}

/** The plan as the Timeline shows it: all five phases in order, each with its steps (maybe none). */
export function stepsByPhase(plan: ReleasePlan): PhaseGroup[] {
  return PHASES.map((p) => ({
    phase: p.id,
    name: p.name,
    from: addDays(plan.releaseDay, p.from),
    to: addDays(plan.releaseDay, p.to),
    steps: plan.steps.filter((s) => s.phase === p.id)
  }))
}

// ---------------------------------------------------------------- Release-day rules (#62)

/** The Spotify pitch needs the upload done by R−21, so a release day needs this many days' notice. */
export const MIN_NOTICE_DAYS = 21

/** A reason the chosen release day loses reach, with the day the app suggests instead. */
export interface PlanWarning {
  kind: 'not-friday' | 'short-notice'
  message: string
  /** YYYY-MM-DD; a Friday. */
  suggestedDay: string
}

/**
 * The Friday and short-notice rules for a release day picked on `today`. Never blocks a release:
 * an empty list means the day is fine. A Friday suggested for a day with enough notice keeps that
 * notice; at short notice the second warning offers the first Friday that still gets the pitch.
 */
export function checkReleaseDay(releaseDay: string, today: string): PlanWarning[] {
  const warnings: PlanWarning[] = []
  const daysAway = daysBetween(today, releaseDay)
  const firstFriday = firstWorkingFriday(today)
  const shortNotice = daysAway < MIN_NOTICE_DAYS

  if (!isFriday(releaseDay)) {
    const nearest = nearestFriday(releaseDay)
    const suggestedDay = !shortNotice && nearest < firstFriday ? firstFriday : nearest
    warnings.push({
      kind: 'not-friday',
      suggestedDay,
      message: `${weekdayName(releaseDay)} isn’t a Friday. New music comes out worldwide on Fridays, and Release Radar updates that day, so a Friday gets the most reach.`
    })
  }
  if (shortNotice) {
    warnings.push({
      kind: 'short-notice',
      suggestedDay: firstFriday,
      message: `Release day is only ${daysAway} ${daysAway === 1 ? 'day' : 'days'} away. The Spotify editorial pitch needs the upload done ${MIN_NOTICE_DAYS} days before release, so it is lost. You can pick the first Friday that still works, or go ahead with a compressed plan without the pitch.`
    })
  }
  return warnings
}

/** True when release day is under 21 days after `today`: the Spotify pitch is lost. */
export function isShortNotice(releaseDay: string, today: string): boolean {
  return daysBetween(today, releaseDay) < MIN_NOTICE_DAYS
}

/** The first Friday at least 21 days after `today`. */
export function firstWorkingFriday(today: string): string {
  const earliest = addDays(today, MIN_NOTICE_DAYS)
  return addDays(earliest, (5 - weekday(earliest) + 7) % 7)
}

/** The Friday closest to a day (at most three days away). */
export function nearestFriday(date: string): string {
  const back = (weekday(date) - 5 + 7) % 7
  return back <= 3 ? addDays(date, -back) : addDays(date, 7 - back)
}

export function isFriday(date: string): boolean {
  return weekday(date) === 5
}

/** Days from `from` to `to`: positive when `to` is later. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** The calendar day a moment falls on where the app runs, in YYYY-MM-DD. */
export function localDay(moment: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`
}

/** 0 for Sunday to 6 for Saturday. */
function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

function weekdayName(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long' })
}

/** True for a real YYYY-MM-DD day (not 2027-02-30). */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value)
}

/** A calendar date plus some days, in YYYY-MM-DD. Works in UTC so time zones never shift a day. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
