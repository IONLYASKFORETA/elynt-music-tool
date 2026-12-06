import { describe, expect, it } from 'vitest'
import { ClaudeError, createFakeClaudeClient, type ClaudeJsonRequest } from '../claude'
import { DRAFT_SPECS } from '../../shared/drafts'
import type { DraftKind } from '../../shared/playbook'
import { currentPlaybook } from '../../shared/playbooks'
import { emptyProfile, type ArtistProfile } from '../../shared/profile'
import { coachStep, writeDraft, type DraftContext } from './writer'

const profile: ArtistProfile = {
  ...emptyProfile(),
  artistName: 'Elynt',
  subgenres: { main: 'melodic-techno', others: [] },
  audience: { followers: { spotify: 1200 }, spotifyMonthlyListeners: 340 },
  voice: { examples: ['late night drive energy. out friday.'], tone: 'chill', emoji: 'none', caps: 'lowercase', neverSay: ['banger'] }
}

const step = (id: string) => currentPlaybook().steps.find((s) => s.id === id)!

function context(overrides: Partial<DraftContext> = {}): DraftContext {
  return {
    releaseId: 7,
    trackId: 3,
    profile,
    trackTitle: 'Neon Rain',
    analysis: null,
    subgenre: null,
    releaseDay: '2027-01-15',
    step: step('write-track-description'),
    trackDescription: null,
    ...overrides
  }
}

const reply = (...options: string[]) => ({ options })
const prompt = (request: { prompt: unknown; system?: string }) => `${request.system ?? ''}\n${String(request.prompt)}`

describe('writeDraft', () => {
  it('writes the track description through the shared Claude client, in the artist’s voice', async () => {
    const claude = createFakeClaudeClient(reply('a slow-burning melodic techno track about the drive home.'))

    const drafts = await writeDraft('track-description', context(), { claude })

    expect(drafts).toEqual(['a slow-burning melodic techno track about the drive home.'])
    const [call] = claude.calls as ClaudeJsonRequest[]
    expect(call).toMatchObject({ tool: 'release', tier: 'strongest', releaseId: 7, trackId: 3 })
    expect(call!.schema).toBeDefined()
    const text = prompt(call!)
    for (const fact of ['Elynt', 'Neon Rain', 'late night drive energy', 'banger', 'all lowercase', '400']) {
      expect(text).toContain(fact)
    }
  })

  it('builds the Spotify pitch on the track description', async () => {
    const claude = createFakeClaudeClient(reply('For fans of late-night melodic techno.'))
    const pitch = await writeDraft(
      'spotify-pitch',
      context({ step: step('spotify-pitch'), trackDescription: 'A track about the drive home.' }),
      { claude }
    )
    expect(pitch).toEqual(['For fans of late-night melodic techno.'])
    expect(prompt(claude.calls[0]!)).toContain('A track about the drive home.')
  })

  it('regenerates a draft that breaks a rule, telling Claude what was wrong', async () => {
    const claude = createFakeClaudeClient(reply('A real banger. Already at 50,000 streams.'), reply('A track for the drive home.'))

    const drafts = await writeDraft('track-description', context(), { claude })

    expect(drafts).toEqual(['A track for the drive home.'])
    expect(claude.calls).toHaveLength(2)
    const retry = prompt(claude.calls[1]!)
    expect(retry).toContain('banger')
    expect(retry).toContain('50,000 streams')
  })

  it('rejects the draft when every attempt breaks a rule', async () => {
    const claude = createFakeClaudeClient(reply('Happy to pay for playlist placement.'))

    await expect(writeDraft('spotify-pitch', context({ step: step('spotify-pitch') }), { claude })).rejects.toMatchObject({
      code: 'bad-output',
      message: expect.stringMatching(/paying for placement/)
    })
    expect(claude.calls).toHaveLength(3)
  })

  it('rejects a reply with the wrong number of options as a broken attempt', async () => {
    const claude = createFakeClaudeClient(reply('one', 'two'), reply('Just one.'))
    expect(await writeDraft('track-description', context(), { claude })).toEqual(['Just one.'])
  })

  it('tweaks a draft on the fast tier with the owner’s note', async () => {
    const claude = createFakeClaudeClient(reply('Shorter now.'))

    const drafts = await writeDraft('track-description', context(), {
      claude,
      tweak: { text: 'A long description of the drive home.', note: 'shorter' }
    })

    expect(drafts).toEqual(['Shorter now.'])
    expect(claude.calls[0]!.tier).toBe('fast')
    const text = prompt(claude.calls[0]!)
    expect(text).toContain('A long description of the drive home.')
    expect(text).toContain('shorter')
  })

  it('passes Claude errors through, so offline shows as offline', async () => {
    const claude = createFakeClaudeClient(new ClaudeError('offline', 'No internet'))
    await expect(writeDraft('track-description', context(), { claude })).rejects.toMatchObject({ code: 'offline' })
  })

})

