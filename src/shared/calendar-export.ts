import type { SoundCloudPlanId } from './profile'
import type { Release } from './release'
import { addDays, type PlanStep, type ReleasePlan } from './release-plan'
import {
  DEADLINE_NOTICE_DAYS_BEFORE,
  needsSoundCloudPing,
  SOUNDCLOUD_GO_PUBLIC_STEP,
  SOUNDCLOUD_PING_TIME,
  type ReminderSettings
} from './reminders'

/**
 * The one-way calendar export (see #45, R10): a release plan as an iCalendar (.ics) file, so
 * reminders reach the owner's phone when the PC is off. Pure, no I/O. Every step is an all-day
 * event on its due day. UIDs are stable, so importing a newer export updates the same events.
 * Alarms copy the tray's reminders: hard deadlines 3 days before and on the day at the morning
 * time, and the 00:01 release-day SoundCloud ping when the plan can't schedule the release.
 */
export interface CalendarExportInput {
  release: Pick<Release, 'id' | 'trackTitle'>
  plan: ReleasePlan
  soundcloudPlan: SoundCloudPlanId | null
  settings: ReminderSettings
  /** Written as each event's DTSTAMP. */
  now: Date
}

export function planToIcs({ release, plan, soundcloudPlan, settings, now }: CalendarExportInput): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Elynt Music Tool//Release Assistant//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(`${release.trackTitle} release plan`)}`
  ]
  for (const s of plan.steps) lines.push(...stepEvent(s, release, stamp, soundcloudPlan, settings))
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}

function stepEvent(
  s: PlanStep,
  release: CalendarExportInput['release'],
  stamp: string,
  soundcloudPlan: SoundCloudPlanId | null,
  settings: ReminderSettings
): string[] {
  const open = s.status === 'open' || s.status === 'missed'
  const prefix = (s.status === 'done' ? 'Done: ' : '') + (s.hardDeadline ? 'HARD DEADLINE: ' : '')
  const lines = [
    'BEGIN:VEVENT',
    `UID:elynt-release-${release.id}-${s.stepId}@elynt-music-tool`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compactDate(s.dueDate)}`,
    `DTEND;VALUE=DATE:${compactDate(addDays(s.dueDate, 1))}`,
    `SUMMARY:${escapeText(`${prefix}${s.step.title} (${release.trackTitle})`)}`,
    `DESCRIPTION:${escapeText([s.step.what, `Why: ${s.step.why}`, `How: ${s.step.how}`].join('\n'))}`,
    'TRANSP:TRANSPARENT'
  ]
  if (s.status === 'skipped') lines.push('STATUS:CANCELLED')
  if (s.hardDeadline) lines.push('PRIORITY:1', 'CATEGORIES:Hard deadline')

  if (open && s.hardDeadline) {
    const morning = minutesOf(settings.morningTime)
    lines.push(...alarm(duration(morning - DEADLINE_NOTICE_DAYS_BEFORE * 24 * 60), `In ${DEADLINE_NOTICE_DAYS_BEFORE} days: ${s.step.title}`))
    lines.push(...alarm(duration(morning), `Today: ${s.step.title}`))
  }
  if (open && s.stepId === SOUNDCLOUD_GO_PUBLIC_STEP && needsSoundCloudPing(soundcloudPlan)) {
    lines.push(...alarm(duration(minutesOf(SOUNDCLOUD_PING_TIME)), `Make “${release.trackTitle}” public on SoundCloud`))
  }
  lines.push('END:VEVENT')
  return lines
}

function alarm(trigger: string, description: string): string[] {
  return ['BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:${trigger}`, `DESCRIPTION:${escapeText(description)}`, 'END:VALARM']
}

/** An iCalendar duration from a number of minutes after the event starts (negative: before). */
function duration(minutes: number): string {
  const sign = minutes < 0 ? '-' : ''
  let rest = Math.abs(minutes)
  const days = Math.floor(rest / (24 * 60))
  rest -= days * 24 * 60
  const hours = Math.floor(rest / 60)
  const mins = rest - hours * 60
  const time = `${hours > 0 || mins > 0 || days === 0 ? `${hours}H` : ''}${mins > 0 ? `${mins}M` : ''}`
  return `${sign}P${days > 0 ? `${days}D` : ''}${time ? `T${time}` : ''}`
}

function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number) as [number, number]
  return h * 60 + m
}

function compactDate(day: string): string {
  return day.replace(/-/g, '')
}

/** TEXT values escape backslashes, semicolons, commas and newlines (RFC 5545 3.3.11). */
function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

const utf8 = new TextEncoder()

/** Folds a content line at 75 octets, never inside a UTF-8 character (RFC 5545 3.1). */
function fold(line: string): string {
  const parts: string[] = []
  let current = ''
  let size = 0
  for (const ch of line) {
    const bytes = utf8.encode(ch).length
    const limit = parts.length === 0 ? 75 : 74 // continuation lines start with a space
    if (size + bytes > limit) {
      parts.push(current)
      current = ''
      size = 0
    }
    current += ch
    size += bytes
  }
  parts.push(current)
  return parts.join('\r\n ')
}

/** "Neon Rain release plan.ics", with characters Windows won't allow in a file name taken out. */
export function calendarFileName(trackTitle: string): string {
  const safe = trackTitle.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim() || 'Release'
  return `${safe} release plan.ics`
}
