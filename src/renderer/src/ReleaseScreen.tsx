import { createContext, Fragment, useCallback, useContext, useEffect, useState } from 'react'
import { DRAFT_SPECS, draftBlanks, type Draft, type StepDrafts } from '../../shared/drafts'
import { formatOffset, LANES, STEP_RULES, TAGS } from '../../shared/playbook'
import type { Release, ReleaseToday, ReleaseWithPlan } from '../../shared/release'
import { boardOf } from '../../shared/release-board'
import { GOALS, type GoalId } from '../../shared/profile'
import {
  CADENCE_WINDOWS,
  checkReleaseDay,
  isCalendarDate,
  isPostingStep,
  localDay,
  stepBudget,
  stepsByPhase,
  type Cadence,
  type PlanStep,
  type ReleasePlan
} from '../../shared/release-plan'
import { SUBGENRES, subgenreName, type SubgenreId } from '../../shared/subgenres'
import {
  countdownLabel,
  stepActionWarning,
  todayView,
  type LostDeadline,
  type StepAction,
  type TodayView
} from '../../shared/release-plan-actions'
import type { Track } from '../../shared/track'
import { checkInKindOfStep } from '../../shared/check-in'
import { CheckInForm } from './CheckInForm'
import { PromoClips, showsPromoClips } from './PromoClips'
import { ReminderSettingsPanel } from './ReminderSettingsPanel'

function message(e: unknown): string {
  return String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '')
}

/** "Fri 15 Jan 2027". Dates are calendar days, so they are read and shown in UTC. */
function formatDay(date: string, withYear = true): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {})
  })
}

const PLAN_TABS = [
  { id: 'today', name: 'Today' },
  { id: 'timeline', name: 'Timeline' },
  { id: 'board', name: 'Board' }
] as const

type PlanTab = (typeof PLAN_TABS)[number]['id']

/** The open plan, for step details that show plan-wide things such as the budget split. */
const PlanContext = createContext<ReleasePlan | null>(null)
/** The release whose plan is showing, for step parts that save to it (check-in forms, drafts). */
const ReleaseIdContext = createContext<number | null>(null)
/** Shows a plan changed from inside a step, such as an accepted R+7 proposal. */
const PlanChangedContext = createContext<((next: ReleaseToday) => void) | null>(null)