describe('writeDraft for every kind (R6)', () => {
  const email = 'Hi [Name],\n\n"Neon Rain" is out January 15 and I think it fits [Playlist].\n\nThanks, Elynt'
  /** For each kind: the step that uses it, a reply that breaks that kind's rule check, and one that passes. */
  const cases: Record<DraftKind, { stepId: string; bad: string; good: string; broken: RegExp }> = {
    'track-description': { stepId: 'write-track-description', bad: 'An absolute banger.', good: 'A track about the drive home.', broken: /banger/ },
    'spotify-pitch': { stepId: 'spotify-pitch', bad: 'This EP is for the night.', good: 'Melodic techno for the drive home.', broken: /one song/ },
    caption: { stepId: 'share-hyperfollow', bad: 'out friday, pre-save now', good: 'out friday #melodictechno', broken: /hashtags/ },
    'video-hook': { stepId: 'start-teasers', bad: 'a'.repeat(201), good: 'Headlights on a wet road, text: "4am drive".', broken: /200/ },
    'curator-email': { stepId: 'curator-reviews', bad: 'Hi Sarah, it fits your playlist.', good: email, broken: /\[Name\]/ },
    'blog-email': { stepId: 'blog-emails', bad: 'Hello, it fits your blog.', good: email, broken: /\[Name\]/ },
    'dj-promo-email': { stepId: 'dj-promo-pool', bad: 'Hey [Name], supported by Tiësto.', good: email, broken: /supported by/ },
    'labelradar-note': { stepId: 'labelradar-demo', bad: 'Happy to pay for playlist placement.', good: 'A melodic techno single.', broken: /paying for placement/ },
    'bio-short': { stepId: 'refresh-profile', bad: 'Elynt has 90,000 monthly listeners.', good: 'Elynt makes melodic techno.', broken: /90,000/ },
    'bio-long': { stepId: 'refresh-profile', bad: 'a'.repeat(1501), good: 'Elynt makes melodic techno for late drives.', broken: /1500/ }
  }

  for (const [kind, c] of Object.entries(cases) as [DraftKind, (typeof cases)[DraftKind]][]) {
    it(`writes a ${kind}, rewriting one that breaks its rule check`, async () => {
      const count = DRAFT_SPECS[kind].options
      const claude = createFakeClaudeClient(reply(...Array(count).fill(c.bad)), reply(...Array(count).fill(c.good)))

      const drafts = await writeDraft(kind, context({ step: step(c.stepId), trackDescription: 'A track about the drive home.' }), { claude })

      expect(drafts).toEqual(Array(count).fill(c.good))
      expect(claude.calls).toHaveLength(2)
      expect(claude.calls[0]).toMatchObject({ tool: 'release', tier: DRAFT_SPECS[kind].tier, releaseId: 7 })
      expect(prompt(claude.calls[1]!)).toMatch(c.broken)
    })
  }

  it('writes captions and hooks as 3 options on the fast tier', async () => {
    const claude = createFakeClaudeClient(reply('one #techno', 'two #techno', 'three #techno'))
    const drafts = await writeDraft('caption', context({ step: step('start-teasers') }), { claude })
    expect(drafts).toEqual(['one #techno', 'two #techno', 'three #techno'])
    expect(claude.calls[0]!.tier).toBe('fast')
    expect(prompt(claude.calls[0]!)).toMatch(/exactly 3 strings/)
  })

  it('asks emails to leave names and outlets as blanks', async () => {
    const claude = createFakeClaudeClient(reply(email))
    await writeDraft('curator-email', context({ step: step('curator-reviews') }), { claude })
    expect(prompt(claude.calls[0]!)).toContain('[Name]')
  })
})

describe('coachStep', () => {
  it('tailors Why and How to the artist and track on the strongest tier', async () => {
    const claude = createFakeClaudeClient({ why: 'For your 340 listeners, this matters.', how: 'Open Spotify for Artists.' })

    const coaching = await coachStep(context({ step: step('spotify-pitch') }), { claude })

    expect(coaching).toEqual({ why: 'For your 340 listeners, this matters.', how: 'Open Spotify for Artists.' })
    expect(claude.calls[0]).toMatchObject({ tool: 'release', tier: 'strongest', releaseId: 7 })
    const text = prompt(claude.calls[0]!)
    expect(text).toContain(step('spotify-pitch').why)
    expect(text).toContain(step('spotify-pitch').how)
  })

  it('falls back to the fixed text (null) when the coaching keeps breaking a rule', async () => {
    const claude = createFakeClaudeClient({ why: 'Buy streams to get noticed.', how: 'Pay for playlist placement.' })
    expect(await coachStep(context(), { claude })).toBeNull()
  })
})
