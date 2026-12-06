import { describe, expect, it } from 'vitest'
import { describeTaste, learnTaste, NO_TASTE_EDITS } from './taste-profile'
import type { VisionChoice, VisionSummary } from './vision-choices'

const vision = (name: string, palette: string[], motifs: string[], dropIntensity = 0.8): VisionSummary => ({
  name,
  concept: `${name} concept`,
  palette,
  motifs,
  dropIntensity
})

const chromeCold = vision('Chrome Seraph', ['#02040a', '#7fd6ff', '#3a6bff'], ['mecha angel', 'halo'], 0.9)
const warmRave = vision('Datamosh Rave', ['#0a0a0a', '#ff2e88', '#ffb000'], ['crowd', 'sigil'], 0.6)
const shrine = vision('Neon Shrine', ['#f4f1ea', '#ff3b1f', '#ffd400'], ['torii', 'sigil'], 0.5)

const pick = (picked: VisionSummary, ...passedOver: VisionSummary[]): VisionChoice => ({ kind: 'pick', setId: 1, index: 0, picked, passedOver })

describe('learning the taste profile from choices', () => {
  it('learns nothing from no choices', () => {
    expect(learnTaste([])).toEqual([])
  })

  it('learns a leaning only once picks agree on it, in plain words', () => {
    expect(learnTaste([pick(chromeCold, warmRave, shrine)])).toEqual([])

    const lines = learnTaste([pick(chromeCold, warmRave, shrine), pick(chromeCold, warmRave, shrine)])
    const texts = lines.map((l) => l.text)
    expect(texts).toContain('Leans toward cyan and blue palettes.')
    expect(texts).toContain('Leans toward the motif "mecha angel".')
    expect(texts).toContain('Tends to pass over the motif "sigil".')
    expect(texts).toContain('Picks visions whose drop hits harder.')
  })

  it('weighs an override as a strong choice: turning a motif off twice says avoid it', () => {
    const off: VisionChoice = { kind: 'override', setId: 1, field: 'motifsOff', planValue: ['halo', 'torii'], value: ['torii'], vision: chromeCold }
    expect(learnTaste([off]).map((l) => l.text)).toEqual([])
    expect(learnTaste([off, off]).map((l) => l.text)).toEqual(['Tends to pass over the motif "torii".'])
  })

  it('learns which way Aden turns the drop and whether he wants words on screen', () => {
    const up: VisionChoice = { kind: 'override', setId: 1, field: 'dropIntensity', planValue: 0.5, value: 0.9, vision: chromeCold }
    const noWords: VisionChoice = { kind: 'override', setId: 1, field: 'words', planValue: 'ASCEND', value: '', vision: chromeCold }
    const texts = learnTaste([up, up, noWords, noWords]).map((l) => l.text)
    expect(texts).toEqual(expect.arrayContaining(['Turns the drop up.', 'Prefers no words on screen.']))
  })

  it('learns from borrowed parts and keeps the newest remix notes word for word', () => {
    const borrow: VisionChoice = { kind: 'borrow', setId: 1, part: 'palette', from: warmRave, into: chromeCold }
    const note = (n: string): VisionChoice => ({ kind: 'remix-note', setId: 1, note: n, before: chromeCold, after: chromeCold })
    const lines = learnTaste([borrow, borrow, note('colder, more chrome'), note('less text')])
    expect(lines.map((l) => l.text)).toEqual(
      expect.arrayContaining(['Leans toward red and pink palettes.', 'Asked in remixes: "colder, more chrome"; "less text".'])
    )
  })

  it('gives every line a stable key, so a line Aden hides stays hidden as evidence grows', () => {
    const twice = learnTaste([pick(chromeCold, warmRave), pick(chromeCold, warmRave)])
    const thrice = learnTaste([pick(chromeCold, warmRave), pick(chromeCold, warmRave), pick(chromeCold, warmRave)])
    expect(twice.map((l) => l.key)).toEqual(thrice.map((l) => l.key))
  })
})

describe('the taste profile in plain words', () => {
  const lines = learnTaste([pick(chromeCold, warmRave), pick(chromeCold, warmRave)])

  it('says so when there is nothing yet', () => {
    expect(describeTaste([], NO_TASTE_EDITS)).toBe('')
  })

  it("leaves out lines Aden hid and puts his own words first, as taking priority", () => {
    const hidden = lines.find((l) => l.text.includes('mecha angel'))!.key
    const text = describeTaste(lines, { ownWords: 'Never pink. Always a light pillar on the drop.', hidden: [hidden] })
    expect(text.indexOf('Never pink.')).toBeLessThan(text.indexOf('Leans toward'))
    expect(text).toMatch(/own words.*priority/i)
    expect(text).not.toContain('mecha angel')
  })
})
