import { useEffect, useState } from 'react'
import {
  fieldsFor,
  type CheckIn,
  type CheckInField,
  type CheckInKind,
  type CheckInAnalysis,
  type CheckInNumbers,
  type ComparisonRow
} from '../../shared/check-in'
import { PLATFORMS } from '../../shared/profile'
import type { Proposal } from '../../shared/proposals'
import type { ReleaseToday } from '../../shared/release'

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
  onSaved,
  onPlanChanged
}: {
  releaseId: number
  kind: CheckInKind
  onSaved: () => void
  /** An accepted R+7 proposal changed the plan. */
  onPlanChanged?: (release: ReleaseToday) => void
}) {
  const fields = fieldsFor(kind)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState<CheckIn | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [analysing, setAnalysing] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  /** R+7 proposals or the R+28 retrospective, through Claude; offline it says so and keeps the numbers. */
  const analyse = async () => {
    if (kind === 'baseline') return
    setProblem(null)
    setAnalysing(true)
    try {
      const result: CheckInAnalysis =
        kind === 'd7' ? await window.elynt.checkIns.propose(releaseId) : await window.elynt.checkIns.retrospect(releaseId)
      setSaved(result.checkIn)
      if (result.problem) setProblem(result.problem.message)
    } catch (e) {
      setProblem(message(e))
    } finally {
      setAnalysing(false)
    }
  }

  const decide = async (p: Proposal, decision: 'accept' | 'reject') => {
    setProblem(null)
    try {
      const result = await window.elynt.checkIns.decide(releaseId, p.id, decision)
      setSaved(result.checkIn)
      if (decision === 'accept') onPlanChanged?.(result.release)
    } catch (e) {
      setProblem(message(e))
    }
  }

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
      // The first save of R+7 or R+28 goes straight on to proposals or the retrospective.
      const empty = kind === 'd7' ? result.proposals.length === 0 : kind === 'd28' && result.retrospective === null
      if (empty) void analyse()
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
      {saved?.nextSingle && (
        <div className="check-in-next-single">
          <h4>Your next single</h4>
          <p>{saved.nextSingle.message}</p>
        </div>
      )}
      {saved && kind === 'd7' && (
        <Proposals
          proposals={saved.proposals}
          busy={analysing}
          problem={problem}
          onAgain={() => void analyse()}
          onDecide={(p, d) => void decide(p, d)}
        />
      )}
      {saved && kind === 'd28' && (
        <section className="check-in-retro">
          <h4>Retrospective</h4>
          {saved.retrospective ? (
            <>
              <RetroList title="What worked" items={saved.retrospective.worked} />
              <RetroList title="What didn’t" items={saved.retrospective.didnt} />
              <RetroList title="Try next time" items={saved.retrospective.tryNext} />
              <p className="hint">Your next release plan reads this. The release is closed, so its reminders stop.</p>
            </>
          ) : (
            !analysing && <p className="hint">Claude writes what worked, what didn’t and 2 or 3 things to try next time.</p>
          )}
          {analysing && <p className="hint">Writing the retrospective…</p>}
          {problem && <p className="error">{problem}</p>}
          <button onClick={() => void analyse()} disabled={analysing}>
            {saved.retrospective ? 'Write it again' : 'Write the retrospective'}
          </button>
        </section>
      )}
    </div>
  )
}

function Proposals({
  proposals,
  busy,
  problem,
  onAgain,
  onDecide
}: {
  proposals: Proposal[]
  busy: boolean
  problem: string | null
  onAgain: () => void
  onDecide: (p: Proposal, decision: 'accept' | 'reject') => void
}) {
  return (
    <section className="check-in-proposals">
      <h4>Suggested changes to the rest of the plan</h4>
      {proposals.length === 0 && !busy && <p className="hint">No suggestions yet.</p>}
      <ul>
        {proposals.map((p) => (
          <li key={p.id} className={`proposal ${p.status}`}>
            <strong>{p.title}</strong>
            {p.why && <p className="hint">{p.why}</p>}
            {p.status === 'pending' ? (
              <div className="release-start-row">
                <button className="add" onClick={() => onDecide(p, 'accept')}>
                  Accept
                </button>
                <button onClick={() => onDecide(p, 'reject')}>Reject</button>
              </div>
            ) : (
              <span className="badge">{p.status === 'accepted' ? 'Accepted: on the plan' : 'Rejected'}</span>
            )}
          </li>
        ))}
      </ul>
      {busy && <p className="hint">Claude is reading your numbers…</p>}
      {problem && <p className="error">{problem}</p>}
      <button onClick={onAgain} disabled={busy}>
        {proposals.length ? 'Suggest again' : 'Suggest changes'}
      </button>
    </section>
  )
}

function RetroList({ title, items }: { title: string; items: string[] }) {
  return (
    <>
      <h5>{title}</h5>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </>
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
