import type { TrackAnalysis } from './analysis'
import { frameCount } from './export'
import { isFormatId, type FormatId } from './formats'
import defaults from './export-presets.json'

/**
 * Export presets (V17): the platforms a video is rendered for, kept as data (export-presets.json,
 * or the owner's copy beside the database) so platform limits can be updated without a rebuild.
 * Every export is H.264 MP4. "Export preset" is not a Preset: a Preset is a saved visualizer look
 * (GLOSSARY.md).
 */
export type ExportPresetId = 'youtube' | 'vertical' | 'square' | 'canvas'

export const EXPORT_PRESET_IDS: readonly ExportPresetId[] = ['youtube', 'vertical', 'square', 'canvas']

export function isExportPresetId(value: unknown): value is ExportPresetId {
  return typeof value === 'string' && (EXPORT_PRESET_IDS as readonly string[]).includes(value)
}

/** How long a render runs: the whole track, a cut of so many seconds, or a seamless loop of whole bars. */
export type ExportLength = 'full' | 'loop' | number

/** Clean has no burned-in text; titled shows the track's title and the artist's name. */
export type ExportVariant = 'clean' | 'titled'

export interface LoopRule {
  /** Bar counts to try, first that fits wins. */
  bars: number[]
  minSeconds: number
  maxSeconds: number
  /** The loop's tail fades into the frames just before its start, so the jump back is invisible. */
  crossfadeSeconds: number
}

export interface ExportPreset {
  label: string
  width: number
  height: number
  fps: number
  videoMbps: number
  minVideoMbps?: number
  maxVideoMbps?: number
  /** Null renders a silent video. */
  audioKbps: number | null
  /** The format (16:9, 9:16, 1:1) the vision re-flows to, with its safe zone. */
  layout: FormatId
  lengths: ExportLength[]
  variants: ExportVariant[]
  /** A platform's hard cap: no render of this preset runs longer, whatever its length. */
  maxSeconds?: number
  loop?: LoopRule
  /** Where a render starts when the request names no moment. */
  defaultMoment: 'start' | 'drop'
}

export interface ExportPresets {
  note: string
  presets: Record<ExportPresetId, ExportPreset>
}

/**
 * Where in the track a render starts: the start, the (first) drop, a section by its place in the
 * analysis, or a time in seconds. A lead-in starts that many seconds earlier, so the clip can
 * arrive at the moment instead of opening on it.
 */
export type ExportMoment =
  | { kind: 'start' }
  | { kind: 'drop'; leadInSeconds?: number }
  | { kind: 'section'; index: number; leadInSeconds?: number }
  | { kind: 'time'; seconds: number }

/** One video to render: a preset, how long, clean or titled, and where it starts. */
export interface RenderSpec {
  preset: ExportPresetId
  length: ExportLength
  variant: ExportVariant
  moment?: ExportMoment
  /**
   * Show one section's look (its scene, by its place in the analysis) for the whole render, while
   * the sound and its reactivity still come from the moment. Promo clips (R11) share one audio
   * snippet this way and still look different. Missing plays the vision as it is.
   */
  look?: number
}

