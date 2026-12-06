import { useCallback, useEffect, useState } from 'react'
import type { QueuedExport } from '../../shared/export-queue'
import { describeLength } from '../../shared/export-presets'
import {
  CANVAS_STEPS,
  DROP_LEAD_IN_SECONDS,
  MAX_LEAD_IN_SECONDS,
  MAX_MOMENTS,
  type ClipMoment,
  type ClipRequestInput,
  type PromoClipsState,
  type StepVideo
} from '../../shared/promo-clips'
import { isPostingStep } from '../../shared/release-plan'

/** The playbook step that sends the clip request. */
export const REQUEST_CLIPS_STEP = 'request-clips'

/** True for a step that shows promo clips: the request step, posting days and the Canvas steps. */
export function showsPromoClips(stepId: string): boolean {
  return stepId === REQUEST_CLIPS_STEP || isPostingStep(stepId) || (CANVAS_STEPS as readonly string[]).includes(stepId)
}

function message(e: unknown): string {
  return String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '')
}

/** "1:02". */
function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Promo clips on a step (R11): the request form on "Request promo clips", and on posting days
 * and the Canvas steps the video that day uses, the owner's own video, or self-filmed ideas.
 * Follows the export queue live, so clips show up as they finish.
 */
export function PromoClips({ releaseId, stepId }: { releaseId: number; stepId: string }) {
  const [state, setState] = useState<PromoClipsState | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => window.elynt.promoClips.state(releaseId).then(setState, (e: unknown) => setError(message(e))), [releaseId])
  useEffect(() => {
    void load()
    // A render finishing or failing changes what the steps show.
    return window.elynt.exportQueue.onChange((item) => {
      if (item.requestedBy === 'release-assistant') void load()
    })
  }, [load])

  const run = async (call: () => Promise<PromoClipsState | null>) => {
    setError(null)
    try {
      const next = await call()
      if (next) setState(next)
    } catch (e) {
      setError(message(e))
    }
  }

  if (!state) return error ? <p className="error">{error}</p> : null
  return (
    <>
      <dt>{stepId === REQUEST_CLIPS_STEP ? 'Clips' : 'Video'}</dt>
      <dd className="promo-clips">
        {error && <p className="error">{error}</p>}
        {stepId === REQUEST_CLIPS_STEP ? (
          <ClipRequestForm key={state.request?.id ?? 0} state={state} onSend={(input) => void run(() => window.elynt.promoClips.request(releaseId, input))} />
        ) : (
          <StepVideoView
            video={state.videos[stepId]}
            onAttach={() => void run(() => window.elynt.promoClips.attachOwn(releaseId, stepId))}
            onDetach={() => void run(() => window.elynt.promoClips.detachOwn(releaseId, stepId))}
            onRevealOwn={() => void window.elynt.promoClips.revealOwn(releaseId, stepId)}
          />
        )}
      </dd>
    </>
  )
}

