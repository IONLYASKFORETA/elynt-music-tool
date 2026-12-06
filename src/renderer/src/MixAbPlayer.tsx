import { useEffect, useMemo, useRef, useState } from 'react'
import {
  detectDrop,
  jumpTime,
  loudnessMatch,
  referenceSections,
  sectionAt,
  sectionJumps,
  switchPosition,
  type AbSources,
  type SectionSpan
} from '../../shared/ab-player'
import { AbEngine, type Side } from './ab-engine'

function errorText(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
}

function clock(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

function db(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}`.replace('-', '−')
}

async function decode(engine: AbEngine, bytes: Uint8Array): Promise<AudioBuffer> {
  return engine.context.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
}

function mono(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < out.length; i++) out[i]! += data[i]! / buffer.numberOfChannels
  }
  return out
}

/**
 * The A/B player (M11, spec #44 story 37): the newest mixdown against a reference track, loudness-matched
 * by the latest Analyze, switching without a gap. Section jumps use the track's section grid; the
 * reference's drop is the owner's mark, or detected from its loudness.
 */
export function MixAbPlayer({ trackId, runId }: { trackId: number; runId: number | null }) {
  const [sources, setSources] = useState<AbSources | null>(null)
  const [referenceIndex, setReferenceIndex] = useState(0)
  const [loading, setLoading] = useState<Side | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [detected, setDetected] = useState<{ start: number; end: number } | null>(null)
  const [durations, setDurations] = useState<Record<Side, number>>({ mix: 0, reference: 0 })
  const [side, setSide] = useState<Side>('mix')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const engineRef = useRef<AbEngine | null>(null)
  /** Which drop (or other repeated section) of the mix the listener came from, for switching back. */
  const occurrenceRef = useRef<number | undefined>(undefined)

  // One engine for the panel's life.
  useEffect(() => {
    const engine = new AbEngine()
    engineRef.current = engine
    let frame = 0
    const tick = () => {
      frame = requestAnimationFrame(tick)
      if (engine.ended) engine.pause()
      setPlaying(engine.isPlaying)
      setSide(engine.active)
      const t = engine.time()
      setTime((shown) => (Math.abs(shown - t) >= 0.05 ? t : shown))
    }
    tick()
    return () => {
      cancelAnimationFrame(frame)
      engine.close()
      engineRef.current = null
    }
  }, [])

  // Sources again after each Analyze, since that is where the loudness comes from.
  useEffect(() => {
    void window.elynt.mixPlayer.sources(trackId).then(setSources, (e: unknown) => setError(errorText(e)))
  }, [trackId, runId])

  const mixFile = sources?.mix?.file ?? null
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || !mixFile) return
    let cancelled = false
    setLoading('mix')
    window.elynt.mixPlayer
      .read(trackId, 'mix')
      .then((bytes) => decode(engine, bytes))
      .then((buffer) => {
        if (cancelled) return
        engine.setBuffer('mix', buffer)
        setDurations((d) => ({ ...d, mix: buffer.duration }))
      })
      .catch((e: unknown) => !cancelled && setError(errorText(e)))
      .finally(() => !cancelled && setLoading(null))
    return () => {
      cancelled = true
    }
  }, [trackId, mixFile])

  const reference = sources?.references[referenceIndex] ?? null
  const referenceTitle = reference?.title ?? null
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || referenceTitle === null) return
    let cancelled = false
    if (engine.active === 'reference') engine.pause()
    engine.setBuffer('reference', null)
    setDetected(null)
    setLoading('reference')
    window.elynt.mixPlayer
      .read(trackId, referenceIndex)
      .then((bytes) => decode(engine, bytes))
      .then((buffer) => {
        if (cancelled) return
        engine.setBuffer('reference', buffer)
        setDurations((d) => ({ ...d, reference: buffer.duration }))
        setDetected(detectDrop(mono(buffer), buffer.sampleRate))
      })
      .catch((e: unknown) => !cancelled && setError(errorText(e)))
      .finally(() => !cancelled && setLoading(null))
    return () => {
      cancelled = true
    }
  }, [trackId, referenceIndex, referenceTitle])

  const match = loudnessMatch(sources?.mix?.integratedLufs ?? null, reference?.integratedLufs ?? null)
  useEffect(() => {
    engineRef.current?.setGains({ mix: match.mixGainDb, reference: match.referenceGainDb })
  }, [match.mixGainDb, match.referenceGainDb])

  const mixSections = useMemo(() => sources?.mix?.sections ?? [], [sources])
  const refDrop = reference?.drop ?? detected
  const refSections: SectionSpan[] = useMemo(
    () => referenceSections(refDrop, mixSections, durations.reference),
    [refDrop, mixSections, durations.reference]
  )
  const sectionsOf = (s: Side) => (s === 'mix' ? mixSections : refSections)
  const jumps = sectionJumps(mixSections)

  if (!sources) return null
  if (!sources.mix) return null
  if (sources.references.length === 0) {
    return (
      <div className="ab-player">
        <h3>A/B with a reference</h3>
        <p className="hint">Add a reference track in the setup above to compare your bounce against it here.</p>
      </div>
    )
  }

  const engine = engineRef.current
  const ready = durations.mix > 0 && durations.reference > 0 && loading === null

  const switchTo = (to: Side) => {
    if (!engine || to === engine.active) return
    const from = engine.active
    const t = engine.time()
    if (from === 'mix') occurrenceRef.current = sectionAt(t, mixSections)?.occurrence
    const next = switchPosition(t, sectionsOf(from), sectionsOf(to), engine.duration(to), to === 'mix' ? occurrenceRef.current : undefined)
    engine.go(to, next)
    setSide(to)
  }

  const markDrop = async (start: number | null) => {
    try {
      await window.elynt.mixPlayer.markDrop(trackId, referenceIndex, start)
      setSources(await window.elynt.mixPlayer.sources(trackId))
    } catch (e) {
      setError(errorText(e))
    }
  }

  const duration = engine?.duration(side) ?? 0
  const current = sectionAt(time, sectionsOf(side))
  return (
    <div className="ab-player">
      <h3>A/B with a reference</h3>
      {error && <p className="error">{error}</p>}
      <div className="ab-row">
        <div className="ab-switch" role="group" aria-label="Which to hear">
          <button type="button" className={side === 'mix' ? '' : 'secondary'} aria-pressed={side === 'mix'} disabled={!ready} onClick={() => switchTo('mix')}>
            A · Your mixdown
          </button>
          <button
            type="button"
            className={side === 'reference' ? '' : 'secondary'}
            aria-pressed={side === 'reference'}
            disabled={!ready}
            onClick={() => switchTo('reference')}
          >
            B · {reference?.title}
          </button>
        </div>
        {sources.references.length > 1 && (
          <select aria-label="Reference track" value={referenceIndex} onChange={(e) => setReferenceIndex(Number(e.target.value))}>
            {sources.references.map((r) => (
              <option key={r.index} value={r.index}>
                {r.title}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="ab-row">
        <button type="button" disabled={!ready} onClick={() => (playing ? engine?.pause() : void engine?.play())}>
          {loading ? 'Loading…' : playing ? 'Pause' : 'Play'}
        </button>
        <input
          type="range"
          aria-label="Position"
          min={0}
          max={duration || 1}
          step={0.1}
          value={Math.min(time, duration)}
          disabled={!ready}
          onChange={(e) => engine?.go(side, Number(e.target.value))}
        />
        <span className="hint">
          {clock(time)} / {clock(duration)}
          {current && ` · ${current.section.label}`}
        </span>
      </div>
      {jumps.length > 0 && (
        <div className="ab-row ab-jumps" role="group" aria-label="Jump to a section">
          {jumps.map((jump) => {
            const at = jumpTime(jump, sectionsOf(side))
            return (
              <button
                key={jump.name}
                type="button"
                className="secondary"
                disabled={!ready || at === null}
                title={at === null ? 'The reference only has its drop' : undefined}
                onClick={() => at !== null && engine?.go(side, at)}
              >
                {jump.name}
              </button>
            )
          })}
        </div>
      )}
      {jumps.length === 0 && <p className="hint">Section jumps appear once the track analysis has found the track's sections.</p>}
      <p className="hint">
        {match.matched
          ? `Loudness-matched: ${match.mixGainDb < 0 ? `your mixdown down ${db(-match.mixGainDb)} dB` : match.referenceGainDb < 0 ? `the reference down ${db(-match.referenceGainDb)} dB` : 'already level'} (${db(sources.mix.integratedLufs!)} vs ${db(reference!.integratedLufs!)} LUFS).`
          : sources.mix.integratedLufs === null
            ? 'Not loudness-matched yet: Analyze this bounce so both play at the same loudness.'
            : 'Not loudness-matched yet: Analyze again to measure this reference.'}
      </p>
      <p className="hint">
        Reference drop:{' '}
        {reference?.drop ? `${clock(reference.drop.start)} (marked)` : detected ? `${clock(detected.start)} (detected)` : 'not found'}
        {side === 'reference' && ready && (
          <>
            {' · '}
            <button type="button" className="link" onClick={() => void markDrop(Math.round(time * 10) / 10)}>
              Mark the drop here
            </button>
          </>
        )}
        {reference?.drop && (
          <>
            {' · '}
            <button type="button" className="link" onClick={() => void markDrop(null)}>
              Use the detected drop
            </button>
          </>
        )}
      </p>
    </div>
  )
}
