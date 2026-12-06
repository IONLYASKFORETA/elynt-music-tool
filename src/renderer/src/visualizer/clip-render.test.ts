import { describe, expect, it } from 'vitest'
import type { Section } from '../../../shared/analysis'
import type { RenderPlan } from '../../../shared/export-presets'
import { blendFrames, clipFrame, visionForVariant } from './clip-render'
import { addSectionLayer, defaultVision } from './vision'
import { newLayer } from './scene'

const plan = (over: Partial<RenderPlan> = {}): RenderPlan => ({
  preset: 'vertical',
  variant: 'clean',
  width: 1080,
  height: 1920,
  fps: 60,
  videoBitrate: 25e6,
  audioBitrate: 320e3,
  layout: 'vertical',
  startSeconds: 60,
  seconds: 15,
  frames: 900,
  loop: null,
  ...over
})

describe('clip frames', () => {
  it('draw a cut from its start in the track, so its picture matches its sound', () => {
    expect(clipFrame(plan(), 0)).toEqual({ t: 60 })
    expect(clipFrame(plan(), 899)).toEqual({ t: 60 + 899 / 60 })
  })

  it("fade a loop's last frames into the frames just before its start, so the jump back is seamless", () => {
    // A 4-bar Canvas at 128 bpm: 7.5 s at 30 fps from the drop, fading over its last 15 frames.
    const canvas = plan({ preset: 'canvas', fps: 30, startSeconds: 60, seconds: 7.5, frames: 225, audioBitrate: null, loop: { bars: 4, crossfadeFrames: 15 } })
    expect(clipFrame(canvas, 209)).toEqual({ t: 60 + 209 / 30 })
    const first = clipFrame(canvas, 210)
    expect(first.t).toBeCloseTo(67, 9)
    expect(first.blend!.t).toBeCloseTo(59.5, 9)
    expect(first.blend!.weight).toBeCloseTo(1 / 16, 9)
    // The last frame is almost all the frame before the start, so frame 0 follows it.
    const last = clipFrame(canvas, 224)
    expect(last.blend!.t).toBeCloseTo(60 - 1 / 30, 9)
    expect(last.blend!.weight).toBeCloseTo(15 / 16, 9)
  })
})

describe('blending two frames', () => {
  it('mixes each channel by the weight of the second', () => {
    const a = new Uint8Array([0, 100, 200, 255])
    const b = new Uint8Array([200, 100, 0, 255])
    expect([...blendFrames(a, b, 0.25)]).toEqual([50, 100, 150, 255])
  })
})

describe('clean and titled variants', () => {
  const sections: Section[] = [
    { label: 'build', start: 0, end: 10, startBar: 0, confidence: 1, source: 'heuristic' },
    { label: 'drop', start: 10, end: 20, startBar: 8, confidence: 1, source: 'heuristic' }
  ]
  const kinds = (v: ReturnType<typeof defaultVision>) => v.sections.map((s) => s.scene.layers.map((l) => l.kind))

  it('clean has no burned-in text: every Poster Type is left out', () => {
    const vision = addSectionLayer(defaultVision(sections, 20), 1, newLayer('posterType'))
    expect(kinds(visionForVariant(vision, 'clean')).flat()).not.toContain('posterType')
  })

  it("titled shows the title and artist in every section, keeping the owner's own Poster Type", () => {
    const own = { ...newLayer('posterType'), words: 'out now' }
    const vision = addSectionLayer(defaultVision(sections, 20), 1, own)
    const titled = visionForVariant(vision, 'titled')
    expect(kinds(titled).map((k) => k.filter((x) => x === 'posterType').length)).toEqual([1, 1])
    expect(titled.sections[1]!.scene.layers.find((l) => l.kind === 'posterType')).toMatchObject({ words: 'out now' })
  })

  it('titled makes room in a full section by leaving out its top active layer', () => {
    let vision = defaultVision(sections.slice(0, 1), 10)
    for (const kind of ['glitch', 'colorBleed', 'lightPillar', 'chrome'] as const) vision = addSectionLayer(vision, 0, newLayer(kind))
    const titled = visionForVariant(vision, 'titled')
    const layers = kinds(titled)[0]!
    expect(layers).toContain('posterType')
    expect(layers).not.toContain('chrome')
  })
})
