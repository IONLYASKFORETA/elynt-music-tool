import type { SectionLabel } from './analysis'

/**
 * The A/B player (M11, spec #44 story 37): switches between the track's mixdown bounce and a
 * reference track, loudness-matched by their measured integrated LUFS, with section jumps.
 */

/** The mixdown side: the newest mixdown bounce, with the shared track's section grid (V1). */
export interface AbMix {
  file: string
  /** From the latest Analyze, only when it measured this very bounce. Null: Analyze to loudness-match. */
  integratedLufs: number | null
  sections: SectionSpan[]
}

/** One reference track from the setup, by its place in the setup's list. */
export interface AbReference {
  index: number
  title: string
  /** From the latest Analyze. Null until an Analyze has measured it. */
  integratedLufs: number | null
  /** Where the owner marked the drop. Null: the player detects it. */
  drop: { start: number } | null
}

export interface AbSources {
  /** Null before a project folder with a mixdown bounce. */
  mix: AbMix | null
  references: AbReference[]
}

/** What the player reads: the mixdown, or a reference by its index. */
export type AbSide = 'mix' | number

/** Below this a measurement is silence (the helper's LUFS bottom out at −120). */
const SILENT_LUFS = -70

export interface LoudnessMatch {
  /** False when a loudness is missing or silent: both then play as they are. */
  matched: boolean
  mixGainDb: number
  referenceGainDb: number
}

/**
 * Gains that make both sides play at the same integrated loudness, so the louder one doesn't win.
 * Only the louder side is turned down, so matching can never push either into clipping.
 */
export function loudnessMatch(mixLufs: number | null, referenceLufs: number | null): LoudnessMatch {
  if (mixLufs === null || referenceLufs === null || mixLufs <= SILENT_LUFS || referenceLufs <= SILENT_LUFS) {
    return { matched: false, mixGainDb: 0, referenceGainDb: 0 }
  }
  const level = Math.min(mixLufs, referenceLufs)
  return { matched: true, mixGainDb: round(level - mixLufs), referenceGainDb: round(level - referenceLufs) }
}

/** A section as the player needs it: its label and where it is, in seconds. */
export interface SectionSpan {
  label: SectionLabel
  start: number
  end: number
}

/** Which section a time is in, and which of its label it is (the 2nd drop is occurrence 1). */
export function sectionAt(time: number, sections: SectionSpan[]): { section: SectionSpan; occurrence: number } | null {
  const index = sections.findIndex((s) => time >= s.start && time < s.end)
  if (index < 0) return null
  const section = sections[index]!
  const occurrence = sections.slice(0, index).filter((s) => s.label === section.label).length
  return { section, occurrence }
}

/**
 * Where the other side picks up when switching. Inside a section the other side also has (the drop),
 * it keeps the place within that section: the same occurrence when there is one (or `occurrence`, the
 * one the listener came from), else the first. Past the end of the other side's section, it starts that
 * section from the top. Anywhere else it keeps the same time.
 */
export function switchPosition(time: number, from: SectionSpan[], to: SectionSpan[], toDuration: number, occurrence?: number): number {
  const here = sectionAt(time, from)
  if (here) {
    const matching = to.filter((s) => s.label === here.section.label)
    const wanted = occurrence ?? here.occurrence
    const target = matching[wanted] ?? matching[here.occurrence] ?? matching[0]
    if (target) {
      const offset = time - here.section.start
      return offset < target.end - target.start ? target.start + offset : target.start
    }
  }
  return Math.min(Math.max(time, 0), toDuration)
}

const LABEL_NAMES: Record<SectionLabel, string> = {
  intro: 'Intro',
  build: 'Build',
  drop: 'Drop',
  breakdown: 'Breakdown',
  outro: 'Outro'
}

/** A section jump button: one of the track's sections, by label and which of that label it is. */
export interface SectionJump {
  name: string
  label: SectionLabel
  occurrence: number
}