/** Exactly what a render makes, worked out from its spec, the presets and the track analysis. */
export interface RenderPlan {
  preset: ExportPresetId
  variant: ExportVariant
  width: number
  height: number
  fps: number
  /** Bits per second. */
  videoBitrate: number
  /** Bits per second; null for a silent video. */
  audioBitrate: number | null
  layout: FormatId
  /** Where in the track the video starts, in seconds. Its sound starts here too. */
  startSeconds: number
  /** How long the video runs. */
  seconds: number
  frames: number
  /** For a seamless loop: how many bars, and over how many final frames it fades back into its start. */
  loop: { bars: number; crossfadeFrames: number } | null
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads export presets from parsed JSON. Throws naming the first thing wrong. */
export function parseExportPresets(value: unknown): ExportPresets {
  if (!isObject(value) || !isObject(value.presets)) throw new Error('Export presets: "presets" must be an object.')
  const out = {} as Record<ExportPresetId, ExportPreset>
  for (const id of EXPORT_PRESET_IDS) {
    const raw = value.presets[id]
    if (!isObject(raw)) throw new Error(`Export presets: ${id} is missing.`)
    out[id] = parsePreset(id, raw)
  }
  for (const id of Object.keys(value.presets)) {
    if (!isExportPresetId(id)) throw new Error(`Export presets: unknown preset "${id}".`)
  }
  return { note: typeof value.note === 'string' ? value.note : '', presets: out }
}

function parsePreset(id: string, raw: Record<string, unknown>): ExportPreset {
  const fail = (what: string): never => {
    throw new Error(`Export presets: ${id} ${what}.`)
  }
  const positive = (key: string): number => {
    const v = raw[key]
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) fail(`"${key}" must be a positive number`)
    return v as number
  }
  const optional = (key: string): number | undefined => (raw[key] === undefined ? undefined : positive(key))

  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label : fail('needs a label')
  const width = positive('width')
  const height = positive('height')
  if (!Number.isInteger(width) || !Number.isInteger(height) || width % 2 || height % 2) fail('width and height must be even whole pixels')
  const fps = positive('fps')
  if (!Number.isInteger(fps) || fps > 120) fail('"fps" must be a whole number up to 120')
  const videoMbps = positive('videoMbps')
  const minVideoMbps = optional('minVideoMbps')
  const maxVideoMbps = optional('maxVideoMbps')
  if (minVideoMbps !== undefined && videoMbps < minVideoMbps) fail(`videoMbps ${videoMbps} is under its minimum of ${minVideoMbps}`)
  if (maxVideoMbps !== undefined && videoMbps > maxVideoMbps) fail(`videoMbps ${videoMbps} is over its maximum of ${maxVideoMbps}`)
  const audioKbps = raw.audioKbps === null ? null : positive('audioKbps')
  if (!isFormatId(raw.layout)) fail('"layout" must be wide, vertical or square')
  const layout = raw.layout as FormatId

  if (!Array.isArray(raw.lengths) || raw.lengths.length === 0) fail('needs at least one length')
  const lengths = (raw.lengths as unknown[]).map((l) =>
    l === 'full' || l === 'loop' || (typeof l === 'number' && Number.isFinite(l) && l > 0) ? (l as ExportLength) : fail(`has an unknown length ${JSON.stringify(l)}`)
  )
  if (!Array.isArray(raw.variants) || raw.variants.length === 0) fail('needs at least one variant')
  const variants = (raw.variants as unknown[]).map((v) => (v === 'clean' || v === 'titled' ? v : fail(`has an unknown variant ${JSON.stringify(v)}`)))
  const maxSeconds = optional('maxSeconds')

  let loop: LoopRule | undefined
  if (raw.loop !== undefined) {
    const l = raw.loop
    if (!isObject(l) || !Array.isArray(l.bars) || l.bars.length === 0 || !l.bars.every((b) => Number.isInteger(b) && (b as number) > 0)) {
      fail('"loop.bars" must list whole bar counts')
    }
    const r = l as Record<string, unknown>
    const num = (k: string) => (typeof r[k] === 'number' && (r[k] as number) >= 0 ? (r[k] as number) : fail(`"loop.${k}" must be a number`))
    loop = { bars: [...(r.bars as number[])], minSeconds: num('minSeconds'), maxSeconds: num('maxSeconds'), crossfadeSeconds: num('crossfadeSeconds') }
    if (loop.minSeconds > loop.maxSeconds) fail('loop.minSeconds is over loop.maxSeconds')
  }
  if (lengths.includes('loop') && !loop) fail('offers a loop but has no "loop" rule')
  const defaultMoment = raw.defaultMoment === 'drop' ? 'drop' : 'start'

  return {
    label,
    width,
    height,
    fps,
    videoMbps,
    ...(minVideoMbps === undefined ? {} : { minVideoMbps }),
    ...(maxVideoMbps === undefined ? {} : { maxVideoMbps }),
    audioKbps,
    layout,
    lengths,
    variants,
    ...(maxSeconds === undefined ? {} : { maxSeconds }),
    ...(loop ? { loop } : {}),
    defaultMoment
  }
}

/** What ships with the app. */
export const DEFAULT_EXPORT_PRESETS: ExportPresets = parseExportPresets(defaults)

export function describeLength(length: ExportLength): string {
  return length === 'full' ? 'full length' : length === 'loop' ? 'loop' : `${length} s`
}

/**
 * Works out exactly what a render makes. Throws, in words the owner can act on, for a length or
 * variant the preset doesn't offer or a loop that can't fit the preset's limits at the track's tempo.
 */
