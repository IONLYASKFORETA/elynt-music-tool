import type { TrackAnalysis } from '../../shared/analysis'
import type { Retrospective } from '../../shared/check-in'
import {
  checkDraft,
  DRAFT_SPECS,
  NEEDS_INTERNET,
  type Draft,
  type DraftProblem,
  type StepCoaching,
  type StepDrafts
} from '../../shared/drafts'
import { DRAFT_KINDS, type DraftKind } from '../../shared/playbook'
import { ClaudeError, type ClaudeClient } from '../claude'
import type { SuiteDatabase } from '../db/database'
import { withVoiceExample } from '../../shared/profile'
import type { ProfileStore } from '../profile'
import type { ReleaseStore } from '../releases'
import { coachStep, draftFacts, writeDraft, type DraftContext } from './writer'

/** The step that writes the track description; other drafts write it there first if it is missing. */
export const TRACK_DESCRIPTION_STEP = 'write-track-description'

export interface DraftStore {
  /**
   * What a step shows when opened: its drafts, written now if they don't exist yet (the track
   * description first, since every later draft builds on it), and Claude's tailored Why and How.
   * Offline or without a key, it returns what is saved and a problem to show; it never throws for that.
   */
  openStep(releaseId: number, stepId: string): Promise<StepDrafts>
  /** Writes a kind afresh and replaces its drafts. On failure the old drafts stay and `problem` says why. */
  regenerate(releaseId: number, stepId: string, kind: DraftKind): Promise<StepDrafts>
  /** Rewrites one draft following the owner's note ("shorter", "more hype"), on the fast tier. */
  tweak(releaseId: number, stepId: string, draftId: number, note: string): Promise<StepDrafts>
  /** Saves the owner's own text. The rule check still runs, and its breaks show as warnings. */
  edit(draftId: number, text: string): Draft
  /** Marks a draft used, when the owner copies it. An edited draft that gets used becomes a voice example. */
  markUsed(draftId: number): Draft
  /**
   * Marks the drafts a step shows used, when the owner ticks the step. Per kind: nothing changes if
   * one is already used (copied); otherwise the edited options are marked, or every option if none was edited.
   * Returns the step's drafts.
   */
  markStepUsed(releaseId: number, stepId: string): Draft[]
}

export interface DraftStoreDeps {
  claude: ClaudeClient
  releases: Pick<ReleaseStore, 'get'>
  /** Read for every draft; saved when an edited draft that gets used becomes a voice example. */
  profile: Pick<ProfileStore, 'get' | 'save'>
  /** The shared track analysis, when there is one. */
  analysis?: (trackId: number) => TrackAnalysis | null
  now?: () => Date
  /** The latest retrospective from a release before this one, which coaching and drafts read. */
  retrospective?: (releaseId: number) => { trackTitle: string; retrospective: Retrospective } | null
  /** Sees every raw Claude reply (ELYNT_RECORD_CLAUDE_DIR). */
  onReply?: (kind: DraftKind | 'coaching', reply: unknown) => void
}

interface DraftRow {
  id: number
  release_id: number
  step_id: string
  kind: DraftKind
  option_index: number
  text: string
  used: number
  edited: number
  created_at: string
  updated_at: string
}

