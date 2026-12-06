import type { DraftProblem } from './drafts'
import type { Proposal } from './proposals'
import { addDays, daysBetween, firstWorkingFriday } from './release-plan'
import { GOALS, type ArtistProfile, type GoalId, type PastRelease, type PlatformId } from './profile'

/**
 * Check-ins (see GLOSSARY.md): on release day the owner types in follower counts as the
 * baseline; at R+7 and R+28 the first numbers for the release. Every field can be left blank.
 * Where to find each number comes from research/release-numbers.md.
 */
export const CHECK_IN_KINDS = [
  { id: 'baseline', name: 'Release-day check-in', stepId: 'check-in-release-day' },
  { id: 'd7', name: 'R+7 check-in', stepId: 'check-in-d7' },
  { id: 'd28', name: 'R+28 check-in', stepId: 'check-in-d28' }
] as const

export type CheckInKind = (typeof CHECK_IN_KINDS)[number]['id']

/** The check-in a plan step records, or null for steps that aren't check-ins. */
export function checkInKindOfStep(stepId: string): CheckInKind | null {
  return CHECK_IN_KINDS.find((k) => k.stepId === stepId)?.id ?? null
}

export function isCheckInKind(value: unknown): value is CheckInKind {
  return CHECK_IN_KINDS.some((k) => k.id === value)
}

export interface CheckInField {
  key: CheckInFieldKey
  platform: PlatformId
  label: string
  /** Where in which app the owner finds the number. */
  where: string
  kinds: readonly CheckInKind[]
  /** Shown as "optional": a secondary channel for most early EDM artists. */
  optional?: boolean
  /** A percentage (0 to 100, decimals allowed) rather than a whole count. */
  percent?: boolean
  /** A follower count that updates the artist profile and gives follower gain. */
  followersOf?: PlatformId
  /** Spotify monthly listeners, which also update the artist profile. */
  monthlyListeners?: boolean
}

const ALL: readonly CheckInKind[] = ['baseline', 'd7', 'd28']
const AFTER: readonly CheckInKind[] = ['d7', 'd28']
const S4A_RELEASE = 'Spotify for Artists › Music › this release (release details, desktop). Set the dates to “since release”; the newest day may be a day behind.'

