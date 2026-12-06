import { calendarFileName, planToIcs } from '../shared/calendar-export'
import {
  DEFAULT_REMINDER_SETTINGS,
  dueReminders,
  parseReminderSettings,
  type Reminder,
  type ReminderRelease,
  type ReminderSettings
} from '../shared/reminders'
import type { SuiteDatabase } from './db/database'
import type { ProfileStore } from './profile'
import type { ReleaseStore } from './releases'

/**
 * The reminder service (R10): reads the plans and the profile, asks the pure rules in
 * shared/reminders what is due, shows it through `notify` and logs it so a restart never shows
 * it twice. The tray calls tick() every minute; the clock and the notifier are passed in.
 */
export interface ReminderService {
  /** Shows every reminder due now that has not been shown yet. */
  tick(): Reminder[]
  settings(): ReminderSettings
  /** Saves the morning time and quiet hours. Throws on a time that isn't HH:MM. */
  saveSettings(input: unknown): ReminderSettings
  /** A release plan as an .ics file, with a suggested file name. */
  calendar(releaseId: number): { fileName: string; text: string }
}

export interface ReminderServiceDeps {
  releases: ReleaseStore
  profile: ProfileStore
  notify: (reminder: Reminder) => void
  now?: () => Date
}

interface SettingsRow {
  morning_time: string
  quiet_from: string
  quiet_to: string
}

export function createReminderService(
  db: SuiteDatabase,
  { releases, profile, notify, now = () => new Date() }: ReminderServiceDeps
): ReminderService {
  const readSettings = db.prepare('SELECT morning_time, quiet_from, quiet_to FROM reminder_settings WHERE id = 1')
  const writeSettings = db.prepare(`
    INSERT INTO reminder_settings (id, morning_time, quiet_from, quiet_to) VALUES (1, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET morning_time = excluded.morning_time, quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to
  `)
  const readSent = db.prepare('SELECT key FROM reminders_sent')
  const logSent = db.prepare('INSERT OR IGNORE INTO reminders_sent (key, sent_at) VALUES (?, ?)')

  const settings = (): ReminderSettings => {
    const row = readSettings.get() as unknown as SettingsRow | undefined
    if (!row) return { ...DEFAULT_REMINDER_SETTINGS }
    return parseReminderSettings({ morningTime: row.morning_time, quietFrom: row.quiet_from, quietTo: row.quiet_to })
  }

  return {
    tick() {
      const active: ReminderRelease[] = releases
        .list()
        .filter((r) => r.status === 'active')
        .flatMap((r) => {
          const found = releases.get(r.id)
          return found ? [found] : []
        })
      const sent = new Set((readSent.all() as unknown as { key: string }[]).map((r) => r.key))
      const at = now()
      const due = dueReminders(
        { releases: active, soundcloudPlan: profile.get().setupCheck.soundcloudPlan, settings: settings(), sent },
        at
      )
      for (const reminder of due) {
        // Logged first: a notifier that throws must not make the next tick show it again and again.
        logSent.run(reminder.key, at.toISOString())
        notify(reminder)
      }
      return due
    },
    settings,
    saveSettings(input) {
      const parsed = parseReminderSettings(input, { strict: true })
      writeSettings.run(parsed.morningTime, parsed.quietFrom, parsed.quietTo)
      return parsed
    },
    calendar(releaseId) {
      const found = releases.get(releaseId)
      if (!found) throw new Error(`No release with id ${releaseId}`)
      const text = planToIcs({
        release: found.release,
        plan: found.plan,
        soundcloudPlan: profile.get().setupCheck.soundcloudPlan,
        settings: settings(),
        now: now()
      })
      return { fileName: calendarFileName(found.release.trackTitle), text }
    }
  }
}
