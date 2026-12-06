import { describe, expect, it } from 'vitest'
import type { Section, SectionLabel, TrackAnalysis } from './analysis'
import { DEFAULT_EXPORT_PRESETS, planRender } from './export-presets'
import type { QueuedExport, QueuedExportStatus } from './export-queue'
import { currentPlaybook } from './playbooks'
import { emptyProfile } from './profile'
import { clipRenders, SELF_FILMED_IDEAS, stepVideos, suggestMoments, type ClipRequestInput, type StepVideo } from './promo-clips'
import { buildPlan, type Cadence } from './release-plan'

const BEAT = 60 / 128

function track(labels: [SectionLabel, number, number][], energy: number[] = []): TrackAnalysis {
  const beats = Array.from({ length: 600 }, (_, i) => i * BEAT)
  const sections: Section[] = labels.map(([label, start, end]) => ({ label, start, end, startBar: 0, confidence: 1, source: 'heuristic' }))
  return {
    analyzerVersion: 1,
    durationSeconds: labels.at(-1)![2],
    bpm: 128,
    beatsPerBar: 4,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    beatSource: 'dsp',
    constantTempo: true,
    sections,
    energy: { hz: 1, values: energy },
    mood: { label: 'dark', arousal: 0, valence: 0, key: null, keyConfidence: 0, source: 'heuristic' },
    notes: [],
    seconds: 0
  } as TrackAnalysis
}

/** Intro, build, drop, breakdown, build, drop, outro: a typical club track. */
const CLUB = track(
  [
    ['intro', 0, 30],
    ['build', 30, 60],
    ['drop', 60, 90],
    ['breakdown', 90, 120],
    ['build', 120, 135],
    ['drop', 135, 180],
    ['outro', 180, 210]
  ],
  // The second drop is the loudest part.
  Array.from({ length: 210 }, (_, s) => (s >= 135 && s < 180 ? 0.95 : s >= 60 && s < 90 ? 0.8 : 0.3))
)

describe('suggested moments', () => {
  it('suggests the drop with 2 s of lead-in, the build into it, the hook and the breakdown', () => {
    expect(suggestMoments(CLUB)).toEqual([
      { name: 'The drop', sectionIndex: 2, leadInSeconds: 2 },
      { name: 'The build', sectionIndex: 1, leadInSeconds: 0 },
      { name: 'The hook', sectionIndex: 5, leadInSeconds: 0 },
      { name: 'The breakdown', sectionIndex: 3, leadInSeconds: 0 }
    ])
  })

  it('fills up to three moments from the other sections when the track has few of those parts', () => {
    const plain = track([
      ['intro', 0, 30],
      ['drop', 30, 90],
      ['outro', 90, 120]
    ])
    expect(suggestMoments(plain)).toEqual([
      { name: 'The drop', sectionIndex: 1, leadInSeconds: 2 },
      { name: 'The intro', sectionIndex: 0, leadInSeconds: 0 },
      { name: 'The outro', sectionIndex: 2, leadInSeconds: 0 }
    ])
  })

  it('with no drop, the loudest section is the hook', () => {
    const ambient = track(
      [
        ['intro', 0, 40],
        ['breakdown', 40, 80],
        ['outro', 80, 120]
      ],
      Array.from({ length: 120 }, (_, s) => (s >= 80 ? 0.9 : 0.2))
    )
    expect(suggestMoments(ambient).map((m) => [m.name, m.sectionIndex])).toEqual([
      ['The hook', 2],
      ['The breakdown', 1],
      ['The intro', 0]
    ])
  })
})

