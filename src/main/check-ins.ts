import {
  audienceFromCheckIn,
  CHECK_IN_KINDS,
  compareWithPast,
  deriveNumbers,
  isCheckInKind,
  metricsOf,
  nextSingleSuggestion,
  normalizeCheckInNumbers,
  pastReleaseNumbers,
  type CheckIn,
  type CheckInFieldKey,
  type CheckInKind,
  type CheckInNumbers,
  type DerivedNumbers,
  type PastNumbers,
  type Retrospective
} from '../shared/check-in'
import type { Proposal } from '../shared/proposals'
import { localDay } from '../shared/release-plan'
import { DEFAULT_GOAL, GOALS, type GoalId } from '../shared/profile'
import type { SuiteDatabase } from './db/database'
import type { ProfileStore } from './profile'

/** Check-ins of a release: the release-day baseline, R+7 and R+28. */
export interface CheckInStore {
  /** A release's saved check-ins, in plan order. */
  list(releaseId: number): CheckIn[]
  /** One check-in, or null if it hasn't been saved. */
  get(releaseId: number, kind: CheckInKind): CheckIn | null
  /**
   * Saves (or replaces) a check-in. Works out the derived numbers, refreshes later check-ins'
   * follower gain when the baseline changes, and copies follower counts and monthly listeners
   * onto the artist profile.
   */
  save(releaseId: number, kind: CheckInKind, numbers: Record<string, unknown>): CheckIn
  /** Saves the R+7 proposals, with the owner's choices. The R+7 check-in must be saved. */
  setProposals(releaseId: number, proposals: Proposal[]): CheckIn
  /** Saves the R+28 retrospective. The R+28 check-in must be saved. */
  setRetrospective(releaseId: number, retrospective: Retrospective): CheckIn
  /**
   * The newest retrospective from a release before this one (by release day), which the release's
   * coaching and drafts read. Null when no earlier release has one.
   */
  latestRetrospective(releaseId: number): LatestRetrospective | null
}

export interface LatestRetrospective {
  releaseId: number
  trackTitle: string
  /** YYYY-MM-DD. */
  releaseDay: string
  retrospective: Retrospective
}

export interface CheckInStoreDeps {
  profile: ProfileStore
  now?: () => Date
}

interface CheckInRow {
  release_id: number
  kind: CheckInKind
  numbers: string
  derived: string
  proposals: string | null
  retrospective: string | null
  saved_at: string
}

interface ReleaseInfo {
  release_day: string
  goal_override: string | null
}

const KIND_ORDER = CHECK_IN_KINDS.map((k) => k.id)