export function createDraftStore(
  db: SuiteDatabase,
  { claude, releases, profile, analysis = () => null, retrospective = () => null, now = () => new Date(), onReply }: DraftStoreDeps
): DraftStore {
  const readKind = db.prepare('SELECT * FROM drafts WHERE release_id = ? AND kind = ? ORDER BY option_index, id')
  const readKindOnStep = db.prepare(
    'SELECT * FROM drafts WHERE release_id = ? AND kind = ? AND step_id = ? ORDER BY option_index, id'
  )
  const readOne = db.prepare('SELECT * FROM drafts WHERE id = ?')
  const insert = db.prepare(`
    INSERT INTO drafts (release_id, step_id, kind, option_index, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const deleteKind = db.prepare('DELETE FROM drafts WHERE release_id = ? AND kind = ?')
  const deleteKindOnStep = db.prepare('DELETE FROM drafts WHERE release_id = ? AND kind = ? AND step_id = ?')
  const updateText = db.prepare('UPDATE drafts SET text = ?, edited = ?, updated_at = ? WHERE id = ?')
  const updateUsed = db.prepare('UPDATE drafts SET used = 1, updated_at = ? WHERE id = ?')
  const readCoaching = db.prepare('SELECT why, how FROM step_coaching WHERE release_id = ? AND step_id = ?')
  const saveCoaching = db.prepare(
    'INSERT OR REPLACE INTO step_coaching (release_id, step_id, why, how, written_at) VALUES (?, ?, ?, ?, ?)'
  )

  /** The saved drafts of a kind that a step shows: the release's set for release-wide kinds, else the step's. */
  const savedRows = (releaseId: number, stepId: string, kind: DraftKind): DraftRow[] =>
    (DRAFT_SPECS[kind]?.perRelease
      ? readKind.all(releaseId, kind)
      : readKindOnStep.all(releaseId, kind, stepId)) as unknown as DraftRow[]

  const contextFor = (releaseId: number, stepId: string): DraftContext => {
    const found = releases.get(releaseId)
    if (!found) throw new Error(`No release with id ${releaseId}`)
    const planStep = found.plan.steps.find((s) => s.stepId === stepId)
    if (!planStep) throw new Error(`This release's plan has no step "${stepId}"`)
    const { release } = found
    const description = (readKind.all(releaseId, 'track-description') as unknown as DraftRow[])[0]
    return {
      releaseId,
      trackId: release.trackId,
      profile: profile.get(),
      trackTitle: release.trackTitle,
      analysis: analysis(release.trackId),
      subgenre: release.overrides.subgenre,
      releaseDay: release.releaseDay,
      step: planStep.step,
      trackDescription: description?.text ?? null,
      lastRetrospective: retrospective(releaseId)
    }
  }

  const toDraft = (row: DraftRow, context: DraftContext): Draft => ({
    id: row.id,
    releaseId: row.release_id,
    stepId: row.step_id,
    kind: row.kind,
    option: row.option_index,
    text: row.text,
    used: row.used === 1,
    edited: row.edited === 1,
    warnings: checkDraft(row.kind, row.text, draftFacts(context)),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  })

  const replace = (releaseId: number, stepId: string, kind: DraftKind, options: string[]): void => {
    const at = now().toISOString()
    db.exec('BEGIN')
    try {
      if (DRAFT_SPECS[kind]?.perRelease) deleteKind.run(releaseId, kind)
      else deleteKindOnStep.run(releaseId, kind, stepId)
      options.forEach((text, i) => insert.run(releaseId, stepId, kind, i, text, at, at))
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /** Writes and saves a kind for a step, writing the track description first when it is missing. */
  const write = async (releaseId: number, stepId: string, kind: DraftKind): Promise<void> => {
    let context = contextFor(releaseId, stepId)
    if (kind !== 'track-description' && context.trackDescription === null) {
      const options = await writeDraft('track-description', context, { claude, onReply })
      replace(releaseId, TRACK_DESCRIPTION_STEP, 'track-description', options)
      context = contextFor(releaseId, stepId)
    }
    replace(releaseId, stepId, kind, await writeDraft(kind, context, { claude, onReply }))
  }

  const view = (releaseId: number, stepId: string, problem: DraftProblem | null): StepDrafts => {
    const context = contextFor(releaseId, stepId)
    const drafts = writtenKinds(context).flatMap((kind) => savedRows(releaseId, stepId, kind).map((r) => toDraft(r, context)))
    const coaching = (readCoaching.get(releaseId, stepId) as StepCoaching | undefined) ?? null
    return { releaseId, stepId, drafts, coaching: coaching && { why: coaching.why, how: coaching.how }, problem }
  }

  /** An edited draft that gets used is how the owner writes: it joins the profile's voice examples. */
  const learnVoice = (row: DraftRow): void => {
    if (row.used !== 1 || row.edited !== 1) return
    const current = profile.get()
    const voice = withVoiceExample(current.voice, row.text)
    if (voice !== current.voice) profile.save({ ...current, voice })
  }

  const use = (draftId: number): void => {
    updateUsed.run(now().toISOString(), draftId)
    learnVoice(mustRead(draftId))
  }

  const mustRead = (draftId: number): DraftRow => {
    const row = readOne.get(draftId) as unknown as DraftRow | undefined
    if (!row) throw new Error(`No draft with id ${draftId}`)
    return row
  }

  const afterChange = (draftId: number): Draft => {
    const row = mustRead(draftId)
    return toDraft(row, contextFor(row.release_id, row.step_id))
  }

  return {
    async openStep(releaseId, stepId) {
      const context = contextFor(releaseId, stepId)
      let problem: DraftProblem | null = null
      for (const kind of writtenKinds(context)) {
        if (savedRows(releaseId, stepId, kind).length > 0) continue
        problem = await attempt(() => write(releaseId, stepId, kind))
        if (problem && problem.code !== 'other') break
      }
      if ((!problem || problem.code === 'other') && !readCoaching.get(releaseId, stepId)) {
        const failed = await attempt(async () => {
          const coaching = await coachStep(contextFor(releaseId, stepId), { claude, onReply })
          if (coaching) saveCoaching.run(releaseId, stepId, coaching.why, coaching.how, now().toISOString())
        })
        problem ??= failed
      }
      return view(releaseId, stepId, problem)
    },
    async regenerate(releaseId, stepId, kind) {
      contextFor(releaseId, stepId)
      return view(releaseId, stepId, await attempt(() => write(releaseId, stepId, kind)))
    },
    async tweak(releaseId, stepId, draftId, note) {
      const row = mustRead(draftId)
      if (row.release_id !== releaseId) throw new Error(`Draft ${draftId} belongs to another release`)
      const problem = await attempt(async () => {
        const [text] = await writeDraft(row.kind, contextFor(releaseId, stepId), {
          claude,
          onReply,
          tweak: { text: row.text, note: note.trim() || 'make it better' }
        })
        updateText.run(text!, 0, now().toISOString(), draftId)
      })
      return view(releaseId, stepId, problem)
    },
    edit(draftId, text) {
      mustRead(draftId)
      if (!text.trim()) throw new Error('A draft can’t be empty')
      updateText.run(text, 1, now().toISOString(), draftId)
      learnVoice(mustRead(draftId))
      return afterChange(draftId)
    },
    markUsed(draftId) {
      mustRead(draftId)
      use(draftId)
      return afterChange(draftId)
    },
    markStepUsed(releaseId, stepId) {
      const context = contextFor(releaseId, stepId)
      for (const kind of writtenKinds(context)) {
        const rows = savedRows(releaseId, stepId, kind)
        if (rows.some((r) => r.used === 1)) continue
        const edited = rows.filter((r) => r.edited === 1)
        for (const row of edited.length ? edited : rows) use(row.id)
      }
      return view(releaseId, stepId, null).drafts
    }
  }
}

/** The step's draft kinds the writer makes, in playbook order. */
function writtenKinds(context: DraftContext): DraftKind[] {
  return DRAFT_KINDS.filter((k) => context.step.draftKinds.includes(k) && DRAFT_SPECS[k] !== undefined)
}

/** Runs a Claude job, turning a Claude failure into a problem to show. Other errors are bugs and throw. */
async function attempt(job: () => Promise<void>): Promise<DraftProblem | null> {
  try {
    await job()
    return null
  } catch (error) {
    if (!(error instanceof ClaudeError)) throw error
    if (error.code === 'offline') return { code: 'offline', message: NEEDS_INTERNET }
    if (error.code === 'no-key') return { code: 'no-key', message: error.message }
    return { code: 'other', message: error.message }
  }
}