describe('the clip request', () => {
  const moments = suggestMoments(CLUB)
  const request: ClipRequestInput = { moments, snippet: 0, titled: false }

  it('asks for about six clean 9:16 clips at 15 s and 30 s, every moment in both lengths where it can, and a Canvas loop', () => {
    const renders = clipRenders(CLUB, request)
    const clips = renders.filter((r) => r.preset === 'vertical')
    expect(clips).toHaveLength(6)
    expect(clips.every((c) => c.variant === 'clean')).toBe(true)
    expect(clips.map((c) => [c.look ?? 2, c.length])).toEqual([
      [2, 15],
      [1, 30],
      [5, 15],
      [3, 30],
      [2, 30],
      [1, 15]
    ])
    expect(renders.filter((r) => r.preset === 'canvas')).toEqual([{ preset: 'canvas', length: 'loop', variant: 'clean', moment: { kind: 'drop' } }])
  })

  it('gives every pre-release clip the same audio snippet: the chosen moment, whatever section it shows', () => {
    const clips = clipRenders(CLUB, { ...request, snippet: 0 }).filter((r) => r.preset === 'vertical')
    const starts = clips.map((c) => planRender(DEFAULT_EXPORT_PRESETS, c, CLUB).startSeconds)
    expect(new Set(starts)).toEqual(new Set([58]))
    // The picture varies across sections: each clip wears its moment's section.
    expect(new Set(clips.map((c) => c.look ?? 2))).toEqual(new Set([1, 2, 3, 5]))

    const fromHook = clipRenders(CLUB, { ...request, snippet: 2 }).filter((r) => r.preset === 'vertical')
    expect(new Set(fromHook.map((c) => planRender(DEFAULT_EXPORT_PRESETS, c, CLUB).startSeconds))).toEqual(new Set([135]))
  })

  it("plays the vision as it is for the snippet's own moment; the other clips wear their section's look", () => {
    const clips = clipRenders(CLUB, request).filter((r) => r.preset === 'vertical')
    expect(clips[0]).toEqual({ preset: 'vertical', length: 15, variant: 'clean', moment: { kind: 'section', index: 2, leadInSeconds: 2 } })
    expect(clips[1]!.look).toBe(1)
  })

  it('adds a title-and-artist twin of every clip when asked', () => {
    const renders = clipRenders(CLUB, { ...request, titled: true })
    const clips = renders.filter((r) => r.preset === 'vertical')
    expect(clips).toHaveLength(12)
    expect(clips.filter((c) => c.variant === 'titled').map((c) => [c.look, c.length])).toEqual(
      clips.filter((c) => c.variant === 'clean').map((c) => [c.look, c.length])
    )
    // The Canvas never carries text.
    expect(renders.find((r) => r.preset === 'canvas')!.variant).toBe('clean')
  })

  it("refuses moments it can't cut, in words the owner can act on", () => {
    expect(() => clipRenders(CLUB, { ...request, moments: [] })).toThrow(/at least one moment/)
    expect(() => clipRenders(CLUB, { ...request, moments: [...moments, ...moments] })).toThrow(/at most 5/)
    expect(() => clipRenders(CLUB, { ...request, moments: [{ name: 'Gone', sectionIndex: 9, leadInSeconds: 0 }], snippet: 0 })).toThrow(/no section 10/)
    expect(() => clipRenders(CLUB, { ...request, snippet: 7 })).toThrow(/audio snippet/)
    expect(() => clipRenders(CLUB, { ...request, moments: [{ name: 'Early', sectionIndex: 1, leadInSeconds: 20 }], snippet: 0 })).toThrow(/lead-in/)
  })
})

