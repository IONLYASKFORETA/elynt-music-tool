import type { Section, SectionLabel } from './analysis'
import type { MixProject } from './mix-project'
import { defaultMixSetup, mixTargets, ROUGH_SIDE_MINUS_MID_DB, type BandId, type MixSetup, type Range } from './mix-setup'
import type { SpaceMap } from './space-map'

/**
 * Analyze (M4): the measurement engine and the first check, headroom.
 * The helper's `mix.analyze` (helper/src/elynt_helper/mix) measures and checks; keep the two in step.
 */

/** What the measurement engine reads from one audio file. LUFS values bottom out at −120. */
export interface Measurements {
  durationSeconds: number
  sampleRate: number
  channels: number
  integratedLufs: number
  maxShortTermLufs: number
  maxMomentaryLufs: number
  loudnessRangeLu: number
  truePeakDbtp: number
  samplePeakDbfs: number
  /** Peak-to-loudness ratio: true peak minus integrated loudness. */
  plrDb: number
  /** Sample peak minus RMS. */
  crestFactorDb: number
  /** Runs of 3 or more samples in a row at full scale. */
  clipping: { runs: number; longestRun: number; clippedSamples: number }
  /** Each band's share of the energy (Welch spectrum), in dB relative to the whole. */
  bandsDb: Record<BandId, number>
}

export interface SectionLoudness {
  label: SectionLabel
  start: number
  end: number
  integratedLufs: number
}

export interface MixdownMeasurements extends Measurements {
  file: string
  /** Present when the track has a section grid. */
  sections?: SectionLoudness[]
  /** FFmpeg's ebur128 numbers, when a cross-check was asked for and FFmpeg was there. */
  crossCheck?: { tool: string; integratedLufs: number; truePeakDbtp: number } | null
}

/** "measured": the audio shows it. "guess": a best guess. "setting": read from the Live Set only. */
export type Confidence = 'measured' | 'guess' | 'setting'

/** The stone groups, in the order they are worked through (spec #44, story 27). */
export type StoneStep = 'Headroom' | 'Low space' | 'Mid space' | 'Top space' | 'Side space' | 'Tidy-up'

export interface MeasuredValue {
  label: string
  unit: string
  value: number
}

/** Something a check found that needs a move. */
export interface Finding {
  /** Stable per problem, e.g. "headroom.peaks-too-hot" or "do-nothing.compressor-idle:Pad › Compressor". */
  id: string
  /**
   * Which check: "headroom" (M4); "risky-settings" and "do-nothing" (M7, from the Live Set's settings: a reverb
   * or widener on the bass, a huge EQ boost; a compressor that never engages, a filter left wide open).
   */
  check: string
  step: StoneStep
  /** Space cells (e.g. "sub-side"); empty for whole-mix checks like headroom and for tidy-ups. */
  space: string[]
  liveTrack: string
  /** Live track › device, as far as the check can say. */
  where: string
  /** The device the finding is about, as Live names it (settings findings). */
  device?: string
  title: string
  detail: string
  /** What the audio measured. Absent on a finding from settings alone. */
  measured?: MeasuredValue
  target?: Range
  /** The device settings the finding cites (e.g. Threshold −6 dB, Gain 12 dB at 3000 Hz). */
  values?: MeasuredValue[]
  confidence: Confidence
}

/** Something checked that is fine, including settings that look bad on paper but measure fine. */
export interface CheckedFine {
  id: string
  check: string
  title: string
  detail: string
  measured?: MeasuredValue
  target?: Range
}

/** What the helper's mix.analyze answers. */
export interface MixAnalyzeResult {
  liveSet: { creator: string; minorVersion: string }
  mixdown: MixdownMeasurements
  references: (Measurements & { path: string })[]
  /** The space map (M5). Missing from runs saved before it existed. */
  spaceMap?: SpaceMap
  findings: Finding[]
  fine: CheckedFine[]
  /** How long measuring the mixdown took (the spec's target: about 1 s for a 5-minute track). */
  seconds: number
}

export interface MixAnalyzeParams {
  liveSetPath: string
  bouncesFolder: string
  /** File name inside bouncesFolder. */
  mixdown: string
  references: string[]
  targets: { mixPeakDbtp: Range; sideMinusMidDb: Record<BandId, Range> }
  /** The Live tracks' bounces, for the space map (M5) and the settings checks' peaks (M7): file names inside bouncesFolder. */
  stems: { file: string; liveTrack: string | null }[]
  sections?: { label: SectionLabel; start: number; end: number }[]
  /** Also run FFmpeg's ebur128 over the mixdown and report its numbers. */
  crossCheck?: boolean
}

/** One Analyze, saved per track with the Live Set it read. Paths are the app's, not the helper's. */
export interface MixRun {
  id: number
  trackId: number
  liveSetPath: string
  /** ISO 8601. */
  ranAt: string
  result: MixAnalyzeResult
}

export type AnalyzeRequest = { ok: true; params: MixAnalyzeParams } | { ok: false; reason: string }

/**
 * What one Analyze sends the helper: the project's Live Set and newest mixdown, the setup's
 * references and targets, and the track's sections when it has them. Paths go through toHelperPath.
 */
export function analyzeRequest(
  project: MixProject,
  setup: MixSetup | null,
  sections: Section[] | null,
  toHelperPath: (path: string) => string
): AnalyzeRequest {
  if (!project.liveSet?.read) return { ok: false, reason: 'Read a Live Set first: save one at the top of the project folder.' }
  const mixdown = [...project.mixdowns].sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0]
  if (!mixdown) {
    return { ok: false, reason: 'No mixdown in Elynt Bounces yet. Bounce the Main track (or a file called "mixdown") into it.' }
  }
  const targets = mixTargets(setup ?? defaultMixSetup(project.trackId))
  // A group track's bounce holds its Live tracks again, so it would count them twice.
  const groups = new Set((project.liveSet.read.tracks ?? []).filter((t) => t.kind === 'group').map((t) => t.name))
  return {
    ok: true,
    params: {
      liveSetPath: toHelperPath(project.liveSet.path),
      bouncesFolder: toHelperPath(project.bouncesFolder),
      mixdown: mixdown.file,
      references: targets.tone.kind === 'references' ? targets.tone.tracks.map((r) => toHelperPath(r.path)) : [],
      targets: { mixPeakDbtp: targets.mixPeakDbtp, sideMinusMidDb: ROUGH_SIDE_MINUS_MID_DB },
      stems: project.stems.filter((s) => !groups.has(s.liveTrack ?? '')).map(({ file, liveTrack }) => ({ file, liveTrack })),
      ...(sections && sections.length > 0 ? { sections: sections.map(({ label, start, end }) => ({ label, start, end })) } : {})
    }
  }
}