function ClipRequestForm({ state, onSend }: { state: PromoClipsState; onSend: (input: ClipRequestInput) => void }) {
  const [input, setInput] = useState<ClipRequestInput>(state.suggested)
  const { sections } = state
  const setMoment = (i: number, change: Partial<ClipMoment>) =>
    setInput((v) => ({ ...v, moments: v.moments.map((m, j) => (j === i ? { ...m, ...change } : m)) }))
  const remove = (i: number) =>
    setInput((v) => ({ ...v, moments: v.moments.filter((_, j) => j !== i), snippet: v.snippet === i ? 0 : v.snippet > i ? v.snippet - 1 : v.snippet }))
  const add = () => setInput((v) => ({ ...v, moments: [...v.moments, { name: 'Another moment', sectionIndex: 0, leadInSeconds: 0 }] }))

  return (
    <>
      {state.blocked && (
        <p className="plan-warning" role="alert">
          {state.blocked}
        </p>
      )}
      {sections.length > 0 && (
        <>
          <p className="hint">
            Pick 3 to 5 moments. Every clip plays the same audio snippet so the posts group together on TikTok and Shorts; each clip shows its own
            moment's look. You get about six clean 9:16 clips (15 s and 30 s) and a silent Canvas loop from the drop.
          </p>
          <table className="clip-moments">
            <thead>
              <tr>
                <th>Moment</th>
                <th>Section</th>
                <th>Lead-in</th>
                <th>Snippet</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {input.moments.map((m, i) => (
                <tr key={i}>
                  <td>
                    <input aria-label="Moment name" value={m.name} onChange={(e) => setMoment(i, { name: e.target.value })} />
                  </td>
                  <td>
                    <select aria-label="Section" value={m.sectionIndex} onChange={(e) => setMoment(i, { sectionIndex: Number(e.target.value) })}>
                      {sections.map((s, j) => (
                        <option key={j} value={j}>
                          {j + 1}. {s.label} at {clock(s.start)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      aria-label="Lead-in seconds"
                      type="number"
                      min={0}
                      max={MAX_LEAD_IN_SECONDS}
                      step={0.5}
                      value={m.leadInSeconds}
                      onChange={(e) => setMoment(i, { leadInSeconds: Number(e.target.value) })}
                    />{' '}
                    s
                  </td>
                  <td>
                    <input
                      type="radio"
                      name="snippet"
                      aria-label={`Use ${m.name} as the audio snippet`}
                      checked={input.snippet === i}
                      onChange={() => setInput((v) => ({ ...v, snippet: i }))}
                    />
                  </td>
                  <td>
                    <button onClick={() => remove(i)} disabled={input.moments.length <= 1}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <button onClick={add} disabled={input.moments.length >= MAX_MOMENTS}>
              Add a moment
            </button>{' '}
            <label>
              <input type="checkbox" checked={input.titled} onChange={(e) => setInput((v) => ({ ...v, titled: e.target.checked }))} /> Also make a
              version of each clip with the title and artist
            </label>
          </p>
          <p className="hint">The drop's lead-in is {DROP_LEAD_IN_SECONDS} s by default, so the clip arrives at the drop.</p>
        </>
      )}
      <button className="add" disabled={state.blocked !== null || input.moments.length === 0} onClick={() => onSend(input)}>
        {state.request ? 'Send a new clip request' : 'Send the clip request'}
      </button>
      {state.renders.length > 0 && <RenderList renders={state.renders} />}
    </>
  )
}

function RenderList({ renders }: { renders: QueuedExport[] }) {
  return (
    <ul className="clip-renders">
      {renders.map((r) => (
        <li key={r.id}>
          <RenderLine render={r} />
        </li>
      ))}
    </ul>
  )
}

function renderName(r: QueuedExport): string {
  const what = r.preset === 'canvas' ? 'Canvas loop' : `9:16 ${describeLength(r.spec.length)}`
  return `${what}${r.spec.variant === 'titled' ? ', title and artist' : ''}, from ${clock(r.plan.startSeconds)}`
}

function RenderLine({ render: r }: { render: QueuedExport }) {
  const status =
    r.status === 'running'
      ? `rendering ${Math.floor((100 * r.framesDone) / Math.max(1, r.plan.frames))}%`
      : r.status === 'queued'
        ? 'waiting in the export queue'
        : r.status === 'failed'
          ? `failed: ${r.error ?? 'unknown error'}`
          : r.status
  return (
    <>
      {renderName(r)} · {r.status === 'done' ? 'ready' : status}{' '}
      {r.status === 'done' && <button onClick={() => void window.elynt.exportQueue.reveal(r.id)}>Show file</button>}
      {(r.status === 'failed' || r.status === 'cancelled') && <button onClick={() => void window.elynt.exportQueue.retry(r.id)}>Try again</button>}
    </>
  )
}

function StepVideoView({
  video,
  onAttach,
  onDetach,
  onRevealOwn
}: {
  video: StepVideo | undefined
  onAttach: () => void
  onDetach: () => void
  onRevealOwn: () => void
}) {
  return (
    <>
      {!video && <p>No clips yet: send the clip request on "Request promo clips", or use a video of your own.</p>}
      {video?.kind === 'clip' && (
        <>
          <p>
            <RenderLine render={video.clip} />
          </p>
          {video.titled && (
            <p>
              <RenderLine render={video.titled} />
            </p>
          )}
        </>
      )}
      {video?.kind === 'own' && (
        <p>
          Your own video: {video.path} <button onClick={onRevealOwn}>Show file</button> <button onClick={onDetach}>Remove</button>
        </p>
      )}
      {video?.kind === 'ideas' && (
        <>
          <p>No clip for this day. Film something yourself:</p>
          <ul>
            {video.ideas.map((idea) => (
              <li key={idea.id}>
                <strong>{idea.title}</strong>: {idea.text}
              </li>
            ))}
          </ul>
        </>
      )}
      {video?.kind !== 'own' && <button onClick={onAttach}>Use a video of my own</button>}
    </>
  )
}