describe('clips on the posting steps', () => {
  /** 15 January 2027 is a Friday. */
  const releaseDay = '2027-01-15'
  const planWith = (cadence?: Cadence) => buildPlan(currentPlaybook(), emptyProfile(), { releaseDay, ...(cadence ? { cadence } : {}) })
  const renders = (status: QueuedExportStatus = 'done', titled = false): QueuedExport[] => {
    const specs = clipRenders(CLUB, { moments: suggestMoments(CLUB), snippet: 0, titled })
    return specs.map((spec, i) => ({
      id: i + 1,
      batch: 'b1',
      trackId: 1,
      requestedBy: 'release-assistant',
      preset: spec.preset,
      spec,
      plan: planRender(DEFAULT_EXPORT_PRESETS, spec, CLUB),
      status,
      framesDone: 0,
      outputPath: status === 'done' ? `C:\\Videos\\Elynt\\clip ${i + 1}.mp4` : null,
      bytes: null,
      error: null,
      queuedAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z'
    }))
  }
  const byOffset = (plan: ReturnType<typeof planWith>, videos: Record<string, StepVideo>) =>
    Object.fromEntries(plan.steps.filter((s) => videos[s.stepId]).map((s) => [s.offset, label(videos[s.stepId]!)]))
  const label = (v: StepVideo) => (v.kind === 'clip' ? `clip ${v.clip.id}` : v.kind === 'own' ? `own ${v.path}` : 'ideas')

  it('spreads the six clips over the pre-release posting days; the other days get self-filmed ideas', () => {
    const plan = planWith()
    const videos = stepVideos(plan.steps, renders(), {})
    const shown = byOffset(plan, videos)
    // Pre-release posting days by default: R−14, −12, −10, then daily from R−7.
    expect(shown).toMatchObject({
      '-14': 'clip 1',
      '-12': 'clip 2',
      '-10': 'ideas',
      '-7': 'clip 3',
      '-6': 'ideas',
      '-5': 'clip 4',
      '-4': 'clip 5',
      '-3': 'ideas',
      '-2': 'clip 6',
      '-1': 'ideas',
      '0': 'ideas'
    })
    const ideas = Object.values(videos).find((v) => v.kind === 'ideas')!
    expect(ideas.kind === 'ideas' && ideas.ideas.map((i) => i.id).sort()).toEqual(['drop-reaction', 'studio', 'talking'])
    expect(SELF_FILMED_IDEAS.map((i) => i.id).sort()).toEqual(['drop-reaction', 'studio', 'talking'])
  })

  it('pairs each clean clip with its title-and-artist twin', () => {
    const plan = planWith()
    const videos = stepVideos(plan.steps, renders('done', true), {})
    const first = plan.steps.find((s) => s.offset === -14)!
    expect(videos[first.stepId]).toMatchObject({ kind: 'clip', clip: { id: 1, spec: { variant: 'clean' } }, titled: { id: 2, spec: { variant: 'titled' } } })
  })

  it("puts the owner's own video on its step instead, and moves the clips to the other days", () => {
    const plan = planWith()
    const first = plan.steps.find((s) => s.offset === -14)!
    const videos = stepVideos(plan.steps, renders(), { [first.stepId]: 'D:\\Footage\\studio.mp4' })
    expect(byOffset(plan, videos)).toMatchObject({ '-14': 'own D:\\Footage\\studio.mp4', '-12': 'clip 1', '-10': 'clip 2' })
  })

  it('with fewer pre-release posting days than clips, the rest go on release day and after', () => {
    const plan = planWith({ buildUp: 0, launch: 1, after: 1 })
    expect(byOffset(plan, stepVideos(plan.steps, renders(), {}))).toMatchObject({ '-7': 'clip 1', '0': 'clip 2', '7': 'clip 3' })
  })

  it('shows clips still rendering on their days, and leaves out failed or cancelled ones', () => {
    const plan = planWith()
    const first = plan.steps.find((s) => s.offset === -14)!
    expect(stepVideos(plan.steps, renders('queued'), {})[first.stepId]).toMatchObject({ kind: 'clip', clip: { status: 'queued' } })
    expect(stepVideos(plan.steps, renders('failed'), {})[first.stepId]).toMatchObject({ kind: 'ideas' })
  })

  it('puts the Canvas loop on the Canvas steps, unless the owner attached their own', () => {
    const plan = planWith()
    const all = renders()
    const make = plan.steps.find((s) => s.stepId === 'make-canvas')!
    const upload = plan.steps.find((s) => s.stepId === 'upload-canvas')!
    const videos = stepVideos(plan.steps, all, { [upload.stepId]: 'D:\\Canvas.mp4' })
    expect(videos[make.stepId]).toMatchObject({ kind: 'clip', clip: { preset: 'canvas' } })
    expect(videos[upload.stepId]).toEqual({ kind: 'own', path: 'D:\\Canvas.mp4' })
    // Before any request, Canvas steps have nothing to show.
    expect(stepVideos(plan.steps, [], {})[make.stepId]).toBeUndefined()
  })
})
