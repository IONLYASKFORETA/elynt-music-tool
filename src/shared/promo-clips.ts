import type { Section, TrackAnalysis } from './analysis'
import type { ExportMoment, RenderSpec } from './export-presets'
import type { QueuedExport } from './export-queue'
import { isPostingStep, type PlanStep } from './release-plan'

/**
 * Promo clips (R11): the Release Assistant asks the Visualizer's export queue for short vertical
 * clips and a Canvas loop, cut at a few moments of the track, all in the track's existing vision.
 */

/** A part of the track a clip shows: a section from the analysis, maybe arrived at a little early. */
export interface ClipMoment {
  /** What the owner calls it: "The drop", "The build", or their own words. */
  name: string
  /** The section, by its place in the track analysis. */
  sectionIndex: number
  /** The clip starts this many seconds before the section, so it arrives at the moment. */
  leadInSeconds: number
}

export const MIN_MOMENTS = 1
export const MAX_MOMENTS = 5
export const MAX_LEAD_IN_SECONDS = 8

/** How far before the drop a drop clip starts. */
export const DROP_LEAD_IN_SECONDS = 2

/**
 * Three to five moments from the track's sections: the (first) drop with about 2 s of lead-in,
 * the build into it, the hook (the loudest other drop, or the loudest section when there's no
 * drop), and the breakdown. A track missing some of those parts is filled up to three from its
 * other sections, in track order.
 */
export function suggestMoments(analysis: TrackAnalysis): ClipMoment[] {
  const sections = analysis.sections
  const picked: ClipMoment[] = []
  const used = new Set<number>()
  const add = (name: string, index: number, leadInSeconds = 0) => {
    if (index < 0 || used.has(index) || picked.length >= MAX_MOMENTS) return
    used.add(index)
    picked.push({ name, sectionIndex: index, leadInSeconds })
  }
  const loudest = (indexes: number[]) =>
    indexes.reduce((best, i) => (best === -1 || sectionEnergy(analysis, i) > sectionEnergy(analysis, best) ? i : best), -1)
  const indexesOf = (label: string) => sections.flatMap((s, i) => (s.label === label ? [i] : []))

  const drops = indexesOf('drop')
  const drop = drops[0] ?? -1
  if (drop >= 0) {
    add('The drop', drop, DROP_LEAD_IN_SECONDS)
    const buildIntoDrop = drop > 0 && sections[drop - 1]!.label === 'build' ? drop - 1 : (indexesOf('build')[0] ?? -1)
    add('The build', buildIntoDrop)
    add('The hook', loudest(drops.slice(1)))
  } else {
    add('The hook', loudest(sections.map((_, i) => i)))
    add('The build', indexesOf('build')[0] ?? -1)
  }
  add('The breakdown', indexesOf('breakdown')[0] ?? -1)
  for (let i = 0; i < sections.length && picked.length < 3; i++) add(`The ${sections[i]!.label}`, i)
  return picked
}

/** What the owner sends from the "Request promo clips" step. */
export interface ClipRequestInput {
  /** 1 to 5 moments, usually the suggested ones, adjusted. */
  moments: ClipMoment[]
  /** Which moment's sound every pre-release clip uses, by its place in `moments`. */
  snippet: number
  /** Also render a title-and-artist twin of every clip. Clean clips are always made. */
  titled: boolean
}

/** About six vertical clips. */
export const CLIP_COUNT = 6
/** The cut lengths, alternated across the moments so each moment gets both where it can. */
export const CLIP_LENGTHS = [15, 30] as const

/** Throws, in the owner's words, for a request the export queue couldn't cut. */
export function checkClipRequest(analysis: TrackAnalysis, input: ClipRequestInput): void {
  const { moments } = input
  if (!Array.isArray(moments) || moments.length < MIN_MOMENTS) throw new Error('Pick at least one moment for the clips.')
  if (moments.length > MAX_MOMENTS) throw new Error(`Pick at most ${MAX_MOMENTS} moments for the clips.`)
  for (const m of moments) {
    if (!Number.isInteger(m.sectionIndex) || !analysis.sections[m.sectionIndex]) {
      throw new Error(`The track has no section ${Number(m.sectionIndex) + 1}: pick another for "${m.name}".`)
    }
    if (!(m.leadInSeconds >= 0 && m.leadInSeconds <= MAX_LEAD_IN_SECONDS)) {
      throw new Error(`Keep "${m.name}"'s lead-in between 0 and ${MAX_LEAD_IN_SECONDS} s.`)
    }
  }
  if (!Number.isInteger(input.snippet) || !moments[input.snippet]) throw new Error('Pick which moment is the audio snippet every clip uses.')
}

/**
 * The renders a clip request asks the export queue for: about six 9:16 clips at 15 s and 30 s
 * and a silent Canvas loop from the drop. Every clip plays the same audio snippet (the snippet
 * moment), so the posts group together on TikTok and Shorts; each wears its own moment's
 * section, so the clips look different. Clean clips have no burned-in text; a titled twin of
 * each is added when asked.
 */