export function planRender(presets: ExportPresets, spec: RenderSpec, analysis: TrackAnalysis): RenderPlan {
  const preset = presets.presets[spec.preset]
  if (!preset) throw new Error(`Unknown export preset: ${String(spec.preset)}.`)
  if (!preset.lengths.includes(spec.length)) {
    throw new Error(`${preset.label} has no ${describeLength(spec.length)} option (it offers ${preset.lengths.map(describeLength).join(', ')}).`)
  }
  if (!preset.variants.includes(spec.variant)) throw new Error(`${preset.label} has no ${spec.variant} variant.`)
  if (spec.look !== undefined && !(Number.isInteger(spec.look) && analysis.sections[spec.look])) {
    throw new Error(`The track has no section ${Number(spec.look) + 1} to take its look from.`)
  }

  const duration = analysis.durationSeconds
  const moment = spec.moment ?? (preset.defaultMoment === 'drop' ? { kind: 'drop' } : { kind: 'start' })
  const cap = preset.maxSeconds ?? Infinity
  const base = {
    preset: spec.preset,
    variant: spec.variant,
    width: preset.width,
    height: preset.height,
    fps: preset.fps,
    videoBitrate: Math.round(preset.videoMbps * 1_000_000),
    audioBitrate: preset.audioKbps === null ? null : Math.round(preset.audioKbps * 1000),
    layout: preset.layout
  }

  if (spec.length === 'loop') {
    const rule = preset.loop!
    const barSeconds = (60 / analysis.bpm) * analysis.beatsPerBar
    const bars = rule.bars.find((b) => {
      const s = b * barSeconds
      return s >= rule.minSeconds - 1e-9 && s <= Math.min(rule.maxSeconds, cap) + 1e-9
    })
    if (bars === undefined) {
      throw new Error(
        `At ${Math.round(analysis.bpm)} bpm no loop of ${rule.bars.join(' or ')} bars lasts ${rule.minSeconds} to ${rule.maxSeconds} s.`
      )
    }
    const frames = Math.round(bars * barSeconds * preset.fps)
    const seconds = frames / preset.fps
    const start = Math.min(barAtOrAfter(analysis, resolveMoment(moment, analysis)), Math.max(0, duration - seconds))
    return {
      ...base,
      startSeconds: start,
      seconds,
      frames,
      loop: { bars, crossfadeFrames: Math.min(Math.round(rule.crossfadeSeconds * preset.fps), Math.floor(frames / 2)) }
    }
  }

  let start = Math.min(Math.max(0, resolveMoment(moment, analysis)), duration)
  let seconds: number
  if (spec.length === 'full') {
    // The whole track, from the moment on, as far as the platform's cap allows.
    seconds = Math.min(duration - start, cap)
  } else {
    seconds = Math.min(spec.length, cap, duration)
    // A cut that would run past the end is pulled back so it ends with the track.
    if (start + seconds > duration) start = Math.max(0, duration - seconds)
  }
  if (!(seconds > 0)) throw new Error('There is nothing left of the track to render from that moment.')
  return { ...base, startSeconds: start, seconds, frames: frameCount(seconds, preset.fps), loop: null }
}

/** The time a moment names, in seconds from the start of the mixdown. */
export function resolveMoment(moment: ExportMoment, analysis: TrackAnalysis): number {
  switch (moment.kind) {
    case 'start':
      return 0
    case 'time':
      return moment.seconds
    case 'drop': {
      const drop = analysis.sections.find((s) => s.label === 'drop')
      return drop ? Math.max(0, drop.start - (moment.leadInSeconds ?? 0)) : 0
    }
    case 'section': {
      const section = analysis.sections[moment.index]
      if (!section) throw new Error(`The track has no section ${moment.index + 1}.`)
      return Math.max(0, section.start - (moment.leadInSeconds ?? 0))
    }
  }
}

/** The first bar line at or after t (a hair before counts), so a loop starts on the one. */
function barAtOrAfter(analysis: TrackAnalysis, t: number): number {
  const bar = analysis.downbeats.find((d) => d >= t - 0.01)
  if (bar !== undefined) return bar
  const barSeconds = (60 / analysis.bpm) * analysis.beatsPerBar
  const first = analysis.downbeats[0] ?? 0
  return first + Math.ceil((t - first - 0.01) / barSeconds) * barSeconds
}
