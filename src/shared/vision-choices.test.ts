import { describe, expect, it } from 'vitest'
import type { SectionLabel } from './analysis'
import { applyOverrides, borrowPart, NO_OVERRIDES, overridesProblem, pickedChoice, type ChosenVision } from './vision-choices'
import type { VisionPlan } from './vision-plan'

const labels: SectionLabel[] = ['intro', 'drop', 'outro']

function plan(name: string, color: string, kind: 'chrome' | 'glitch'): VisionPlan {
  return {
    name,
    concept: `${name} concept`,
    palette: ['#000000', color, '#ffffff'],
    motifs: [`${name} wings`, `${name} sigils`],
    sections: [0, 1, 2].map((section) => ({
      section,
      look: `${name} ${section}`,
      layers: [{ kind, reactsTo: 'snare', strength: 0.5, params: {} }]
    })),
    drop: { lands: `${name} drop`, intensity: 0.4 },
    type: { treatment: `${name} type`, words: 'fly', katakana: true }
  }
}

const seraph = plan('Seraph', '#ff3ea5', 'chrome')
const mosh = plan('Mosh', '#22e0ff', 'glitch')

describe('light overrides', () => {
  it('leave the plan as it is when nothing is overridden', () => {
    expect(applyOverrides(seraph, NO_OVERRIDES)).toEqual(seraph)
  })

  it('swap in the palette, drop intensity and words on screen', () => {
    const out = applyOverrides(seraph, { palette: ['#111111', '#222222', '#333333'], dropIntensity: 1, words: 'SUPERFLY' })
    expect(out.palette).toEqual(['#111111', '#222222', '#333333'])
    expect(out.drop).toEqual({ lands: 'Seraph drop', intensity: 1 })
    expect(out.type).toEqual({ treatment: 'Seraph type', words: 'SUPERFLY', katakana: true })
  })

  it('turn motifs off by name, keeping the rest', () => {
    expect(applyOverrides(seraph, { motifsOff: ['Seraph sigils'] }).motifs).toEqual(['Seraph wings'])
  })

  it('take Subject layers out once every motif is off, since there is nothing left to picture', () => {
    const withSubject: VisionPlan = {
      ...seraph,
      sections: seraph.sections.map((s) => ({ ...s, layers: [...s.layers, { kind: 'subject', reactsTo: 'kick', strength: 0.6, params: {} }] }))
    }
    const someOn = applyOverrides(withSubject, { motifsOff: ['Seraph sigils'] })
    expect(someOn.sections[0]!.layers.map((l) => l.kind)).toEqual(['chrome', 'subject'])
    const allOff = applyOverrides(withSubject, { motifsOff: ['Seraph sigils', 'Seraph wings'] })
    expect(allOff.sections.map((s) => s.layers.map((l) => l.kind))).toEqual([['chrome'], ['chrome'], ['chrome']])
  })

  it('name what is wrong with a bad palette or an intensity out of range', () => {
    expect(overridesProblem({ palette: ['#111111', 'red', '#333333'] })).toMatch(/red/)
    expect(overridesProblem({ palette: ['#111111'] })).toMatch(/3 to 5/)
    expect(overridesProblem({ dropIntensity: 1.5 })).toMatch(/0 to 1/)
    expect(overridesProblem({ palette: ['#111111', '#222222', '#333333'], dropIntensity: 0.2, words: '' })).toBeNull()
  })
})

describe('remixing by borrowing a part from another vision', () => {
  it('swaps in the palette', () => {
    const out = borrowPart(seraph, mosh, 'palette', labels)
    expect(out.palette).toEqual(['#000000', '#22e0ff', '#ffffff'])
    expect(out.sections).toEqual(seraph.sections)
    expect(out.motifs).toEqual(seraph.motifs)
  })

  it('swaps in the motifs', () => {
    expect(borrowPart(seraph, mosh, 'motifs', labels).motifs).toEqual(['Mosh wings', 'Mosh sigils'])
  })

  it('swaps in the drop: how it lands, its intensity, and the plan of every drop section', () => {
    const out = borrowPart(seraph, mosh, 'drop', labels)
    expect(out.drop).toEqual({ lands: 'Mosh drop', intensity: 0.4 })
    expect(out.sections.map((s) => s.look)).toEqual(['Seraph 0', 'Mosh 1', 'Seraph 2'])
    expect(out.sections[1]!.layers[0]!.kind).toBe('glitch')
  })

  it('keeps its own name, so the remix still reads as the vision that was picked', () => {
    expect(borrowPart(seraph, mosh, 'palette', labels).name).toBe('Seraph')
  })
})

describe('what gets recorded for the taste profile', () => {
  it('a pick names the vision picked and the ones passed over, with what made them different', () => {
    const chosen: ChosenVision = { from: { setId: 4, index: 1 }, plan: mosh, overrides: NO_OVERRIDES }
    expect(pickedChoice([seraph, mosh, plan('Shrine', '#00ff00', 'chrome')], chosen)).toEqual({
      kind: 'pick',
      setId: 4,
      index: 1,
      picked: { name: 'Mosh', concept: 'Mosh concept', palette: mosh.palette, motifs: mosh.motifs, dropIntensity: 0.4 },
      passedOver: [
        { name: 'Seraph', concept: 'Seraph concept', palette: seraph.palette, motifs: seraph.motifs, dropIntensity: 0.4 },
        { name: 'Shrine', concept: 'Shrine concept', palette: ['#000000', '#00ff00', '#ffffff'], motifs: ['Shrine wings', 'Shrine sigils'], dropIntensity: 0.4 }
      ]
    })
  })
})
