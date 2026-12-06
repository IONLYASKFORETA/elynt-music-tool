import { describe, expect, it } from 'vitest'
import {
  detectDrop,
  jumpTime,
  loudnessMatch,
  referenceSections,
  sectionJumps,
  switchPosition,
  type SectionSpan
} from './ab-player'

describe('loudnessMatch: both sides play at the same measured loudness', () => {
  it('turns the louder one down to the quieter one, never up', () => {
    // A club mix at −8 LUFS against a streaming master at −14: the mix comes down 6 dB.
    expect(loudnessMatch(-8, -14)).toEqual({ matched: true, mixGainDb: -6, referenceGainDb: 0 })
    expect(loudnessMatch(-11, -7.5)).toEqual({ matched: true, mixGainDb: 0, referenceGainDb: -3.5 })
  })

  it('leaves both alone when either loudness is unknown or silent', () => {
    expect(loudnessMatch(null, -9)).toEqual({ matched: false, mixGainDb: 0, referenceGainDb: 0 })
    expect(loudnessMatch(-9, -120)).toEqual({ matched: false, mixGainDb: 0, referenceGainDb: 0 })
  })
})

// A mix with two drops; the reference has only its drop marked.
const mix: SectionSpan[] = [
  { label: 'intro', start: 0, end: 30 },
  { label: 'build', start: 30, end: 45 },
  { label: 'drop', start: 45, end: 75 },
  { label: 'breakdown', start: 75, end: 105 },
  { label: 'drop', start: 105, end: 135 },
  { label: 'outro', start: 135, end: 160 }
]
const reference: SectionSpan[] = [{ label: 'drop', start: 62, end: 92 }]

describe('switchPosition: where the other side picks up after a switch', () => {
  it('keeps the place inside the same section', () => {
    expect(switchPosition(50, mix, reference, 200)).toBe(67)
    expect(switchPosition(70, reference, mix, 160)).toBe(53)
  })

  it('maps the second drop to the reference drop, and back to the drop it came from', () => {
    expect(switchPosition(110, mix, reference, 200)).toBe(67)
    expect(switchPosition(67, reference, mix, 160, 1)).toBe(110)
  })

  it('starts the matching section from the top when the place is past its end', () => {
    expect(switchPosition(70, reference, [{ label: 'drop', start: 100, end: 102 }], 200)).toBe(100)
  })

  it('keeps the same time when the other side has no matching section', () => {
    expect(switchPosition(12, mix, reference, 200)).toBe(12)
    expect(switchPosition(150, [], [], 140)).toBe(140)
  })
})

describe('section jumps', () => {
  it("names a button for each of the track's sections, numbering repeats", () => {
    expect(sectionJumps(mix).map((j) => j.name)).toEqual(['Intro', 'Build', 'Drop 1', 'Breakdown', 'Drop 2', 'Outro'])
  })

  it('jumps to the section on either side, or nowhere when that side lacks it', () => {
    const [intro, , , , drop2] = sectionJumps(mix)
    expect(jumpTime(drop2!, mix)).toBe(105)
    expect(jumpTime(drop2!, reference)).toBe(62)
    expect(jumpTime(intro!, reference)).toBeNull()
  })

  it("gives the reference a drop as long as the track's first, unless detection found its end", () => {
    expect(referenceSections({ start: 62 }, mix, 200)).toEqual([{ label: 'drop', start: 62, end: 92 }])
    expect(referenceSections({ start: 62, end: 80 }, mix, 200)).toEqual([{ label: 'drop', start: 62, end: 80 }])
    expect(referenceSections({ start: 190 }, mix, 200)).toEqual([{ label: 'drop', start: 190, end: 200 }])
    expect(referenceSections(null, mix, 200)).toEqual([])
  })
})

/** Seeded noise at a level per part, like a track's arrangement: [seconds, amplitude][]. */
function arrangement(parts: [number, number][], sampleRate: number): Float32Array {
  const total = parts.reduce((sum, [seconds]) => sum + seconds, 0)
  const out = new Float32Array(Math.round(total * sampleRate))
  let seed = 7
  let i = 0
  for (const [seconds, amplitude] of parts) {
    const end = i + Math.round(seconds * sampleRate)
    for (; i < end; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      out[i] = amplitude * (seed / 1073741824 - 1)
    }
  }
  return out
}

describe("detectDrop: finds a reference track's drop from its loudness", () => {
  const rate = 8000

  it('finds where the loudest part starts and ends', () => {
    const audio = arrangement(
      [
        [20, 0.05], // intro
        [10, 0.15], // build
        [20, 0.5], // drop at 0:30
        [15, 0.1], // breakdown at 0:50
        [15, 0.45], // second drop
        [10, 0.05] // outro
      ],
      rate
    )
    const drop = detectDrop(audio, rate)
    expect(drop).not.toBeNull()
    expect(drop!.start).toBeGreaterThanOrEqual(29.5)
    expect(drop!.start).toBeLessThanOrEqual(30.5)
    expect(drop!.end).toBeGreaterThanOrEqual(49)
    expect(drop!.end).toBeLessThanOrEqual(51)
  })

  it('finds nothing in silence or in audio too short to have a drop', () => {
    expect(detectDrop(new Float32Array(rate * 60), rate)).toBeNull()
    expect(detectDrop(arrangement([[5, 0.5]], rate), rate)).toBeNull()
  })
})