function dollars(amount: number): string {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`
}
type OnAct = (step: PlanStep, action: StepAction) => void

/** The Release Assistant: start a release, then see its plan. */
export function ReleaseScreen({ tracks }: { tracks: Track[] }) {
  const [releases, setReleases] = useState<Release[]>([])
  const [openId, setOpenId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const list = await window.elynt.releases.list()
    setReleases(list)
    return list
  }, [])

  useEffect(() => {
    refresh()
      .then((list) => setOpenId((id) => id ?? list[0]?.id ?? null))
      .catch((e: unknown) => setError(message(e)))
  }, [refresh])

  return (
    <div className="release">
      {error && <p className="error">{error}</p>}
      <div className="release-bar">
        {releases.map((r) => (
          <button
            key={r.id}
            className={r.id === openId ? 'track-pick active' : 'track-pick'}
            aria-pressed={r.id === openId}
            onClick={() => setOpenId(r.id)}
          >
            <span className="title">{r.trackTitle}</span>
            <span className="path">Release day {formatDay(r.releaseDay)}</span>
          </button>
        ))}
        <button className={openId === null ? 'track-pick active' : 'track-pick'} onClick={() => setOpenId(null)}>
          <span className="title">+ New release</span>
          <span className="path">Pick a track and a Friday</span>
        </button>
      </div>

      {openId === null ? (
        <StartRelease
          tracks={tracks}
          onStarted={async (started) => {
            await refresh()
            setOpenId(started.release.id)
          }}
        />
      ) : (
        <ReleasePlanView key={openId} releaseId={openId} />
      )}
      <ReminderSettingsPanel />
    </div>
  )
}

function StartRelease({ tracks, onStarted }: { tracks: Track[]; onStarted: (r: ReleaseWithPlan) => Promise<void> }) {
  const [trackId, setTrackId] = useState<number | ''>('')
  const [releaseDay, setReleaseDay] = useState('')
  const [subgenre, setSubgenre] = useState<SubgenreId | ''>('')
  const [budget, setBudget] = useState('')
  const [goal, setGoal] = useState<GoalId | ''>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const today = localDay(new Date())
  const pastDay = isCalendarDate(releaseDay) && releaseDay < today
  const warnings = isCalendarDate(releaseDay) && !pastDay ? checkReleaseDay(releaseDay, today) : []
  const shortNotice = warnings.some((w) => w.kind === 'short-notice')

  const start = async () => {
    if (trackId === '' || !releaseDay) return
    setBusy(true)
    setError(null)
    try {
      const overrides = {
        subgenre: subgenre === '' ? null : subgenre,
        budget: budget.trim() === '' ? null : Number(budget),
        goal: goal === '' ? null : goal
      }
      await onStarted(await window.elynt.releases.start({ trackId, releaseDay, overrides, compress: shortNotice }))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="release-start">
      <h2>Start a release</h2>
      <p className="hint">
        Pick the track, or add it with + Add track by choosing its mixdown. Then pick a Friday about six weeks away: the
        plan counts back from that day.
      </p>
      <div className="release-start-row">
        <label className="field">
          <span>Track</span>
          <select value={trackId} onChange={(e) => setTrackId(e.target.value === '' ? '' : Number(e.target.value))}>
            <option value="">Pick a track…</option>
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Release day</span>
          <input type="date" value={releaseDay} onChange={(e) => setReleaseDay(e.target.value)} />
        </label>
        <button className="add" onClick={start} disabled={busy || trackId === '' || !releaseDay || pastDay}>
          {busy ? 'Building plan…' : shortNotice ? 'Go ahead with a compressed plan' : 'Build the plan'}
        </button>
      </div>
      {pastDay && <p className="error">That day has passed. Pick a release day from today on.</p>}
      {warnings.map((w) => (
        <p key={w.kind} className="plan-warning" role="alert">
          {w.message}{' '}
          <button className="link" onClick={() => setReleaseDay(w.suggestedDay)}>
            Use {formatDay(w.suggestedDay)}
          </button>
        </p>
      ))}
      <details className="release-overrides">
        <summary>This release only: subgenre, budget and goal</summary>
        <p className="hint">Leave these blank to use your artist profile.</p>
        <div className="release-start-row">
          <label className="field">
            <span>Subgenre</span>
            <select value={subgenre} onChange={(e) => setSubgenre(e.target.value as SubgenreId | '')}>
              <option value="">From your profile</option>
              {SUBGENRES.map((g) => (
                <option key={g.id} value={g.id}>
                  {subgenreName(g.id)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Budget (USD)</span>
            <input type="number" min="0" step="0.01" value={budget} onChange={(e) => setBudget(e.target.value)} />
          </label>
          <label className="field">
            <span>Goal</span>
            <select value={goal} onChange={(e) => setGoal(e.target.value as GoalId | '')}>
              <option value="">From your profile</option>
              {GOALS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
      {error && <p className="error">{error}</p>}
    </section>
  )
}

function ReleasePlanView({ releaseId }: { releaseId: number }) {
  const [data, setData] = useState<ReleaseToday | null>(null)
  const [lost, setLost] = useState<LostDeadline[]>([])
  const [tab, setTab] = useState<PlanTab>('today')
  const [newDay, setNewDay] = useState('')
  const [error, setError] = useState<string | null>(null)

  const show = useCallback((next: ReleaseToday | null) => {
    setData(next)
    if (next && next.lost.length > 0) setLost((old) => [...old, ...next.lost])
  }, [])

  useEffect(() => {
    window.elynt.releases.openToday(releaseId).then(show, (e: unknown) => setError(message(e)))
  }, [releaseId, show])

  const run = async (call: () => Promise<ReleaseToday>) => {
    setError(null)
    try {
      show(await call())
    } catch (e) {
      setError(message(e))
    }
  }

  const act: OnAct = (step, action) => {
    const warning = stepActionWarning(step, action)
    if (warning && !window.confirm(warning)) return
    void run(() => window.elynt.releases.actOnStep(releaseId, step.stepId, action))
  }

  const moveDay = () => {
    if (!newDay || !data || newDay === data.release.releaseDay) return
    const ok = window.confirm(
      `Move release day to ${formatDay(newDay)}? Every step moves with it; steps you finished stay finished.`
    )
    if (ok) void run(() => window.elynt.releases.moveReleaseDay(releaseId, newDay)).then(() => setNewDay(''))
  }

  const exportCalendar = async () => {
    setError(null)
    try {
      await window.elynt.reminders.exportCalendar(releaseId)
    } catch (e) {
      setError(message(e))
    }
  }

  if (!data) return error ? <p className="error">{error}</p> : null
  const { release, plan } = data
  const view = todayView(plan, data.today)

  return (
    <section className="plan">
      <header className="plan-head">
        <div>
          <h2>{release.trackTitle}</h2>
          <p>
            Release day <strong>{formatDay(release.releaseDay)}</strong> · playbook v{release.playbookVersion}
          </p>
        </div>
        <div className="plan-stats">
          <div>
            <strong>{countdownLabel(view.daysToRelease)}</strong>
          </div>
          <div>
            <strong>
              {view.stepsDone} of {view.stepsTotal}
            </strong>{' '}
            steps done
          </div>
          <label className="plan-move-day">
            <span>Move release day</span>
            <input type="date" value={newDay} onChange={(e) => setNewDay(e.target.value)} />
            <button onClick={moveDay} disabled={!newDay || newDay === release.releaseDay}>
              Move
            </button>
          </label>
          <button
            title="Writes every dated step to an .ics file for your phone's calendar. Export again after changes."
            onClick={() => void exportCalendar()}
          >
            Export to calendar
          </button>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {lost.map((l) => (
        <p key={l.stepId} className="plan-lost" role="alert">
          {l.message}
        </p>
      ))}
      {plan.warnings.map((w) => (
        <p key={w.kind} className="plan-warning">
          {w.kind === 'short-notice' && plan.compressed
            ? 'Compressed plan: release day was under 21 days away when it was planned, so the Spotify pitch steps were left out and overdue steps were moved to that day.'
            : w.message}
        </p>
      ))}
      <PlanSettings
        key={JSON.stringify(plan.cadence)}
        plan={plan}
        onCadence={(cadence) =>
          void run(async () => {
            await window.elynt.releases.setCadence(releaseId, cadence)
            return (await window.elynt.releases.openToday(releaseId)) as ReleaseToday
          })
        }
      />
      <div className="plan-tabs" role="tablist">
        {PLAN_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'plan-tab active' : 'plan-tab'}
            onClick={() => setTab(t.id)}
          >
            {t.name}
          </button>
        ))}
      </div>
      <ReleaseIdContext.Provider value={releaseId}>
        <PlanChangedContext.Provider value={show}>
          <PlanContext.Provider value={plan}>
            {tab === 'today' && <Today view={view} today={data.today} onAct={act} />}
            {tab === 'timeline' && <Timeline plan={plan} onAct={act} />}
            {tab === 'board' && <Board plan={plan} today={data.today} onAct={act} />}
          </PlanContext.Provider>
        </PlanChangedContext.Provider>
      </ReleaseIdContext.Provider>
    </section>
  )
}

/** The budget split and the posting cadence (#62). Changing the cadence rebuilds the posting days. */
function PlanSettings({ plan, onCadence }: { plan: ReleasePlan; onCadence: (cadence: Cadence) => void }) {
  const [cadence, setCadence] = useState<Cadence>(plan.cadence)
  const changed = CADENCE_WINDOWS.some((w) => cadence[w.id] !== plan.cadence[w.id])
  const { total, curatorReviews, djPool, heldBack } = plan.budget

  return (
    <details className="plan-settings">
      <summary>
        Budget {dollars(total)} · posting {CADENCE_WINDOWS.map((w) => plan.cadence[w.id]).join(' / ')} a week
      </summary>
      <p>
        Budget {dollars(total)}: {dollars(curatorReviews)} for curator reviews, {dollars(djPool)} for a DJ promo pool,{' '}
        {dollars(heldBack)} held back for a boost once something starts working. None of it goes on playlist placement
        or guaranteed streams.
      </p>
      {plan.budget.boosts?.length ? (
        <p>Spent from the held-back money: {plan.budget.boosts.map((b) => `${dollars(b.amount)} on ${b.on}`).join('; ')}.</p>
      ) : null}
      <div className="release-start-row">
        {CADENCE_WINDOWS.map((w) => (
          <label key={w.id} className="field">
            <span>{w.name}</span>
            <select value={cadence[w.id]} onChange={(e) => setCadence({ ...cadence, [w.id]: Number(e.target.value) })}>
              {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n === 7 ? 'Daily' : `${n} a week`}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button disabled={!changed} onClick={() => onCadence(cadence)}>
          Rebuild posting days
        </button>
      </div>
      <p className="hint">Posting days from today on are rebuilt; past and finished ones stay as they are.</p>
    </details>
  )
}

/** Today (#63): what to do now, what slipped, the week ahead and the deadlines that matter. */
function Today({ view, today, onAct }: { view: TodayView; today: string; onAct: OnAct }) {
  const section = (title: string, steps: PlanStep[], empty: string | null) =>
    steps.length === 0 && empty === null ? null : (
      <section className="phase">
        <h3>{title}</h3>
        {steps.length === 0 ? (
          <p className="empty">{empty}</p>
        ) : (
          <ul className="steps">
            {steps.map((s) => (
              <StepRow key={s.stepId} step={s} onAct={onAct} />
            ))}
          </ul>
        )}
      </section>
    )
  return (
    <div className="timeline">
      {section(`Today · ${formatDay(today)}`, view.today, 'Nothing due today.')}
      {section('Overdue', view.overdue, null)}
      {section('Next 7 days', view.nextWeek, 'Nothing due in the next week.')}
      {section('Upcoming hard deadlines', view.hardDeadlines, 'No hard deadlines left.')}
    </div>
  )
}

function Timeline({ plan, onAct }: { plan: ReleasePlan; onAct: OnAct }) {
  return (
    <div className="timeline">
      {stepsByPhase(plan).map((group) => (
        <section key={group.phase} className="phase">
          <h3>
            {group.name}
            <span>
              {group.from === group.to
                ? formatDay(group.from)
                : `${formatDay(group.from, false)} – ${formatDay(group.to)}`}
            </span>
          </h3>
          {group.steps.length === 0 ? (
            <p className="empty">No steps in this phase.</p>
          ) : (
            <ul className="steps">
              {group.steps.map((s) => (
                <StepRow key={s.stepId} step={s} onAct={onAct} />
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}

/** Weeks as columns, lanes as rows (#64). Clicking a step opens the same detail as Timeline. */
function Board({ plan, today, onAct }: { plan: ReleasePlan; today: string; onAct: OnAct }) {
  const [selected, setSelected] = useState<string | null>(null)
  const board = boardOf(plan, today)
  const picked = plan.steps.find((s) => s.stepId === selected) ?? null

  return (
    <div className="board">
      <div className="board-scroll">
        <div className="board-grid" style={{ ['--weeks' as string]: board.weeks.length }}>
          <div className="board-head board-corner">Lane</div>
          {board.weeks.map((w) => (
            <div key={w.offset} className={w.isNow ? 'board-head now' : 'board-head'}>
              <strong>{w.label}</strong>
              {formatDay(w.from, false)}
            </div>
          ))}
          {board.lanes.map((lane) => (
            <Fragment key={lane.lane}>
              <div className="board-lane">{lane.name}</div>
              {lane.cells.map((cell, i) => (
                <div key={i} className={board.weeks[i]?.isNow ? 'board-cell now' : 'board-cell'}>
                  {cell.map((s) => (
                    <button
                      key={s.stepId}
                      className={[
                        'board-step',
                        s.hardDeadline && 'hard',
                        s.status !== 'open' && `is-${s.status}`,
                        s.stepId === selected && 'picked'
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-pressed={s.stepId === selected}
                      title={`${formatDay(s.dueDate)} · ${formatOffset(s.offset)}${s.hardDeadline ? ' · Hard deadline' : ''}`}
                      onClick={() => setSelected(s.stepId === selected ? null : s.stepId)}
                    >
                      {s.status === 'done' && <span aria-label="Done">✓ </span>}
                      {s.step.title}
                    </button>
                  ))}
                </div>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
      {picked ? (
        <div className={picked.hardDeadline ? 'step step-hard board-detail' : 'step board-detail'}>
          <div className="step-row">
            <StepSummary step={picked} />
          </div>
          <StepDetail step={picked} onAct={onAct} />
        </div>
      ) : (
        <p className="hint">Click a step to see what to do, why and how.</p>
      )}
    </div>
  )
}

function StepRow({ step: s, onAct }: { step: PlanStep; onAct: OnAct }) {
  const [open, setOpen] = useState(false)

  return (
    <li className={`step${s.hardDeadline ? ' step-hard' : ''} step-${s.status}`}>
      <button className="step-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StepSummary step={s} />
      </button>
      {open && <StepDetail step={s} onAct={onAct} />}
    </li>
  )
}

/** The step's date, title and tags, as one row. Shared by Timeline and Board. */
function StepSummary({ step: s }: { step: PlanStep }) {
  const tag = TAGS.find((t) => t.id === s.step.tag)?.name
  const lane = LANES.find((l) => l.id === s.step.lane)?.name
  return (
    <>
      <span className="step-date">
        {formatDay(s.dueDate, false)}
        <small>{formatOffset(s.offset)}</small>
      </span>
      <span className="step-title">{s.step.title}</span>
      <span className="step-tags">
        {STATUS_NAMES[s.status] && <span className={`badge badge-status-${s.status}`}>{STATUS_NAMES[s.status]}</span>}
        {s.movedFrom && <span className="badge">Moved from {formatDay(s.movedFrom, false)}</span>}
        {s.hardDeadline && <span className="badge badge-hard">Hard deadline</span>}
        {isPostingStep(s.stepId) && <span className="badge">Posting day</span>}
        <span className={`badge badge-${s.step.tag}`}>{tag}</span>
        <span className="badge">{lane}</span>
      </span>
    </>
  )
}

const STATUS_NAMES: Record<PlanStep['status'], string | null> = {
  open: null,
  done: 'Done',
  skipped: 'Skipped',
  missed: 'Missed'
}

/**
 * The step detail: When (for rule steps), What, Why and How, and the step actions (done, skip,
 * move, undo). Shared by Today, Timeline and Board.
 */
function StepDetail({ step: s, onAct }: { step: PlanStep; onAct: OnAct }) {
  const [moveTo, setMoveTo] = useState('')
  const releaseId = useContext(ReleaseIdContext)
  const [ai, setAi] = useState<StepDrafts | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)

  // Drafts and tailored coaching are written when the step is first opened, then read back.
  useEffect(() => {
    if (releaseId === null) return
    let live = true
    setWriting(true)
    window.elynt.drafts
      .openStep(releaseId, s.stepId)
      .then(
        (next) => live && setAi(next),
        (e: unknown) => live && setAiError(message(e))
      )
      .finally(() => live && setWriting(false))
    return () => {
      live = false
    }
  }, [releaseId, s.stepId, s.status])
  const plan = useContext(PlanContext)
  const planChanged = useContext(PlanChangedContext)
  const checkInKind = checkInKindOfStep(s.stepId)
  const budget = plan ? stepBudget(plan, s.stepId) : null
  const when = s.step.when
  const rule = 'rule' in when ? STEP_RULES.find((r) => r.id === when.rule) : null

  return (
    <dl className="step-detail">
      {rule && (
        <>
          <dt>When</dt>
          <dd>
            {rule.name}. Suggested for {formatDay(s.dueDate)}.
          </dd>
        </>
      )}
      <dt>What</dt>
      <dd>{s.step.what}</dd>
      <dt>Why</dt>
      <dd>{ai?.coaching?.why ?? s.step.why}</dd>
      <dt>How</dt>
      <dd>{ai?.coaching?.how ?? s.step.how}</dd>
      {ai?.coaching && (
        <dd className="step-coached">
          <details>
            <summary>Tailored to you by Claude · show the playbook text</summary>
            <p>{s.step.why}</p>
            <p>{s.step.how}</p>
          </details>
        </dd>
      )}
      {releaseId !== null && (
        <DraftList
          releaseId={releaseId}
          step={s}
          state={ai}
          writing={writing}
          error={aiError}
          onChange={(next) => {
            setAiError(null)
            setAi(next)
          }}
          onBusy={setWriting}
          onError={setAiError}
        />
      )}
      {releaseId !== null && showsPromoClips(s.stepId) && <PromoClips releaseId={releaseId} stepId={s.stepId} />}
      {budget !== null && (
        <>
          <dt>Budget</dt>
          <dd>
            {budget === 0 ? 'No money set aside: use the free options.' : `${dollars(budget)} from this release’s budget.`}
          </dd>
        </>
      )}
      {checkInKind && releaseId !== null && (
        <>
          <dt>Check-in</dt>
          <dd>
            <CheckInForm
              releaseId={releaseId}
              kind={checkInKind}
              onSaved={() => {
                if (s.status !== 'done') onAct(s, { kind: 'done' })
              }}
              onPlanChanged={(next) => planChanged?.(next)}
            />
          </dd>
        </>
      )}
      <dd className="step-actions">
        {s.status === 'done' || s.status === 'skipped' ? (
          <button onClick={() => onAct(s, { kind: 'reopen' })}>{s.status === 'done' ? 'Mark not done' : 'Unskip'}</button>
        ) : (
          <>
            <button className="add" onClick={() => onAct(s, { kind: 'done' })}>
              Mark done
            </button>
            <button onClick={() => onAct(s, { kind: 'skip' })}>Skip</button>
          </>
        )}
        <input type="date" aria-label="Move to" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} />
        <button
          disabled={!moveTo || moveTo === s.dueDate}
          onClick={() => {
            onAct(s, { kind: 'move', to: moveTo })
            setMoveTo('')
          }}
        >
          Move
        </button>
      </dd>
    </dl>
  )
}

/** A step's drafts with Copy, Edit, Regenerate and Tweak (R5). Shows a needs-internet note offline. */
function DraftList({
  releaseId,
  step: s,
  state,
  writing,
  error,
  onChange,
  onBusy,
  onError
}: {
  releaseId: number
  step: PlanStep
  state: StepDrafts | null
  writing: boolean
  error: string | null
  onChange: (next: StepDrafts) => void
  onBusy: (busy: boolean) => void
  onError: (message: string) => void
}) {
  const kinds = s.step.draftKinds.filter((k) => DRAFT_SPECS[k])
  const problem = state?.problem ?? null
  if (kinds.length === 0 && !problem && !error) return null

  const run = async (call: () => Promise<StepDrafts>) => {
    onBusy(true)
    try {
      onChange(await call())
    } catch (e) {
      onError(message(e))
    } finally {
      onBusy(false)
    }
  }
  const replaceDraft = (draft: Draft) => {
    if (state) onChange({ ...state, drafts: state.drafts.map((d) => (d.id === draft.id ? draft : d)) })
  }

  return (
    <>
      <dt>Drafts</dt>
      <dd className="drafts">
        {problem && (
          <p className={problem.code === 'other' ? 'error' : 'hint draft-offline'} role="status">
            {problem.message}
          </p>
        )}
        {error && <p className="error">{error}</p>}
        {writing && <p className="hint">Claude is writing…</p>}
        {kinds.map((kind) => {
          const spec = DRAFT_SPECS[kind]!
          const drafts = state?.drafts.filter((d) => d.kind === kind) ?? []
          return (
            <div key={kind} className="draft-kind">
              <h4>
                {spec.name}
                <button
                  disabled={writing}
                  onClick={() => void run(() => window.elynt.drafts.regenerate(releaseId, s.stepId, kind))}
                >
                  {drafts.length ? 'Regenerate' : 'Write it'}
                </button>
              </h4>
              {drafts.map((d) => (
                <DraftCard
                  key={d.id}
                  draft={d}
                  maxChars={spec.maxChars}
                  busy={writing}
                  onSaved={replaceDraft}
                  onError={onError}
                  onTweak={(note) => void run(() => window.elynt.drafts.tweak(releaseId, s.stepId, d.id, note))}
                />
              ))}
            </div>
          )
        })}
      </dd>
    </>
  )
}

function DraftCard({
  draft: d,
  maxChars,
  busy,
  onSaved,
  onError,
  onTweak
}: {
  draft: Draft
  maxChars: number
  busy: boolean
  onSaved: (draft: Draft) => void
  onError: (message: string) => void
  onTweak: (note: string) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(d.text)
      setCopied(true)
      onSaved(await window.elynt.drafts.markUsed(d.id))
    } catch (e) {
      onError(message(e))
    }
  }
  const save = async () => {
    if (editing === null) return
    try {
      onSaved(await window.elynt.drafts.edit(d.id, editing))
      setEditing(null)
    } catch (e) {
      onError(message(e))
    }
  }

  return (
    <div className="draft">
      {editing === null ? (
        <p className="draft-text">
          {draftBlanks(d.text).map((piece, i) =>
            piece.blank ? (
              <mark key={i} className="draft-blank" title="Fill this in yourself">
                {piece.text}
              </mark>
            ) : (
              piece.text
            )
          )}
        </p>
      ) : (
        <textarea value={editing} rows={5} onChange={(e) => setEditing(e.target.value)} />
      )}
      <p className="draft-meta">
        {(editing ?? d.text).length} / {maxChars} characters
        {d.used && <span className="badge">Used</span>}
        {d.edited && <span className="badge">Edited</span>}
      </p>
      {d.warnings.map((w) => (
        <p key={w.rule} className="error">
          {w.message}
        </p>
      ))}
      <div className="step-actions draft-actions">
        {editing === null ? (
          <>
            <button className="add" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button onClick={() => setEditing(d.text)}>Edit</button>
            <input
              placeholder="Tweak: shorter, more hype…"
              aria-label="Tweak note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <button
              disabled={busy || !note.trim()}
              onClick={() => {
                onTweak(note)
                setNote('')
              }}
            >
              Tweak
            </button>
          </>
        ) : (
          <>
            <button className="add" onClick={() => void save()}>
              Save
            </button>
            <button onClick={() => setEditing(null)}>Cancel</button>
          </>
        )}
      </div>
    </div>
  )
}
