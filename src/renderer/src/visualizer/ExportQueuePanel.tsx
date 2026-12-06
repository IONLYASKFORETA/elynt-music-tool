import { useEffect, useState } from 'react'
import type { Section } from '../../../shared/analysis'
import {
  describeLength,
  EXPORT_PRESET_IDS,
  type ExportLength,
  type ExportMoment,
  type ExportPresetId,
  type ExportPresets,
  type ExportVariant
} from '../../../shared/export-presets'
import type { QueuedExport } from '../../../shared/export-queue'
import type { Track } from '../../../shared/track'

type MomentChoice = 'default' | 'start' | 'drop' | `section:${number}` | 'time'

/**
 * Export presets and the export queue (V17): pick a preset, a length, clean or titled and where
 * the cut starts, and add it to the queue. Renders run in the background in the track's saved
 * vision; finished videos stay listed here, attached to the track.
 */
export function ExportQueuePanel({ track, sections }: { track: Track; sections: Section[] }) {
  const [presets, setPresets] = useState<ExportPresets | null>(null)
  const [preset, setPreset] = useState<ExportPresetId>('vertical')
  const [length, setLength] = useState<ExportLength>(15)
  const [variant, setVariant] = useState<ExportVariant>('clean')
  const [moment, setMoment] = useState<MomentChoice>('default')
  const [time, setTime] = useState('0')
  const [items, setItems] = useState<QueuedExport[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.elynt.exportQueue.presets().then(setPresets, (e: unknown) => setError(String(e)))
  }, [])
  useEffect(() => {
    let cancelled = false
    const load = () =>
      window.elynt.exportQueue
        .list({ trackId: track.id })
        .then((list) => !cancelled && setItems(list))
        .catch((e: unknown) => console.error('Could not read the export queue:', e))
    void load()
    const off = window.elynt.exportQueue.onChange((item) => {
      if (item.trackId !== track.id) return
      setItems((list) => (list.some((i) => i.id === item.id) ? list.map((i) => (i.id === item.id ? item : i)) : [...list, item]))
    })
    return () => {
      cancelled = true
      off()
    }
  }, [track.id])

  const current = presets?.presets[preset]
  // Keep the length and variant to ones the chosen preset offers.
  useEffect(() => {
    if (!current) return
    if (!current.lengths.includes(length)) setLength(current.lengths[0]!)
    if (!current.variants.includes(variant)) setVariant(current.variants[0]!)
  }, [preset, presets])

  const add = async () => {
    setError(null)
    try {
      await window.elynt.exportQueue.add({
        trackId: track.id,
        requestedBy: 'visualizer',
        renders: [{ preset, length, variant, ...(toMoment(moment, time) ? { moment: toMoment(moment, time)! } : {}) }]
      })
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  if (!presets || !current) return null
  return (
    <section className="export-queue" aria-label="Export queue">
      <h3>Export presets</h3>
      <div className="export-queue-form">
        <select aria-label="Export preset" value={preset} onChange={(e) => setPreset(e.target.value as ExportPresetId)}>
          {EXPORT_PRESET_IDS.map((id) => (
            <option key={id} value={id}>
              {presets.presets[id].label} · {presets.presets[id].width}×{presets.presets[id].height}
            </option>
          ))}
        </select>
        <select aria-label="Length" value={String(length)} onChange={(e) => setLength(parseLength(e.target.value))}>
          {current.lengths.map((l) => (
            <option key={String(l)} value={String(l)}>
              {describeLength(l)}
            </option>
          ))}
        </select>
        <select aria-label="Variant" value={variant} onChange={(e) => setVariant(e.target.value as ExportVariant)}>
          {current.variants.map((v) => (
            <option key={v} value={v}>
              {v === 'clean' ? 'Clean' : 'Titled'}
            </option>
          ))}
        </select>
        <select aria-label="Starts at" value={moment} onChange={(e) => setMoment(e.target.value as MomentChoice)}>
          <option value="default">{current.defaultMoment === 'drop' ? 'From the drop' : 'From the start'}</option>
          <option value="start">From the start</option>
          <option value="drop">The drop, 2 s lead-in</option>
          {sections.map((s, i) => (
            <option key={i} value={`section:${i}`}>
              {s.label} at {clock(s.start)}
            </option>
          ))}
          <option value="time">At a time…</option>
        </select>
        {moment === 'time' && <input aria-label="Start time in seconds" type="number" min={0} step={0.1} value={time} onChange={(e) => setTime(e.target.value)} />}
        <button className="add" onClick={() => void add()}>
          Add to queue
        </button>
      </div>
      {error && <p className="export-status error">{error}</p>}
      <ul className="export-queue-list">
        {[...items].reverse().map((item) => (
          <QueueRow key={item.id} item={item} label={presets.presets[item.preset]?.label ?? item.preset} />
        ))}
      </ul>
    </section>
  )
}

function QueueRow({ item, label }: { item: QueuedExport; label: string }) {
  const what = `${label} ${describeLength(item.spec.length)} ${item.spec.variant}, from ${clock(item.plan.startSeconds)}`
  return (
    <li className={`export-queue-item ${item.status}`}>
      <span>{what}</span>
      {item.requestedBy !== 'visualizer' && <span className="export-queue-by"> · asked for by the Release Assistant</span>}
      {item.status === 'running' && <progress max={item.plan.frames} value={item.framesDone} />}
      <span className="export-queue-status"> {STATUS[item.status]}</span>
      {item.status === 'failed' && item.error && <span className="error"> {item.error}</span>}
      {(item.status === 'queued' || item.status === 'running') && (
        <button className="link" onClick={() => void window.elynt.exportQueue.cancel(item.id)}>
          Cancel
        </button>
      )}
      {(item.status === 'failed' || item.status === 'cancelled') && (
        <button className="link" onClick={() => void window.elynt.exportQueue.retry(item.id)}>
          Try again
        </button>
      )}
      {item.status === 'done' && (
        <button className="link" onClick={() => void window.elynt.exportQueue.reveal(item.id)}>
          Show in folder
        </button>
      )}
    </li>
  )
}

const STATUS: Record<QueuedExport['status'], string> = {
  queued: 'Waiting',
  running: 'Rendering',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

function parseLength(value: string): ExportLength {
  return value === 'full' || value === 'loop' ? value : Number(value)
}

function toMoment(choice: MomentChoice, time: string): ExportMoment | null {
  if (choice === 'default') return null
  if (choice === 'start') return { kind: 'start' }
  if (choice === 'drop') return { kind: 'drop', leadInSeconds: 2 }
  if (choice === 'time') return { kind: 'time', seconds: Math.max(0, Number(time) || 0) }
  return { kind: 'section', index: Number(choice.slice('section:'.length)) }
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
