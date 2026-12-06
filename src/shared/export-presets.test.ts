import { describe, expect, it } from 'vitest'
import type { Section, TrackAnalysis } from './analysis'
import { DEFAULT_EXPORT_PRESETS, parseExportPresets, planRender, type ExportPresets } from './export-presets'

const presets = DEFAULT_EXPORT_PRESETS

/** A 128 bpm track, 4 minutes long: intro, build, drop at 60 s, breakdown, drop at 150 s, outro. */
function analysis(overrides: Partial<TrackAnalysis> = {}): TrackAnalysis {
  const bpm = 128
  const beat = 60 / bpm
  const durationSeconds = 240
  const beats = Array.from({ length: Math.floor(durationSeconds / beat) }, (_, i) => i * beat)
  const section = (label: Section['label'], start: number, end: number): Section => ({
    label,
    start,
    end,
    startBar: Math.round(start / (beat * 4)),
    confidence: 0.8,
    source: 'heuristic'
  })
  return {
    analyzerVersion: 1,
    durationSeconds,
    bpm,
    beatsPerBar: 4,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    beatSource: 'dsp',
    constantTempo: true,
    sections: [
      section('intro', 0, 30),
      section('build', 30, 60),
      section('drop', 60, 120),
      section('breakdown', 120, 150),
      section('drop', 150, 210),
      section('outro', 210, 240)
    ],
    energy: { hz: 1, values: [] },
    mood: { label: 'dark', arousal: 0, valence: 0, key: null, keyConfidence: 0, source: 'heuristic' },
    notes: [],
    seconds: 0,
    ...overrides
  }
}

describe('export presets', () => {
  it('ship all four presets at their platform sizes and rates', () => {
    const p = presets.presets
    expect([p.youtube.width, p.youtube.height, p.youtube.fps]).toEqual([3840, 2160, 60])
    expect(p.youtube.videoMbps).toBeGreaterThanOrEqual(53)
    expect(p.youtube.videoMbps).toBeLessThanOrEqual(68)
    expect([p.vertical.width, p.vertical.height, p.vertical.fps]).toEqual([1080, 1920, 60])
    expect(p.vertical.videoMbps).toBeLessThanOrEqual(25)
    expect([p.square.width, p.square.height, p.square.fps]).toEqual([1080, 1080, 60])
    expect([p.canvas.width, p.canvas.height, p.canvas.audioKbps]).toEqual([1080, 1920, null])
    expect(p.vertical.lengths).toEqual(['full', 15, 30])
    expect(p.square.lengths).toEqual(['full', 15, 30])
    expect(p.canvas.loop).toMatchObject({ bars: [4, 2], minSeconds: 3, maxSeconds: 8 })
  })

  it('reject a preset whose bitrate is outside its own limits, naming it', () => {
    const json = structuredClone(presetsJson())
    json.presets.youtube.videoMbps = 80
    expect(() => parseExportPresets(json)).toThrow(/youtube.*68/)
  })

  it('reject an odd frame size, which H.264 in 4:2:0 cannot encode', () => {
    const json = structuredClone(presetsJson())
    json.presets.square.width = 1081
    expect(() => parseExportPresets(json)).toThrow(/square.*even/)
  })

  it('read an owner-edited preset with new limits', () => {
    const json = structuredClone(presetsJson())
    json.presets.vertical.maxSeconds = 90
    json.presets.vertical.lengths = ['full', 15, 30, 45]
    const edited = parseExportPresets(json)
    expect(edited.presets.vertical.maxSeconds).toBe(90)
    expect(edited.presets.vertical.lengths).toEqual(['full', 15, 30, 45])
  })
})