/** Every field any check-in asks for, in the order the forms show them. */
export const CHECK_IN_FIELDS = [
  { key: 'spotifyStreams', platform: 'spotify', label: 'Streams', where: S4A_RELEASE, kinds: AFTER },
  { key: 'spotifyListeners', platform: 'spotify', label: 'Listeners', where: S4A_RELEASE, kinds: AFTER },
  { key: 'spotifySaves', platform: 'spotify', label: 'Saves', where: S4A_RELEASE, kinds: AFTER },
  {
    key: 'spotifyPlaylistAdds',
    platform: 'spotify',
    label: 'Playlist adds',
    where: 'Spotify for Artists › Audience (desktop). This is for all your music, not just this single.',
    kinds: AFTER
  },
  {
    key: 'spotifyFollowers',
    platform: 'spotify',
    label: 'Followers',
    where: 'Spotify for Artists › Audience, or the top of your artist profile.',
    kinds: ALL,
    followersOf: 'spotify'
  },
  {
    key: 'spotifyMonthlyListeners',
    platform: 'spotify',
    label: 'Monthly listeners',
    where: 'Spotify for Artists › Home, or under your name on your artist profile.',
    kinds: ALL,
    monthlyListeners: true
  },
  {
    key: 'releaseEngagementPct',
    platform: 'spotify',
    label: 'Release engagement %',
    where: 'Spotify for Artists › Audience › Release engagement: the share of your monthly active listeners who played this release in its first 28 days.',
    kinds: ['d28'],
    percent: true
  },
  {
    key: 'soundcloudPlays',
    platform: 'soundcloud',
    label: 'Plays',
    where: 'SoundCloud › Insights, or the track page (refreshes about once a day).',
    kinds: AFTER
  },
  { key: 'soundcloudLikes', platform: 'soundcloud', label: 'Likes', where: 'SoundCloud › Insights, or the track page.', kinds: AFTER },
  { key: 'soundcloudReposts', platform: 'soundcloud', label: 'Reposts', where: 'SoundCloud › Insights, or the track page.', kinds: AFTER },
  {
    key: 'soundcloudFollowers',
    platform: 'soundcloud',
    label: 'Followers',
    where: 'Your SoundCloud profile page.',
    kinds: ALL,
    followersOf: 'soundcloud'
  },
  {
    key: 'tiktokViews',
    platform: 'tiktok',
    label: 'Views on your best post',
    where: 'TikTok app › Profile › Analytics › Content: views on your best post about this release.',
    kinds: AFTER
  },
  {
    key: 'tiktokSoundUses',
    platform: 'tiktok',
    label: 'Videos using the sound',
    where: 'TikTok for Artists › Songs › posts, or the video count on the sound’s page in the TikTok app.',
    kinds: AFTER
  },
  {
    key: 'tiktokFollowers',
    platform: 'tiktok',
    label: 'Followers',
    where: 'Your TikTok profile.',
    kinds: ALL,
    followersOf: 'tiktok'
  },
  {
    key: 'instagramReelsViews',
    platform: 'instagram',
    label: 'Reel views',
    where: 'Instagram app › your release reel › View insights (needs a professional account). The last two days may not be counted yet.',
    kinds: AFTER
  },
  { key: 'instagramShares', platform: 'instagram', label: 'Reel shares', where: 'Instagram app › your release reel › View insights.', kinds: AFTER },
  { key: 'instagramSaves', platform: 'instagram', label: 'Reel saves', where: 'Instagram app › your release reel › View insights.', kinds: AFTER },
  {
    key: 'instagramFollowers',
    platform: 'instagram',
    label: 'Followers',
    where: 'Your Instagram profile.',
    kinds: ALL,
    followersOf: 'instagram'
  },
  {
    key: 'youtubeViews',
    platform: 'youtube',
    label: 'Views',
    where: 'YouTube Studio › Analytics or Content: views of the video or Short. Counts can lag a few days.',
    kinds: AFTER,
    optional: true
  },
  {
    key: 'youtubeSongShorts',
    platform: 'youtube',
    label: 'Shorts using the song',
    where: 'YouTube Studio › Content › Songs (songs show only once they’re 5 days old).',
    kinds: ['d28'],
    optional: true
  },
  {
    key: 'youtubeSubscribers',
    platform: 'youtube',
    label: 'Subscribers',
    where: 'YouTube Studio › Dashboard.',
    kinds: ALL,
    optional: true,
    followersOf: 'youtube'
  }
] as const satisfies ReadonlyArray<Omit<CheckInField, 'key'> & { key: string }>

export type CheckInFieldKey = (typeof CHECK_IN_FIELDS)[number]['key']

/** What the owner typed in. A missing key or null means left blank. */
export type CheckInNumbers = Partial<Record<CheckInFieldKey, number | null>>

/** The fields one check-in asks for, in form order. */
export function fieldsFor(kind: CheckInKind): CheckInField[] {
  return (CHECK_IN_FIELDS as readonly CheckInField[]).filter((f) => f.kinds.includes(kind))
}

/**
 * Cleans what the owner typed into one check-in form: every field the check-in asks for, blank
 * as null; fields it doesn't ask for are dropped. Throws a readable message on a bad number.
 */
export function normalizeCheckInNumbers(kind: CheckInKind, input: Record<string, unknown>): CheckInNumbers {
  const numbers: CheckInNumbers = {}
  for (const f of fieldsFor(kind)) {
    const raw = input[f.key]
    const label = `${PLATFORM_NAMES[f.platform]} ${f.label.toLowerCase()}`
    if (raw === null || raw === undefined || raw === '') {
      numbers[f.key] = null
      continue
    }
    const value = typeof raw === 'string' ? Number(raw.replace(/[,\s]/g, '')) : raw
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be a number`)
    if (f.percent) {
      if (value < 0 || value > 100) throw new Error(`${label} must be from 0 to 100`)
    } else if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${label} must be a whole number of 0 or more`)
    }
    numbers[f.key] = value
  }
  return numbers
}

