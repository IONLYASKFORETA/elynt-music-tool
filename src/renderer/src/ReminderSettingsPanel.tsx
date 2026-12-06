import { useEffect, useState } from 'react'
import type { ReminderSettings } from '../../shared/reminders'

function message(e: unknown): string {
  return String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '')
}

/** The tray's reminder times (R10): when the morning summary comes, and the quiet hours. */
export function ReminderSettingsPanel() {
  const [saved, setSaved] = useState<ReminderSettings | null>(null)
  const [draft, setDraft] = useState<ReminderSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.elynt.reminders
      .settings()
      .then((s) => {
        setSaved(s)
        setDraft(s)
      })
      .catch((e: unknown) => setError(message(e)))
  }, [])

  if (!draft || !saved) return error ? <p className="error">{error}</p> : null
  const changed = (Object.keys(draft) as (keyof ReminderSettings)[]).some((k) => draft[k] !== saved[k])
  const field = (key: keyof ReminderSettings, label: string) => (
    <label>
      <span>{label}</span>
      <input type="time" value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  )

  const save = async () => {
    setError(null)
    try {
      const s = await window.elynt.reminders.saveSettings(draft)
      setSaved(s)
      setDraft(s)
    } catch (e) {
      setError(message(e))
    }
  }

  return (
    <details className="reminder-settings">
      <summary>Reminders</summary>
      <p>
        The app stays in the system tray when you close the window. It sends a summary of today’s steps each morning,
        and a notice 3 days before each hard deadline and on the day. Nothing arrives in quiet hours, except a 00:01
        release-day ping to make the SoundCloud track public when you aren’t on Artist Pro.
      </p>
      {field('morningTime', 'Morning summary at')}
      {field('quietFrom', 'Quiet from')}
      {field('quietTo', 'Quiet until')}
      <button disabled={!changed} onClick={() => void save()}>
        Save
      </button>
      {error && <p className="error">{error}</p>}
    </details>
  )
}
