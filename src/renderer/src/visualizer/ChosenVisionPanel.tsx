import { useEffect, useRef, useState } from 'react'
import { applyOverrides, BORROWABLE_PARTS, type BorrowablePart, type VisionChoice, type VisionOverrides } from '../../../shared/vision-choices'
import type { VisionSet } from '../../../shared/visions'
import { borrowInto, overrideChosen, remixChosen, type TrackShape } from './chosen-vision'
import type { Vision } from './vision'
import { ipcMessage } from './VisionFlow'

/** Overrides to the same field closer together than this (a slider swept) are recorded once. */
const RECORD_AFTER_MS = 800

const PART_NAMES: Record<BorrowablePart, string> = { palette: 'palette', motifs: 'motifs', drop: 'drop' }

/**
 * The picked vision (V11, Vision flow steps 7 and 8): remix it by a note through Claude or by
 * borrowing a part from another vision, then light overrides that show at once in the preview.
 * Every step goes through `onChange` into the vision's history, so it can be undone; every
 * choice goes to `onRecord` for the taste profile.
 */
export function ChosenVisionPanel({
  trackId,
  vision,
  set,
  track,
  onChange,
  onRecord
}: {
  trackId: number
  vision: Vision
  set: VisionSet | null
  track: TrackShape
  onChange(vision: Vision): void
  onRecord(choices: VisionChoice[]): void
}) {
  const chosen = vision.chosen!
  const shown = applyOverrides(chosen.plan, chosen.overrides)
  const [note, setNote] = useState('')
  const [remixing, setRemixing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Overrides show at once; the record of each field waits until it settles.
  const pending = useRef(new Map<string, VisionChoice>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flush = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (pending.current.size) onRecord([...pending.current.values()])
    pending.current.clear()
  }
  useEffect(() => () => flush(), [])

  const override = (patch: VisionOverrides) => {
    try {
      const { vision: next, choices } = overrideChosen(vision, patch, track)
      setError(null)
      onChange(next)
      for (const c of choices) if (c.kind === 'override') pending.current.set(c.field, c)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(flush, RECORD_AFTER_MS)
    } catch (e) {
      setError(ipcMessage(e))
    }
  }

  const borrow = (donor: number, part: BorrowablePart) => {
    if (!set) return
    flush()
    const { vision: next, choice } = borrowInto(vision, set, donor, part, track)
    onChange(next)
    onRecord([choice])
  }

  const remix = async () => {
    flush()
    setRemixing(true)
    setError(null)
    try {
      const { plan } = await window.elynt.visions.remix({ trackId, setId: chosen.from.setId, plan: chosen.plan, note })
      onChange(remixChosen(vision, plan, track))
      setNote('')
    } catch (e) {
      setError(ipcMessage(e))
    } finally {
      setRemixing(false)
    }
  }

  const donors = set ? set.visions.map((v, i) => ({ v, i })).filter(({ i }) => set.id !== chosen.from.setId || i !== chosen.from.index) : []
  const off = new Set(chosen.overrides.motifsOff ?? [])

  return (
    <section className="vision-chosen" aria-label="Your vision">
      <header className="vision-head">
        <h2>{chosen.plan.name || 'Your vision'}</h2>
        <p className="vision-concept">{chosen.plan.concept}</p>
      </header>

      <div className="vision-remix">
        <label className="vision-brief">
          <span>Remix with a note</span>
          <input
            placeholder="colder, more chrome"
            value={note}
            disabled={remixing}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && note.trim() && void remix()}
          />
        </label>
        <button className="add" disabled={remixing || !note.trim()} onClick={() => void remix()}>
          {remixing ? 'Claude is remixing…' : 'Remix'}
        </button>
      </div>

      {donors.length > 0 && (
        <div className="vision-borrow">
          <span>Borrow from another vision</span>
          {donors.map(({ v, i }) => (
            <span key={i} className="vision-donor">
              <strong>{v.name || `Vision ${i + 1}`}</strong>
              {BORROWABLE_PARTS.map((part) => (
                <button key={part} className="ghost" onClick={() => borrow(i, part)}>
                  its {PART_NAMES[part]}
                </button>
              ))}
            </span>
          ))}
        </div>
      )}

      <div className="vision-overrides">
        <div className="vision-palette" aria-label="Palette">
          {shown.palette.map((c, j) => (
            <input
              key={j}
              type="color"
              aria-label={`Color ${j + 1}`}
              value={c}
              onChange={(e) => override({ palette: shown.palette.map((x, k) => (k === j ? e.target.value : x)) })}
            />
          ))}
        </div>
        {chosen.plan.motifs.length > 0 && (
          <fieldset className="vision-motifs">
            <legend>Motifs</legend>
            {chosen.plan.motifs.map((m) => (
              <label key={m}>
                <input
                  type="checkbox"
                  checked={!off.has(m)}
                  onChange={(e) => override({ motifsOff: e.target.checked ? [...off].filter((x) => x !== m) : [...off, m] })}
                />
                {m}
              </label>
            ))}
          </fieldset>
        )}
        <label>
          <span>Drop intensity</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={shown.drop.intensity}
            onChange={(e) => override({ dropIntensity: Number(e.target.value) })}
          />
        </label>
        <label>
          <span>Words on screen</span>
          <input value={shown.type.words} placeholder="none" onChange={(e) => override({ words: e.target.value })} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  )
}