const PLATFORM_NAMES: Record<PlatformId, string> = {
  spotify: 'Spotify',
  soundcloud: 'SoundCloud',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube'
}

/**
 * The artist profile's audience with the follower counts and monthly listeners a check-in typed
 * in. Blank fields and fields in `skip` (a later check-in already has them) leave the profile as is.
 */
export function audienceFromCheckIn(
  audience: ArtistProfile['audience'],
  numbers: CheckInNumbers,
  skip: ReadonlySet<CheckInFieldKey> = new Set()
): ArtistProfile['audience'] {
  const followers = { ...audience.followers }
  let spotifyMonthlyListeners = audience.spotifyMonthlyListeners
  for (const f of CHECK_IN_FIELDS as readonly CheckInField[]) {
    const value = numbers[f.key]
    if (!isNumber(value) || skip.has(f.key)) continue
    if (f.followersOf) followers[f.followersOf] = value
    if (f.monthlyListeners) spotifyMonthlyListeners = value
  }
  return { followers, spotifyMonthlyListeners }
}

/** A saved check-in, with its derived numbers and how it compares with past releases. */
export interface CheckIn {
  releaseId: number
  kind: CheckInKind
  /** Every field the check-in asks for; null where left blank. */
  numbers: CheckInNumbers
  derived: DerivedNumbers
  /** Null for the release-day baseline, which only records follower counts. */
  comparison: Comparison | null
  /** R+7 only: the changes the check-in analyst proposed, with the owner's choices. Empty until written. */
  proposals: Proposal[]
  /** R+7 only: when to release the next single if one is ready; null on other check-ins. */
  nextSingle: NextSingle | null
  /** Written at R+28 by the check-in analyst; null until then. */
  retrospective: Retrospective | null
  /** ISO 8601 time of the last save. */
  savedAt: string
}

// ---------------------------------------------------------------- Derived numbers

/** The numbers the app works out so the owner doesn't do maths. Null when an input is blank. */
export interface DerivedNumbers {
  /** Spotify saves ÷ listeners, 0 to 1. */
  saveRate: number | null
  /** Spotify streams ÷ listeners. */
  streamsPerListener: number | null
  /** Followers now minus on release day, for each platform with both numbers. */
  followerGain: Partial<Record<PlatformId, number>>
  /** The sum of followerGain; null when no platform has both numbers. */
  totalFollowerGain: number | null
}

/** Works out the derived numbers. Blanks never throw; they leave the number they feed blank. */
export function deriveNumbers(numbers: CheckInNumbers, baseline: CheckInNumbers | null): DerivedNumbers {
  const followerGain: Partial<Record<PlatformId, number>> = {}
  if (baseline) {
    for (const f of CHECK_IN_FIELDS as readonly CheckInField[]) {
      if (!f.followersOf) continue
      const now = numbers[f.key]
      const then = baseline[f.key]
      if (isNumber(now) && isNumber(then)) followerGain[f.followersOf] = now - then
    }
  }
  const gains = Object.values(followerGain)
  return {
    saveRate: ratio(numbers.spotifySaves, numbers.spotifyListeners),
    streamsPerListener: ratio(numbers.spotifyStreams, numbers.spotifyListeners),
    followerGain,
    totalFollowerGain: gains.length === 0 ? null : gains.reduce((a, b) => a + b, 0)
  }
}

// ---------------------------------------------------------------- Comparison

/**
 * The numbers a check-in is compared on. Only the owner's own past releases and goal are used:
 * no platform publishes a benchmark, and vendor thresholds are folklore (research/release-numbers.md).
 */
