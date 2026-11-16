import type { SoundCloudPlanId } from './profile'
import type { Release } from './release'
import { addDays, type PlanStep, type ReleasePlan } from './release-plan'

/**
 * The reminder service's rules (see #45, R10): pure, no I/O, no timers. The tray in the main
 * process asks dueReminders what to show every minute, with the clock passed in. Days are the
 * owner's local calendar days (YYYY-MM-DD) and times their local wall clock (HH:MM).
 */

export interface ReminderSettings {
  /** When the morning summary of today's steps arrives. */
  morningTime: string
  /** No notifications from quietFrom until quietTo (across midnight when quietFrom is later). */
  quietFrom: string
  quietTo: string
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { morningTime: '10:00', quietFrom: '23:00', quietTo: '09:00' }

/** The step that the 00:01 release-day ping is about. */
export const SOUNDCLOUD_GO_PUBLIC_STEP = 'soundcloud-go-public'
/** The time of the release-day SoundCloud ping, the one notification that ignores quiet hours. */
export const SOUNDCLOUD_PING_TIME = '00:01'
/** Hard-deadline notices come this many days before the deadline, and on the day. */
export const DEADLINE_NOTICE_DAYS_BEFORE = 3
/** The morning summary lists at most this many steps, then says how many more there are. */
const SUMMARY_MAX_LINES = 6

export type ReminderKind = 'morning-summary' | 'deadline-soon' | 'deadline-today' | 'soundcloud-go-public'

export interface Reminder {
  /** Unique per notification; the sent log keeps keys so nothing is sent twice. */
  key: string
  kind: ReminderKind
  title: string
  body: string
  /** The release to open when the notification is clicked; null for the summary across releases. */
  releaseId: number | null
}

export interface ReminderRelease {
  release: Pick<Release, 'id' | 'trackTitle' | 'status'>
  plan: ReleasePlan
}

export interface ReminderInput {
  releases: ReminderRelease[]
  /** The artist profile's SoundCloud plan; null when not answered yet. */
  soundcloudPlan: SoundCloudPlanId | null
  settings: ReminderSettings
  /** Keys of reminders already sent. */
  sent: ReadonlySet<string>
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function isTime(value: unknown): value is string {
  return typeof value === 'string' && TIME.test(value)
}

/**
 * Reads settings sent from the window. Loose (the default) keeps what is valid and falls back to
 * the defaults for the rest, for reading a saved row; strict throws on any bad time, for saving.
 */
export function parseReminderSettings(raw: unknown, { strict = false } = {}): ReminderSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const pick = (field: keyof ReminderSettings): string => {
    const value = r[field]
    if (isTime(value)) return value
    if (strict) throw new Error(`Pick a time (hours and minutes) for ${field}`)
    return DEFAULT_REMINDER_SETTINGS[field]
  }
  return { morningTime: pick('morningTime'), quietFrom: pick('quietFrom'), quietTo: pick('quietTo') }
}

/** True inside quiet hours. Equal start and end means no quiet hours. */
export function isQuietTime(time: string, settings: ReminderSettings): boolean {
  const { quietFrom: from, quietTo: to } = settings
  if (from === to) return false
  return from < to ? time >= from && time < to : time >= from || time < to
}

/** When the day's reminders go out: the morning time, held until quiet hours end if it falls inside them. */
export function morningSendTime(settings: ReminderSettings): string {
  return isQuietTime(settings.morningTime, settings) ? settings.quietTo : settings.morningTime
}

/**
 * The reminders to show now and not sent yet. Each fires at its time on its day, or later that
 * same day if the PC was off or asleep, but never inside quiet hours, except the 00:01 SoundCloud
 * ping on release day. A reminder whose day has passed is never sent.
 */
export function dueReminders(input: ReminderInput, now: Date): Reminder[] {
  const day = localDay(now)
  const time = localTime(now)
  const quiet = isQuietTime(time, input.settings)
  const active = input.releases.filter((r) => r.release.status === 'active')

  const due: Reminder[] = []
  if (time >= SOUNDCLOUD_PING_TIME) due.push(...soundcloudPings(active, input.soundcloudPlan, day))
  if (!quiet && time >= morningSendTime(input.settings)) {
    const summary = morningSummary(active, day)
    if (summary) due.push(summary)
    due.push(...deadlineNotices(active, day))
  }
  return due.filter((r) => !input.sent.has(r.key))
}

function morningSummary(releases: ReminderRelease[], day: string): Reminder | null {
  const named = releases.length > 1
  const lines: string[] = []
  let overdue = 0
  for (const { release, plan } of releases) {
    for (const s of plan.steps) {
      if (s.status === 'open' && s.dueDate === day) lines.push(named ? `${release.trackTitle}: ${s.step.title}` : s.step.title)
      if (s.status === 'missed' || (s.status === 'open' && s.dueDate < day)) overdue++
    }
  }
  // Only today's steps send a summary; overdue ones ride along rather than nagging every morning.
  if (lines.length === 0) return null

  const shown = lines.slice(0, SUMMARY_MAX_LINES).map((l) => `• ${l}`)
  if (lines.length > shown.length) shown.push(`and ${lines.length - shown.length} more`)
  if (overdue > 0) shown.push(`${overdue} overdue step${overdue === 1 ? '' : 's'} waiting too`)
  const title = `Today: ${lines.length} step${lines.length === 1 ? '' : 's'}`
  return {
    key: `morning-summary:${day}`,
    kind: 'morning-summary',
    title,
    body: shown.join('\n'),
    releaseId: releases.length === 1 ? (releases[0]?.release.id ?? null) : null
  }
}

function deadlineNotices(releases: ReminderRelease[], day: string): Reminder[] {
  const soon = addDays(day, DEADLINE_NOTICE_DAYS_BEFORE)
  const notices: Reminder[] = []
  for (const { release, plan } of releases) {
    for (const s of openHardDeadlines(plan)) {
      if (s.dueDate === day) notices.push(deadlineNotice('deadline-today', release, s, 'Hard deadline today'))
      if (s.dueDate === soon) {
        notices.push(deadlineNotice('deadline-soon', release, s, `Hard deadline in ${DEADLINE_NOTICE_DAYS_BEFORE} days`))
      }
    }
  }
  return notices
}

function openHardDeadlines(plan: ReleasePlan): PlanStep[] {
  return plan.steps.filter((s) => s.hardDeadline && s.status === 'open')
}

function deadlineNotice(
  kind: 'deadline-soon' | 'deadline-today',
  release: ReminderRelease['release'],
  s: PlanStep,
  title: string
): Reminder {
  return {
    key: `${kind}:${release.id}:${s.stepId}:${s.dueDate}`,
    kind,
    title: `${title}: ${s.step.title}`,
    body: `${release.trackTitle}. ${s.step.why}`,
    releaseId: release.id
  }
}

/** Whether the owner has to make the SoundCloud track public by hand (no scheduled release). */
export function needsSoundCloudPing(soundcloudPlan: SoundCloudPlanId | null): boolean {
  return soundcloudPlan !== 'artist-pro'
}

function soundcloudPings(releases: ReminderRelease[], soundcloudPlan: SoundCloudPlanId | null, day: string): Reminder[] {
  if (!needsSoundCloudPing(soundcloudPlan)) return []
  return releases.flatMap(({ release, plan }) => {
    const step = plan.steps.find((s) => s.stepId === SOUNDCLOUD_GO_PUBLIC_STEP)
    if (!step || step.status !== 'open' || step.dueDate !== day) return []
    return [
      {
        key: `${SOUNDCLOUD_GO_PUBLIC_STEP}:${release.id}:${day}`,
        kind: 'soundcloud-go-public' as const,
        title: `Release day: make “${release.trackTitle}” public on SoundCloud`,
        body: 'Your plan can’t schedule it, so switch the private track to public now, then turn on amplification.',
        releaseId: release.id
      }
    ]
  })
}

/** The machine's local calendar day, YYYY-MM-DD. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The machine's local wall-clock time, HH:MM. */
export function localTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}
