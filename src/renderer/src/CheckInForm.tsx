import { useEffect, useState } from 'react'
import {
  fieldsFor,
  type CheckIn,
  type CheckInField,
  type CheckInKind,
  type CheckInNumbers,
  type ComparisonRow
} from '../../shared/check-in'
import { PLATFORMS } from '../../shared/profile'

function message(e: unknown): string {
  return String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '')
}

const whole = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 })
const two = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })

function show(value: number, percent = false): string {
  return percent ? `${two.format(value * 100)}%` : Number.isInteger(value) ? whole.format(value) : two.format(value)
}

const VERDICT_NAMES: Record<NonNullable<ComparisonRow['verdict']>, string> = {
  above: 'Above your usual',
  about: 'About your usual',
  below: 'Below your usual'
}

/**
 * A check-in form on its plan step (R8): one box per number with where to find it, any of them
 * blank. Once saved it shows the derived numbers and how they compare with past releases.
 */
export function CheckInForm({
  releaseId,
  kind,
  onSaved
}: {
  releaseId: number
  kind: CheckInKind
  onSaved: () => void
}) {
  const fields = fieldsFor(kind)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState<CheckIn | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    window.elynt.checkIns.list(releaseId).then(
      (all) => {
        const mine = all.find((c) => c.kind === kind) ?? null
        setSaved(mine)
        if (mine) setTyped(toTyped(mine.numbers))
      },
      (e: unknown) => setError(message(e))
    )
  }, [releaseId, kind])

  const save = async () => {
    setError(null)
    setBusy(true)
    try {
      const numbers: Record<string, string | null> = {}
      for (const f of fields) numbers[f.key] = typed[f.key]?.trim() || null
      const result = await window.elynt.checkIns.save(releaseId, kind, numbers)
      setSaved(result)
      setTyped(toTyped(result.numbers))
      onSaved()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="check-in">
      <p className="hint">
        Leave any number blank if you can’t find it. Your follower counts also update your artist profile.
      </p>
      {PLATFORMS.map((p) => {
        const mine = fields.filter((f) => f.platform === p.id)
        if (mine.length === 0) return null
        return (
          <fieldset key={p.id} className="check-in-platform">
            <legend>
              {p.name}
              {mine.every((f) => f.optional) && <small> (optional)</small>}
            </legend>
            {mine.map((f) => (
              <NumberField
                key={f.key}
                field={f}
                value={typed[f.key] ?? ''}
                onChange={(v) => setTyped((old) => ({ ...old, [f.key]: v }))}
              />
            ))}
          </fieldset>
        )
      })}
      {error && <p className="error">{error}</p>}
      <button className="add" onClick={() => void save()} disabled={busy}>
        {saved ? 'Save changes' : 'Save check-in'}
      </button>
      {saved && <Results checkIn={saved} />}
    </div>
  )
}

function NumberField({
  field: f,
  value,
  onChange
}: {
  field: CheckInField
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="check-in-field">
      <span>
        {f.label}
        {f.percent ? ' (%)' : ''}
      </span>
      <input inputMode="decimal" value={value} placeholder="blank" onChange={(e) => onChange(e.target.value)} />
      <small className="check-in-where">Where: {f.where}</small>
    </label>
  )
}

function Results({ checkIn }: { checkIn: CheckIn }) {
  const d = checkIn.derived
  const gains = Object.entries(d.followerGain)
  const name = (id: string) => PLATFORMS.find((p) => p.id === id)?.name ?? id
  const signed = (n: number) => (n > 0 ? `+${whole.format(n)}` : whole.format(n))

  if (checkIn.kind === 'baseline') {
    return <p className="hint">Saved. These follower counts are the baseline for follower gain at R+7 and R+28.</p>
  }
  return (
    <div className="check-in-results">
      <h4>Worked out for you</h4>
      <dl>
        <dt>Save rate</dt>
        <dd>{d.saveRate === null ? 'Needs Spotify saves and listeners' : show(d.saveRate, true)}</dd>
        <dt>Streams per listener</dt>
        <dd>{d.streamsPerListener === null ? 'Needs Spotify streams and listeners' : show(d.streamsPerListener)}</dd>
        <dt>Follower gain</dt>
        <dd>
          {d.totalFollowerGain === null
            ? 'Needs follower counts here and on the release-day check-in'
            : `${signed(d.totalFollowerGain)} (${gains.map(([id, n]) => `${name(id)} ${signed(n)}`).join(', ')})`}
        </dd>
      </dl>
      {checkIn.comparison && (
        <>
          <h4>Compared with your past releases</h4>
          <p className="hint">{checkIn.comparison.note}</p>
          {checkIn.comparison.rows.length > 0 && (
            <table className="check-in-compare">
              <thead>
                <tr>
                  <th>Number</th>
                  <th>This release</th>
                  <th>Your past average</th>
                  <th>Your best</th>
                  {checkIn.comparison.graded && <th />}
                </tr>
              </thead>
              <tbody>
                {checkIn.comparison.rows.map((r) => (
                  <tr key={r.key} className={r.forGoal ? 'for-goal' : undefined}>
                    <td>
                      {r.name}
                      {r.forGoal && <span className="badge">Goal</span>}
                    </td>
                    <td>{show(r.value, r.percent)}</td>
                    <td>{r.pastAverage === null ? '–' : show(r.pastAverage, r.percent)}</td>
                    <td>{r.pastBest === null ? '–' : show(r.pastBest, r.percent)}</td>
                    {checkIn.comparison?.graded && <td>{r.verdict ? VERDICT_NAMES[r.verdict] : 'No past number'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  )
}

function toTyped(numbers: CheckInNumbers): Record<string, string> {
  const typed: Record<string, string> = {}
  for (const [key, value] of Object.entries(numbers))
    typed[key] = value === null || value === undefined ? '' : String(value)
  return typed
}
