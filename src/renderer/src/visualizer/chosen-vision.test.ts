import { describe, expect, it } from 'vitest'
import type { Section } from '../../../shared/analysis'
import type { VisionPlan } from '../../../shared/vision-plan'
import { borrowInto, overrideChosen, pickVision, remixChosen } from './chosen-vision'
import type { PosterTypeLayer } from './scene'
import { setTransition, type Vision } from './vision'

const sections: Section[] = [
  { label: 'intro', start: 0, end: 16, startBar: 0, confidence: 1, source: 'heuristic' },
  { label: 'drop', start: 16, end: 48, startBar: 8, confidence: 1, source: 'heuristic' },
  { label: 'outro', start: 48, end: 64, startBar: 24, confidence: 1, source: 'heuristic' }
]
const track = { sections, durationSeconds: 64, grid: { beats: [0, 0.5], downbeats: [0] } }

function plan(name: string, color: string, kind: 'chrome' | 'glitch'): VisionPlan {
  return {
    name,
    concept: `${name} concept`,
    palette: ['#000000', color, '#ffffff'],
    motifs: [`${name} wings`],
    sections: [0, 1, 2].map((section) => ({
      section,
      look: `${name} ${section}`,
      layers: [
        { kind, reactsTo: 'snare', strength: 0.5, params: {} },
        { kind: 'posterType', reactsTo: 'downbeat', strength: 0.4, params: {} },
        { kind: 'subject', reactsTo: 'kick', strength: 0.6, params: {} }
      ]
    })),
    drop: { lands: `${name} drop`, intensity: 0.5 },
    type: { treatment: `${name} type`, words: 'fly', katakana: true }
  }
}

const set = { id: 9, visions: [plan('Seraph', '#ff3ea5', 'chrome'), plan('Mosh', '#22e0ff', 'glitch'), plan('Shrine', '#00ff00', 'chrome')] }
const kinds = (v: Vision, i: number) => v.sections[i]!.scene.layers.map((l) => l.kind)
const strengthOf = (v: Vision, i: number, kind: string) => v.sections[i]!.scene.layers.find((l) => l.kind === kind)!.reactivity.strength
const wordsOf = (v: Vision) => v.sections.map((s) => (s.scene.layers.find((l) => l.kind === 'posterType') as PosterTypeLayer).words)

describe('picking a vision', () => {
  it('builds its scenes, remembers the pick in the vision, and records the pick with the two passed over', () => {
    const { vision, choice } = pickVision(set, 1, track)

    expect(kinds(vision, 1)).toEqual(['ground', 'glitch', 'posterType', 'subject', 'finish'])
    expect(vision.palette).toEqual(['#000000', '#22e0ff', '#ffffff'])
    expect(vision.chosen).toEqual({ from: { setId: 9, index: 1 }, plan: set.visions[1], overrides: {} })
    expect(choice).toMatchObject({ kind: 'pick', setId: 9, index: 1, picked: { name: 'Mosh' } })
    expect(choice.kind === 'pick' && choice.passedOver.map((p) => p.name)).toEqual(['Seraph', 'Shrine'])
  })
})