export const COMPARED_METRICS = [
  { key: 'spotifyStreams', name: 'Spotify streams' },
  { key: 'spotifySaves', name: 'Spotify saves' },
  { key: 'saveRate', name: 'Save rate', percent: true },
  { key: 'streamsPerListener', name: 'Streams per listener' },
  { key: 'followerGain', name: 'Follower gain' },
  { key: 'releaseEngagementPct', name: 'Release engagement %' },
  { key: 'soundcloudPlays', name: 'SoundCloud plays' },
  { key: 'soundcloudReposts', name: 'SoundCloud reposts' },
  { key: 'tiktokSoundUses', name: 'TikTok videos using the sound' },
  { key: 'tiktokViews', name: 'TikTok views' },
  { key: 'instagramReelsViews', name: 'Instagram Reel views' }
] as const

export type MetricKey = (typeof COMPARED_METRICS)[number]['key']
export type MetricValues = Partial<Record<MetricKey, number | null>>

/** The numbers each goal is judged on, most important first. */
export const GOAL_METRICS: Record<GoalId, MetricKey[]> = {
  'grow-fans': ['followerGain', 'saveRate'],
  streams: ['spotifyStreams', 'streamsPerListener'],
  'dj-support': ['soundcloudReposts', 'soundcloudPlays'],
  'get-signed': ['saveRate', 'releaseEngagementPct', 'spotifyStreams']
}

/** One earlier release at the same check-in (R+7 against R+7), or a past single from the profile. */
export interface PastNumbers {
  title: string
  /** YYYY-MM-DD. */
  releasedOn: string
  metrics: MetricValues
}

export interface ComparisonRow {
  key: MetricKey
  name: string
  percent: boolean
  value: number
  /** Null when no past release has this number. */
  pastAverage: number | null
  pastBest: number | null
  pastCount: number
  /** Against the past average, within 10% counting as "about". Null when ungraded. */
  verdict: 'above' | 'about' | 'below' | null
  /** One of the numbers the release's goal is judged on. */
  forGoal: boolean
}

export interface Comparison {
  /** False on a first release: nothing to compare against, so nothing is graded. */
  graded: boolean
  goal: GoalId
  goalName: string
  note: string
  /** Numbers this check-in has, goal numbers first. Blanks are left out. */
  rows: ComparisonRow[]
}

/** How far from the past average still counts as "about the same". */
const ABOUT = 0.1

/** Compares a check-in with the owner's own past releases and goal. Never grades a first release. */
export function compareWithPast(current: MetricValues, past: PastNumbers[], goal: GoalId): Comparison {
  const goalKeys = GOAL_METRICS[goal]
  const graded = past.length > 0
  const rows: ComparisonRow[] = []
  for (const m of COMPARED_METRICS) {
    const value = current[m.key]
    if (!isNumber(value)) continue
    const values = past.map((p) => p.metrics[m.key]).filter(isNumber)
    const pastAverage = values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length
    rows.push({
      key: m.key,
      name: m.name,
      percent: 'percent' in m && m.percent,
      value,
      pastAverage,
      pastBest: values.length === 0 ? null : Math.max(...values),
      pastCount: values.length,
      verdict: graded && pastAverage !== null ? verdictOf(value, pastAverage) : null,
      forGoal: goalKeys.includes(m.key)
    })
  }
  const rank = (r: ComparisonRow) => (r.forGoal ? goalKeys.indexOf(r.key) : goalKeys.length)
  rows.sort((a, b) => rank(a) - rank(b))
  const goalName = GOALS.find((g) => g.id === goal)?.name ?? goal
  const watch = goalKeys.map((k) => COMPARED_METRICS.find((m) => m.key === k)?.name.toLowerCase()).join(' and ')
  return {
    graded,
    goal,
    goalName,
    note: graded
      ? `Compared with your own past releases at the same check-in, not internet benchmarks. Your goal is “${goalName}”, so ${watch} matter most.`
      : `This is your first release here, so there is nothing to compare it with yet and nothing is graded. These numbers are what your next release is compared with. Your goal is “${goalName}”, so watch ${watch}.`,
    rows
  }
}

