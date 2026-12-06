import { describe, expect, it } from 'vitest'
import { checkDraft, DRAFT_SPECS, draftBlanks, type DraftFacts } from './drafts'
import { DRAFT_KINDS } from './playbook'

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

describe('every draft kind (R6)', () => {
  it('has a spec: 3 options on the fast tier for captions and hooks, 1 option for everything else', () => {
    for (const kind of DRAFT_KINDS) {
      const spec = DRAFT_SPECS[kind]
      expect(spec, kind).toBeDefined()
      const multi = kind === 'caption' || kind === 'video-hook'
      expect(spec!.options, kind).toBe(multi ? 3 : 1)
      if (multi) expect(spec!.tier, kind).toBe('fast')
    }
  })

  it('holds a caption to 1 to 5 hashtags', () => {
    expect(rules('caption', 'out friday. pre-save in bio #melodictechno #techno')).toEqual([])
    expect(rules('caption', 'out friday. pre-save in bio')).toEqual(['hashtags'])
    expect(rules('caption', 'out friday #a #b #c #d #e #f')).toEqual(['hashtags'])
  })

  it('holds every kind to its own length limit', () => {
    expect(DRAFT_SPECS['bio-long']!.maxChars).toBe(1500)
    expect(DRAFT_SPECS['caption']!.maxChars).toBe(2200)
    expect(rules('bio-short', 'a'.repeat(DRAFT_SPECS['bio-short']!.maxChars + 1))).toEqual(['too-long'])
    expect(rules('video-hook', 'a'.repeat(DRAFT_SPECS['video-hook']!.maxChars + 1))).toEqual(['too-long'])
  })

  it('needs emails to leave the recipient’s name as a blank', () => {
    const good = 'Hi [Name],\n\nI think "Neon Rain" fits [Playlist]. Out January 15.\n\nThanks, Elynt'
    for (const kind of ['curator-email', 'blog-email', 'dj-promo-email'] as const) {
      expect(rules(kind, good), kind).toEqual([])
      expect(rules(kind, 'Hi there, my new track is out January 15.'), kind).toEqual(['blanks'])
      expect(rules(kind, 'Hi Sarah,\n\nMy new track fits [Playlist].'), kind).toEqual(['blanks'])
    }
    // Only emails need blanks.
    expect(rules('labelradar-note', 'A melodic techno single for your label.')).toEqual([])
  })

  it('lets an email ask for a placement without counting it as an invented one', () => {
    const ask = 'Hi [Name], I’d love for it to be added to [Playlist], or to get featured on [Blog].'
    expect(rules('curator-email', ask)).toEqual([])
    expect(rules('curator-email', 'Hi [Name], it was added to Mint last month.')).toEqual(['invented-fact'])
  })

  it('runs the shared rules on every kind', () => {
    for (const kind of DRAFT_KINDS) {
      expect(rules(kind, 'Hi [Name], a banger #techno'), kind).toContain('never-say')
      expect(rules(kind, 'Hi [Name], I will pay for playlist placement #techno'), kind).toContain('payment')
      expect(rules(kind, 'Hi [Name], already at 50,000 streams #techno'), kind).toContain('invented-fact')
    }
  })
})

describe('draftBlanks', () => {
  it('splits a draft into text and highlighted blanks', () => {
    expect(draftBlanks('Hi [Name], it fits [Playlist].')).toEqual([
      { text: 'Hi ', blank: false },
      { text: '[Name]', blank: true },
      { text: ', it fits ', blank: false },
      { text: '[Playlist]', blank: true },
      { text: '.', blank: false }
    ])
    expect(draftBlanks('No blanks here.')).toEqual([{ text: 'No blanks here.', blank: false }])
  })
})