/** A button per section of the track's grid, named "Drop 1", "Drop 2" when a label repeats. */
export function sectionJumps(sections: SectionSpan[]): SectionJump[] {
  return sections.map((section, index) => {
    const same = sections.filter((s) => s.label === section.label).length
    const occurrence = sections.slice(0, index).filter((s) => s.label === section.label).length
    const name = same > 1 ? `${LABEL_NAMES[section.label]} ${occurrence + 1}` : LABEL_NAMES[section.label]
    return { name, label: section.label, occurrence }
  })
}

/** Where a jump lands on one side: that occurrence of the label, else its first; null when the side has none. */
export function jumpTime(jump: SectionJump, sections: SectionSpan[]): number | null {
  const matching = sections.filter((s) => s.label === jump.label)
  return (matching[jump.occurrence] ?? matching[0])?.start ?? null
}

/**
 * A reference track's sections: just its drop, marked or detected. A marked drop has no end, so it
 * is taken to last as long as the track's own first drop (or 30 s without one), within the reference.
 */
export function referenceSections(drop: { start: number; end?: number } | null, mixSections: SectionSpan[], duration: number): SectionSpan[] {
  if (!drop) return []
  const ownDrop = mixSections.find((s) => s.label === 'drop')
  const length = ownDrop ? ownDrop.end - ownDrop.start : 30
  const end = Math.min(duration, drop.end ?? drop.start + length)
  return [{ label: 'drop', start: drop.start, end }]
}

/** Seconds per power frame in drop detection. */
const FRAME = 0.1
/** How long the loudest stretch is averaged over: about 4 bars at 128 BPM. */
const SUSTAIN = 8
/** How far below the loudest stretch still counts as the drop's level. */
const DROP_WINDOW_DB = 1.5
/** How far the level must fall below the drop's to end it. */
const DROP_END_DB = 6

/**
 * A reference track's drop, read from loudness alone: the first time the track reaches its loudest
 * sustained level, refined to the biggest jump in level there, ending where the level falls well
 * below it. Reference tracks have no section grid, so this is a best guess the owner can re-mark.
 * Takes mono samples. Null for silence or audio shorter than the averaging window.
 */
export function detectDrop(mono: Float32Array, sampleRate: number): { start: number; end: number } | null {
  const hop = Math.max(1, Math.round(FRAME * sampleRate))
  const frames = Math.floor(mono.length / hop)
  const span = Math.round(SUSTAIN / FRAME)
  if (frames <= span) return null

  const power = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    let sum = 0
    for (let i = f * hop, end = i + hop; i < end; i++) sum += mono[i]! * mono[i]!
    power[f] = sum / hop
  }
  // prefix sums make every window mean O(1)
  const prefix = new Float64Array(frames + 1)
  for (let f = 0; f < frames; f++) prefix[f + 1] = prefix[f]! + power[f]!
  const mean = (from: number, to: number) => {
    const a = Math.max(0, from)
    const b = Math.min(frames, to)
    return b > a ? (prefix[b]! - prefix[a]!) / (b - a) : 0
  }

  let loudest = 0
  for (let f = 0; f + span <= frames; f++) loudest = Math.max(loudest, mean(f, f + span))
  if (loudest < 1e-9) return null

  const threshold = loudest * 10 ** (-DROP_WINDOW_DB / 10)
  let first = 0
  while (first + span <= frames && mean(first, first + span) < threshold) first++

  // The biggest jump (next second over the last) between a window before and the first loud frame.
  const second = Math.round(1 / FRAME)
  let start = first
  let jump = 0
  for (let f = Math.max(1, first - span); f <= Math.min(frames - 1, first + span); f++) {
    const rise = mean(f, f + second) / Math.max(mean(f - second, f), 1e-12)
    if (rise > jump) {
      jump = rise
      start = f
    }
  }

  const level = mean(start, start + span)
  const floor = level * 10 ** (-DROP_END_DB / 10)
  const twoSeconds = 2 * second
  let end = frames
  for (let f = start + 4 * second; f < frames; f++) {
    if (mean(f, f + twoSeconds) < floor) {
      end = f
      break
    }
  }
  return { start: round(start * FRAME), end: round(Math.min(end * FRAME, mono.length / sampleRate)) }
}

/** Two decimals, and never −0. */
function round(value: number): number {
  return Math.round(value * 100) / 100 + 0
}