export function createCheckInStore(db: SuiteDatabase, { profile, now = () => new Date() }: CheckInStoreDeps): CheckInStore {
  const readRelease = db.prepare('SELECT release_day, goal_override FROM releases WHERE id = ?')
  const readOne = db.prepare('SELECT * FROM check_ins WHERE release_id = ? AND kind = ?')
  const readAll = db.prepare('SELECT * FROM check_ins WHERE release_id = ?')
  const readEarlier = db.prepare(`
    SELECT c.*, r.release_day, t.title FROM check_ins c
    JOIN releases r ON r.id = c.release_id JOIN tracks t ON t.id = r.track_id
    WHERE c.kind = ? AND r.release_day < ? AND c.release_id != ?
    ORDER BY r.release_day
  `)
  const upsert = db.prepare(`
    INSERT INTO check_ins (release_id, kind, numbers, derived, saved_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (release_id, kind) DO UPDATE SET
      numbers = excluded.numbers, derived = excluded.derived, saved_at = excluded.saved_at
  `)
  const updateProposals = db.prepare('UPDATE check_ins SET proposals = ? WHERE release_id = ? AND kind = ?')
  const updateRetrospective = db.prepare('UPDATE check_ins SET retrospective = ? WHERE release_id = ? AND kind = ?')
  const readLatestRetro = db.prepare(`
    SELECT c.release_id, c.retrospective, r.release_day, t.title FROM check_ins c
    JOIN releases r ON r.id = c.release_id JOIN tracks t ON t.id = r.track_id
    WHERE c.kind = 'd28' AND c.retrospective IS NOT NULL AND c.release_id != ? AND r.release_day < ?
    ORDER BY r.release_day DESC, r.id DESC LIMIT 1
  `)
  const updateDerived = db.prepare('UPDATE check_ins SET derived = ? WHERE release_id = ? AND kind = ?')

  const releaseInfo = (releaseId: number): ReleaseInfo => {
    const row = readRelease.get(releaseId) as unknown as ReleaseInfo | undefined
    if (!row) throw new Error(`No release with id ${releaseId}`)
    return row
  }

  const baselineOf = (releaseId: number): CheckInNumbers | null => {
    const row = readOne.get(releaseId, 'baseline') as unknown as CheckInRow | undefined
    return row ? (JSON.parse(row.numbers) as CheckInNumbers) : null
  }

  /** Earlier releases at the same check-in, plus (for R+28) past singles from the profile. */
  const pastFor = (releaseId: number, kind: CheckInKind, releaseDay: string): PastNumbers[] => {
    const rows = readEarlier.all(kind, releaseDay, releaseId) as unknown as Array<CheckInRow & { release_day: string; title: string }>
    const past = rows.map((r) => ({
      title: r.title,
      releasedOn: r.release_day,
      metrics: metricsOf(JSON.parse(r.numbers) as CheckInNumbers, JSON.parse(r.derived) as DerivedNumbers)
    }))
    if (kind === 'd28') {
      past.push(...profile.get().pastReleases.filter((p) => p.releasedOn < releaseDay).map(pastReleaseNumbers))
    }
    return past
  }

  const toCheckIn = (row: CheckInRow): CheckIn => {
    const info = releaseInfo(row.release_id)
    const numbers = JSON.parse(row.numbers) as CheckInNumbers
    const derived = JSON.parse(row.derived) as DerivedNumbers
    const goal = goalOf(info.goal_override) ?? goalOf(profile.get().defaultGoal) ?? DEFAULT_GOAL
    return {
      releaseId: row.release_id,
      kind: row.kind,
      numbers,
      derived,
      comparison:
        row.kind === 'baseline'
          ? null
          : compareWithPast(metricsOf(numbers, derived), pastFor(row.release_id, row.kind, info.release_day), goal),
      proposals: row.proposals ? (JSON.parse(row.proposals) as Proposal[]) : [],
      nextSingle: row.kind === 'd7' ? nextSingleSuggestion(info.release_day, localDay(new Date(row.saved_at))) : null,
      retrospective: row.retrospective ? (JSON.parse(row.retrospective) as Retrospective) : null,
      savedAt: row.saved_at
    }
  }

  const get = (releaseId: number, kind: CheckInKind): CheckIn | null => {
    const row = readOne.get(releaseId, kind) as unknown as CheckInRow | undefined
    return row ? toCheckIn(row) : null
  }

  const mustGet = (releaseId: number, kind: CheckInKind, name: string): CheckIn => {
    const found = get(releaseId, kind)
    if (!found) throw new Error(`Save the ${name} first`)
    return found
  }

  return {
    get,
    setProposals(releaseId, proposals) {
      mustGet(releaseId, 'd7', 'R+7 check-in')
      updateProposals.run(JSON.stringify(proposals), releaseId, 'd7')
      return get(releaseId, 'd7') as CheckIn
    },
    setRetrospective(releaseId, retrospective) {
      mustGet(releaseId, 'd28', 'R+28 check-in')
      updateRetrospective.run(JSON.stringify(retrospective), releaseId, 'd28')
      return get(releaseId, 'd28') as CheckIn
    },
    latestRetrospective(releaseId) {
      const info = releaseInfo(releaseId)
      const row = readLatestRetro.get(releaseId, info.release_day) as
        | { release_id: number; retrospective: string; release_day: string; title: string }
        | undefined
      return row
        ? { releaseId: row.release_id, trackTitle: row.title, releaseDay: row.release_day, retrospective: JSON.parse(row.retrospective) as Retrospective }
        : null
    },
    list(releaseId) {
      const rows = readAll.all(releaseId) as unknown as CheckInRow[]
      return rows.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)).map(toCheckIn)
    },
    save(releaseId, kind, input) {
      if (!isCheckInKind(kind)) throw new Error(`Unknown check-in: ${String(kind)}`)
      releaseInfo(releaseId)
      const numbers = normalizeCheckInNumbers(kind, input ?? {})
      const later = KIND_ORDER.slice(KIND_ORDER.indexOf(kind) + 1)

      db.exec('BEGIN')
      try {
        const baseline = kind === 'baseline' ? numbers : baselineOf(releaseId)
        upsert.run(releaseId, kind, JSON.stringify(numbers), JSON.stringify(deriveNumbers(numbers, baseline)), now().toISOString())
        // A new baseline changes follower gain on the check-ins after it.
        if (kind === 'baseline') {
          for (const k of later) {
            const row = readOne.get(releaseId, k) as unknown as CheckInRow | undefined
            if (row) updateDerived.run(JSON.stringify(deriveNumbers(JSON.parse(row.numbers), numbers)), releaseId, k)
          }
        }
        // Counts a later check-in already has are newer; a corrected earlier one leaves them.
        const newer = new Set<CheckInFieldKey>()
        for (const k of later) {
          const row = readOne.get(releaseId, k) as unknown as CheckInRow | undefined
          if (!row) continue
          for (const [key, value] of Object.entries(JSON.parse(row.numbers) as CheckInNumbers)) {
            if (value !== null && value !== undefined) newer.add(key as CheckInFieldKey)
          }
        }
        const current = profile.get()
        const audience = audienceFromCheckIn(current.audience, numbers, newer)
        if (JSON.stringify(audience) !== JSON.stringify(current.audience)) profile.save({ ...current, audience })
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return get(releaseId, kind) as CheckIn
    }
  }
}

function goalOf(value: string | null): GoalId | null {
  return GOALS.some((g) => g.id === value) ? (value as GoalId) : null
}
