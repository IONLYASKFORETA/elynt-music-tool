import { describe, expect, it } from 'vitest'
import { checkDraft, DRAFT_SPECS, type DraftFacts } from './drafts'

const facts: DraftFacts = {
  trackTitle: 'Neon Rain',
  neverSay: ['banger', 'vibes only'],
  // Numbers the profile and track hold: followers, listeners, bpm.
  numbers: [1200, 340, 128]
}

const rules = (kind: Parameters<typeof checkDraft>[0], text: string) => checkDraft(kind, text, facts).map((b) => b.rule)

describe('draft rule check', () => {
  it('passes a plain description that sticks to the facts', () => {
    expect(checkDraft('track-description', 'Neon Rain is a 128 BPM melodic techno track about driving home at 4am.', facts)).toEqual([])
  })

  it('rejects a draft longer than its kind allows, and an empty one', () => {
    const limit = DRAFT_SPECS['spotify-pitch']!.maxChars
    expect(limit).toBe(500)
    expect(rules('spotify-pitch', 'a'.repeat(limit))).toEqual([])
    expect(rules('spotify-pitch', 'a'.repeat(limit + 1))).toEqual(['too-long'])
    expect(rules('track-description', '   ')).toEqual(['empty'])
  })

  it('rejects never-say words as whole words in any case', () => {
    expect(rules('track-description', 'An absolute BANGER for the night.')).toEqual(['never-say'])
    expect(rules('track-description', 'Vibes only, from start to end.')).toEqual(['never-say'])
    // Part of a longer word is fine.
    expect(rules('track-description', 'Bangers and mash is not the word.')).toEqual([])
  })

  it('rejects payment-for-placement language', () => {
    for (const text of [
      'I can pay for playlist placement if needed.',
      'Guaranteed streams for anyone who adds it.',
      'Happy to offer a paid placement.',
      'We will buy streams to boost it.'
    ]) {
      expect(rules('spotify-pitch', text)).toEqual(['payment'])
    }
  })

  it('rejects a pitch about more than one track', () => {
    expect(rules('spotify-pitch', 'Neon Rain and "Glass Sky" are both out soon.')).toEqual(['one-track'])
    expect(rules('spotify-pitch', 'This EP takes you through the night.')).toEqual(['one-track'])
    expect(rules('spotify-pitch', 'Both tracks hit hard.')).toEqual(['one-track'])
    expect(rules('spotify-pitch', '"Neon Rain" is a melodic techno track.')).toEqual([])
    // A description may mention other work; only pitches are held to one track.
    expect(rules('track-description', 'The follow-up to "Glass Sky".')).toEqual([])
  })

  it('rejects stats, placements and collaborations the profile does not hold', () => {
    expect(rules('spotify-pitch', 'Already at 50,000 streams on SoundCloud.')).toEqual(['invented-fact'])
    expect(rules('spotify-pitch', 'Over 10k monthly listeners love it.')).toEqual(['invented-fact'])
    expect(rules('spotify-pitch', 'Previously featured on Mint and supported by Tiësto.')).toEqual(['invented-fact'])
    expect(rules('spotify-pitch', 'A collab with a rising vocalist.')).toEqual(['invented-fact'])
    expect(rules('spotify-pitch', 'My last single charted in the top 10.')).toEqual(['invented-fact'])
    // Numbers that are in the profile are fine.
    expect(rules('spotify-pitch', 'For my 1,200 followers and 340 monthly listeners.')).toEqual([])
  })

  it('explains each break in plain words', () => {
    const [b] = checkDraft('spotify-pitch', 'a'.repeat(510), facts)
    expect(b!.message).toMatch(/510 characters.*500/)
  })
})