export function clipRenders(analysis: TrackAnalysis, input: ClipRequestInput): RenderSpec[] {
  checkClipRequest(analysis, input)
  const { moments } = input
  const snippet = moments[input.snippet]!
  const sound: ExportMoment = { kind: 'section', index: snippet.sectionIndex, leadInSeconds: snippet.leadInSeconds }
  const renders: RenderSpec[] = []
  const count = Math.max(CLIP_COUNT, moments.length)
  for (let i = 0; i < count; i++) {
    const j = i % moments.length
    const round = Math.floor(i / moments.length)
    const m = moments[j]!
    const clip: RenderSpec = {
      preset: 'vertical',
      length: CLIP_LENGTHS[(j + round) % CLIP_LENGTHS.length]!,
      variant: 'clean',
      moment: sound,
      ...(m.sectionIndex === snippet.sectionIndex ? {} : { look: m.sectionIndex })
    }
    renders.push(clip)
    if (input.titled) renders.push({ ...clip, variant: 'titled' })
  }
  const hasDrop = analysis.sections.some((s) => s.label === 'drop')
  renders.push({
    preset: 'canvas',
    length: 'loop',
    variant: 'clean',
    moment: hasDrop ? { kind: 'drop' } : { kind: 'section', index: snippet.sectionIndex }
  })
  return renders
}

/** Things to film yourself on a posting day with no clip, so the cadence never waits on a render. */
export const SELF_FILMED_IDEAS = [
  { id: 'studio', title: 'Studio', text: 'Film a few seconds of you making or playing the track, with the snippet under it.' },
  { id: 'drop-reaction', title: 'Drop reaction', text: 'Film yourself or a friend hearing the drop for the first time.' },
  { id: 'talking', title: 'Talking to camera', text: 'Say in a sentence or two what the track is about and when it comes out.' }
] as const

export type SelfFilmedIdea = (typeof SELF_FILMED_IDEAS)[number]

/** The playbook steps the Canvas loop is for. */
export const CANVAS_STEPS = ['make-canvas', 'upload-canvas'] as const

/** What a posting or Canvas step shows: a promo clip, the owner's own video, or ideas to film. */
export type StepVideo =
  | { kind: 'clip'; clip: QueuedExport; titled: QueuedExport | null }
  | { kind: 'own'; path: string }
  | { kind: 'ideas'; ideas: SelfFilmedIdea[] }

/**
 * Which video each posting day and Canvas step uses (R11). A step with the owner's own video
 * keeps it. The clean clips (done or still rendering; failed and cancelled ones are left out) are
 * spread in order over the other pre-release posting days, the teasers they were made for; clips
 * left over go on release day and after. Posting days with no clip get self-filmed ideas, in a
 * different order each day. The Canvas steps get the Canvas loop.
 */
export function stepVideos(steps: PlanStep[], renders: QueuedExport[], own: Record<string, string>): Record<string, StepVideo> {
  const live = renders.filter((r) => r.status !== 'failed' && r.status !== 'cancelled').sort((a, b) => a.id - b.id)
  const titled = live.filter((r) => r.preset === 'vertical' && r.spec.variant === 'titled')
  const clips = live
    .filter((r) => r.preset === 'vertical' && r.spec.variant === 'clean')
    .map((clip) => {
      const i = titled.findIndex((t) => t.spec.length === clip.spec.length && t.spec.look === clip.spec.look)
      return { kind: 'clip' as const, clip, titled: i === -1 ? null : titled.splice(i, 1)[0]! }
    })
  const canvas = live.find((r) => r.preset === 'canvas')

  const out: Record<string, StepVideo> = {}
  for (const s of steps) {
    const path = own[s.stepId]
    if (path) out[s.stepId] = { kind: 'own', path }
    else if (canvas && (CANVAS_STEPS as readonly string[]).includes(s.stepId)) out[s.stepId] = { kind: 'clip', clip: canvas, titled: null }
  }

  const free = steps.filter((s) => isPostingStep(s.stepId) && !out[s.stepId]).sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  const before = free.filter((s) => s.offset < 0)
  const after = free.filter((s) => s.offset >= 0)
  if (clips.length >= before.length) {
    ;[...before, ...after].forEach((s, i) => clips[i] && (out[s.stepId] = clips[i]!))
  } else {
    clips.forEach((clip, i) => (out[before[Math.floor((i * before.length) / clips.length)]!.stepId] = clip))
  }
  free.forEach((s, day) => {
    if (out[s.stepId]) return
    const n = SELF_FILMED_IDEAS.length
    out[s.stepId] = { kind: 'ideas', ideas: SELF_FILMED_IDEAS.map((_, i) => SELF_FILMED_IDEAS[(day + i) % n]!) }
  })
  return out
}

/** A clip request a release sent to the export queue. */
export interface ClipRequestRecord extends ClipRequestInput {
  id: number
  /** The export queue batch its renders share. */
  batch: string
  /** ISO 8601. */
  requestedAt: string
}

/** Everything the clip steps show for a release. */
export interface PromoClipsState {
  /** Why clips can't be requested yet (no analysis, no vision), in the owner's words; null when they can. */
  blocked: string | null
  /** The track's sections, to adjust moments against; empty before the analysis. */
  sections: Section[]
  /** What the request form starts from: the last request, else the suggested moments. */
  suggested: ClipRequestInput
  /** The newest request; its renders are the release's clips. */
  request: ClipRequestRecord | null
  renders: QueuedExport[]
  /** The video on each posting and Canvas step, by plan step id. */
  videos: Record<string, StepVideo>
}

/** The video files the owner can attach: what TikTok, Reels and Shorts take. */
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'webm'] as const

export function isVideoFile(path: string): boolean {
  const ext = /\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase()
  return ext !== undefined && (VIDEO_EXTENSIONS as readonly string[]).includes(ext)
}

/** The section's average loudness, 0 to 1; 0 when the analysis has no energy curve there. */
function sectionEnergy(analysis: TrackAnalysis, index: number): number {
  const section = analysis.sections[index]!
  const { hz, values } = analysis.energy
  const from = Math.floor(section.start * hz)
  const to = Math.min(values.length, Math.ceil(section.end * hz))
  if (to <= from) return 0
  let sum = 0
  for (let i = from; i < to; i++) sum += values[i]!
  return sum / (to - from)
}