describe('planning a render', () => {
  it('renders YouTube at the full length of the track, with its sound', () => {
    const plan = planRender(presets, { preset: 'youtube', length: 'full', variant: 'clean' }, analysis())
    expect(plan).toMatchObject({ width: 3840, height: 2160, fps: 60, layout: 'wide', startSeconds: 0, seconds: 240, frames: 14_400, loop: null })
    expect(plan.videoBitrate).toBe(60_000_000)
    expect(plan.audioBitrate).toBe(384_000)
  })

  it('starts 15 s and 30 s cuts at the chosen moment', () => {
    const atBreakdown = planRender(presets, { preset: 'vertical', length: 15, variant: 'clean', moment: { kind: 'section', index: 3 } }, analysis())
    expect(atBreakdown).toMatchObject({ startSeconds: 120, seconds: 15, frames: 900 })
    const atTime = planRender(presets, { preset: 'square', length: 30, variant: 'titled', moment: { kind: 'time', seconds: 42.5 } }, analysis())
    expect(atTime).toMatchObject({ startSeconds: 42.5, seconds: 30, variant: 'titled', layout: 'square' })
  })

  it('starts at the drop by default for short cuts, with an optional lead-in', () => {
    expect(planRender(presets, { preset: 'vertical', length: 15, variant: 'clean' }, analysis()).startSeconds).toBe(60)
    const leadIn = planRender(presets, { preset: 'vertical', length: 15, variant: 'clean', moment: { kind: 'drop', leadInSeconds: 2 } }, analysis())
    expect(leadIn.startSeconds).toBe(58)
  })

  it('pulls a cut back so it ends with the track instead of running past it', () => {
    const plan = planRender(presets, { preset: 'vertical', length: 30, variant: 'clean', moment: { kind: 'time', seconds: 230 } }, analysis())
    expect(plan).toMatchObject({ startSeconds: 210, seconds: 30 })
  })

  it('never lets a vertical render run past 60 s, even at full length', () => {
    const plan = planRender(presets, { preset: 'vertical', length: 'full', variant: 'clean', moment: { kind: 'start' } }, analysis())
    expect(plan.seconds).toBe(60)
    expect(plan.frames).toBe(3600)
  })

  it('refuses a length the preset does not offer', () => {
    expect(() => planRender(presets, { preset: 'youtube', length: 15, variant: 'clean' }, analysis())).toThrow(/YouTube.*15 s/)
    expect(() => planRender(presets, { preset: 'canvas', length: 'loop', variant: 'titled' }, analysis())).toThrow(/titled/)
  })

  it('loops the Canvas over 4 bars from the drop, silent, between 3 and 8 s', () => {
    const plan = planRender(presets, { preset: 'canvas', length: 'loop', variant: 'clean' }, analysis())
    // 4 bars at 128 bpm is 7.5 s.
    expect(plan).toMatchObject({ startSeconds: 60, seconds: 7.5, frames: 225, audioBitrate: null })
    expect(plan.loop).toEqual({ bars: 4, crossfadeFrames: 15 })
  })

  it('falls back to 2 bars when 4 would run past 8 s', () => {
    // 4 bars at 100 bpm is 9.6 s; 2 bars is 4.8 s.
    const slow = analysis({ bpm: 100 })
    const plan = planRender(presets, { preset: 'canvas', length: 'loop', variant: 'clean' }, slow)
    expect(plan.loop?.bars).toBe(2)
    expect(plan.seconds).toBeCloseTo(4.8, 6)
    expect(plan.seconds).toBeGreaterThanOrEqual(3)
    expect(plan.seconds).toBeLessThanOrEqual(8)
  })

  it('says so when no loop of 2 or 4 bars fits 3 to 8 s at the tempo', () => {
    expect(() => planRender(presets, { preset: 'canvas', length: 'loop', variant: 'clean' }, analysis({ bpm: 50 }))).toThrow(/50 bpm/)
  })

  it('starts a loop on the bar line at or after the chosen moment', () => {
    const plan = planRender(presets, { preset: 'canvas', length: 'loop', variant: 'clean', moment: { kind: 'time', seconds: 61 } }, analysis())
    expect(plan.startSeconds).toBeCloseTo(61.875, 6)
  })

  it('renders the whole track when it is shorter than the cut', () => {
    const short = analysis({ durationSeconds: 12, sections: [] })
    expect(planRender(presets, { preset: 'square', length: 15, variant: 'clean' }, short)).toMatchObject({ startSeconds: 0, seconds: 12 })
  })

  it('uses presets edited by the owner', () => {
    const json = structuredClone(presetsJson())
    json.presets.vertical.maxSeconds = 90
    const edited: ExportPresets = parseExportPresets(json)
    expect(planRender(edited, { preset: 'vertical', length: 'full', variant: 'clean', moment: { kind: 'start' } }, analysis()).seconds).toBe(90)
  })
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function presetsJson(): any {
  return JSON.parse(JSON.stringify(DEFAULT_EXPORT_PRESETS))
}