describe('light overrides', () => {
  const picked = pickVision(set, 0, track).vision

  it('swap the palette straight into the vision', () => {
    const { vision, choices: [choice] } = overrideChosen(picked, { palette: ['#111111', '#222222', '#333333'] }, track)
    expect(vision.palette).toEqual(['#111111', '#222222', '#333333'])
    expect(choice).toMatchObject({ kind: 'override', setId: 9, field: 'palette', planValue: ['#000000', '#ff3ea5', '#ffffff'], value: ['#111111', '#222222', '#333333'] })
  })

  it('set the words on screen on every Poster Type layer', () => {
    const { vision } = overrideChosen(picked, { words: 'SUPERFLY' }, track)
    expect(wordsOf(vision)).toEqual(['SUPERFLY', 'SUPERFLY', 'SUPERFLY'])
  })

  it('push the drop sections harder with a higher drop intensity, leaving the rest alone', () => {
    const { vision } = overrideChosen(picked, { dropIntensity: 1 }, track)
    expect(strengthOf(picked, 1, 'chrome')).toBe(0.5)
    expect(strengthOf(vision, 1, 'chrome')).toBe(0.75)
    expect(strengthOf(vision, 0, 'chrome')).toBe(0.5)
  })

  it('turn the motifs off, which takes the Subject layers out, and back on again', () => {
    const off = overrideChosen(picked, { motifsOff: ['Seraph wings'] }, track)
    expect(kinds(off.vision, 0)).toEqual(['ground', 'chrome', 'posterType', 'finish'])
    expect(off.choices).toMatchObject([{ field: 'motifsOff', value: ['Seraph wings'] }])
    const on = overrideChosen(off.vision, { motifsOff: [] }, track)
    expect(kinds(on.vision, 0)).toEqual(['ground', 'chrome', 'posterType', 'subject', 'finish'])
  })

  it('keep earlier overrides, the moments, the transitions and the whole-video intensity', () => {
    const edited: Vision = { ...setTransition(picked, 0, 'glitchWipe'), moments: [{ id: 1, kind: 'flash', at: 16 }], intensity: 1.4 }
    const words = overrideChosen(edited, { words: 'A' }, track).vision
    const both = overrideChosen(words, { dropIntensity: 0.9 }, track).vision
    expect(both.chosen!.overrides).toEqual({ words: 'A', dropIntensity: 0.9 })
    expect(both.moments).toEqual(edited.moments)
    expect(both.sections[0]!.transition).toBe('glitchWipe')
    expect(both.intensity).toBe(1.4)
    const sectionHarder: Vision = { ...picked, sections: picked.sections.map((s, i) => (i === 2 ? { ...s, intensity: 0.3 } : s)) }
    expect(overrideChosen(sectionHarder, { words: 'B' }, track).vision.sections[2]!.intensity).toBe(0.3)
  })

  it('refuse a bad palette, saying why', () => {
    expect(() => overrideChosen(picked, { palette: ['#111111'] }, track)).toThrow(/3 to 5/)
  })

  it('need a picked vision', () => {
    const { chosen: _, ...unpicked } = picked
    expect(() => overrideChosen(unpicked, { words: 'x' }, track)).toThrow(/Pick/)
  })
})

describe('remixing', () => {
  const picked = pickVision(set, 0, track).vision

  it('by borrowing the drop from another vision rebuilds the drop section from it, keeping the pick', () => {
    const { vision, choice } = borrowInto(picked, set, 1, 'drop', track)
    expect(kinds(vision, 1)).toEqual(['ground', 'glitch', 'posterType', 'subject', 'finish'])
    expect(kinds(vision, 0)).toEqual(['ground', 'chrome', 'posterType', 'subject', 'finish'])
    expect(vision.chosen!.from).toEqual({ setId: 9, index: 0 })
    expect(vision.chosen!.plan.drop.lands).toBe('Mosh drop')
    expect(choice).toMatchObject({ kind: 'borrow', setId: 9, part: 'drop', from: { name: 'Mosh' }, into: { name: 'Seraph' } })
  })

  it('by borrowing a palette replaces a palette override, so the borrowed one shows', () => {
    const overridden = overrideChosen(picked, { palette: ['#111111', '#222222', '#333333'], words: 'A' }, track).vision
    const { vision } = borrowInto(overridden, set, 2, 'palette', track)
    expect(vision.palette).toEqual(['#000000', '#00ff00', '#ffffff'])
    expect(vision.chosen!.overrides).toEqual({ words: 'A' })
  })

  it('by a note swaps in the fresh plan and keeps the overrides on top', () => {
    const overridden = overrideChosen(picked, { words: 'A' }, track).vision
    const fresh = plan('Cold Seraph', '#7fd6ff', 'chrome')
    const vision = remixChosen(overridden, fresh, track)
    expect(vision.palette).toEqual(['#000000', '#7fd6ff', '#ffffff'])
    expect(vision.chosen).toEqual({ from: { setId: 9, index: 0 }, plan: fresh, overrides: { words: 'A' } })
    expect(wordsOf(vision)).toEqual(['A', 'A', 'A'])
  })
})