function verdictOf(value: number, average: number): ComparisonRow['verdict'] {
  if (average === 0) return value > 0 ? 'above' : 'about'
  if (value > average * (1 + ABOUT)) return 'above'
  if (value < average * (1 - ABOUT)) return 'below'
  return 'about'
}

/** The comparable numbers of one check-in. */
export function metricsOf(numbers: CheckInNumbers, derived: DerivedNumbers): MetricValues {
  return {
    spotifyStreams: numbers.spotifyStreams ?? null,
    spotifySaves: numbers.spotifySaves ?? null,
    saveRate: derived.saveRate,
    streamsPerListener: derived.streamsPerListener,
    followerGain: derived.totalFollowerGain,
    releaseEngagementPct: numbers.releaseEngagementPct ?? null,
    soundcloudPlays: numbers.soundcloudPlays ?? null,
    soundcloudReposts: numbers.soundcloudReposts ?? null,
    tiktokSoundUses: numbers.tiktokSoundUses ?? null,
    tiktokViews: numbers.tiktokViews ?? null,
    instagramReelsViews: numbers.instagramReelsViews ?? null
  }
}

/** A past single from the artist profile. Its numbers cover its first 28 days, so it only compares with R+28. */
export function pastReleaseNumbers(p: PastRelease): PastNumbers {
  return {
    title: p.title,
    releasedOn: p.releasedOn,
    metrics: {
      spotifyStreams: p.spotifyStreams,
      spotifySaves: p.spotifySaves,
      soundcloudPlays: p.soundcloudPlays,
      followerGain: p.followersGained
    }
  }
}

function ratio(top:number | null | undefined, bottom: number | null | undefined): number | null {
  return isNumber(top) && isNumber(bottom) && bottom > 0 ? top / bottom : null
}

function isNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

// ---------------------------------------------------------------- R+7 proposals, R+28 retrospective, next single

/** A check-in after the analyst ran, with what went wrong if Claude couldn't be reached. */
export interface CheckInAnalysis {
  checkIn: CheckIn
  problem: DraftProblem | null
}

export type ProposalDecision = 'accept' | 'reject'

/** The R+28 retrospective the check-in analyst writes, which the next release plan reads. */
export interface Retrospective {
  worked: string[]
  didnt: string[]
  /** 2 or 3 things to try on the next release. */
  tryNext: string[]
}

/** The retrospective as plain text, for prompts and copying. */
export function retrospectiveText(r: Retrospective): string {
  const list = (items: string[]) => items.map((i) => `- ${i}`).join('\n')
  return `What worked:\n${list(r.worked)}\n\nWhat didn’t:\n${list(r.didnt)}\n\nTry next time:\n${list(r.tryNext)}`
}

/** The R+7 suggestion to pitch the next single now, for a Friday at least four weeks out. */
export interface NextSingle {
  /** YYYY-MM-DD: the first Friday at least 28 days after the R+7 check-in (or today, if later). */
  releaseDay: string
  message: string
}

/** Weeks between singles the plan suggests at least. */
export const NEXT_SINGLE_WEEKS = 4

/**
 * The next-single suggestion made at R+7: pitch now, release on the first Friday at least four
 * weeks out, which also leaves the 21 days the Spotify pitch needs.
 */
export function nextSingleSuggestion(releaseDay: string, today: string): NextSingle {
  const from = [addDays(releaseDay, 7), today].sort()[1]!
  const day = firstWorkingFriday(addDays(from, NEXT_SINGLE_WEEKS * 7 - 21))
  const weeks = Math.floor(daysBetween(from, day) / 7)
  return {
    releaseDay: day,
    message: `If another track is ready, start its release now and pitch it for Friday ${longDay(day)}, ${weeks} weeks out. The pitch slot is free again now this song is live, and four weeks between singles keeps Release Radar fed without tiring curators.`
  }
}

function longDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
}
