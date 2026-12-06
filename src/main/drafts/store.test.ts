import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ClaudeError, createFakeClaudeClient, type ClaudeJsonRequest, type ClaudeRequest } from '../claude'
import { NEEDS_INTERNET } from '../../shared/drafts'
import { emptyProfile, MAX_VOICE_EXAMPLES } from '../../shared/profile'
import { openSuiteDatabase, type SuiteDatabase } from '../db/database'
import { createProfileStore, type ProfileStore } from '../profile'
import { createReleaseStore, type ReleaseStore } from '../releases'
import { createTrackLibrary } from '../tracks'
import { createDraftStore } from './store'

let dir: string
let db: SuiteDatabase
let profile: ProfileStore
let releases: ReleaseStore
let releaseId: number
const now = () => new Date('2026-11-16T12:00:00.000Z')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-drafts-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  const tracks = createTrackLibrary(db)
  profile = createProfileStore(db)
  profile.save({ ...emptyProfile(), artistName: 'Elynt', voice: { ...emptyProfile().voice, neverSay: ['banger'] } })
  releases = createReleaseStore(db, { tracks, profile, now })
  const track = tracks.addFromMixdown('D:\\Music\\Neon Rain.wav')
  releaseId = releases.start({ trackId: track.id, releaseDay: '2027-01-15' }).release.id
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const isCoaching = (r: ClaudeRequest) => Boolean(((r as ClaudeJsonRequest).schema?.properties as Record<string, unknown>)?.why)
/** Whether a request writes (or rewrites) this kind, not merely mentions it. */
const asks = (r: ClaudeRequest, what: string) => new RegExp(`(write one|rewrite this) ${what}`).test(String(r.prompt).toLowerCase())

/** Answers coaching, track description and pitch requests; `texts` can be changed between calls. */
function fakeClaude(texts = { description: 'A track about the drive home.', pitch: 'Late-night melodic techno for the drive home.' }) {
  const claude = createFakeClaudeClient((r) => {
    if (isCoaching(r)) return { why: 'Tailored why.', how: 'Tailored how.' }
    if (asks(r, 'spotify pitch')) return { options: [texts.pitch] }
    return { options: [texts.description] }
  })
  return { claude, texts }
}

function store(claude = fakeClaude().claude) {
  return createDraftStore(db, { claude, releases, profile, now })
}

describe('opening a step', () => {
  it('writes the track description when its step is first opened, saves it, and reuses it after', async () => {
    const { claude } = fakeClaude()

    const opened = await store(claude).openStep(releaseId, 'write-track-description')

    expect(opened.problem).toBeNull()
    expect(opened.coaching).toEqual({ why: 'Tailored why.', how: 'Tailored how.' })
    expect(opened.drafts).toEqual([
      expect.objectContaining({
        releaseId,
        stepId: 'write-track-description',
        kind: 'track-description',
        option: 0,
        text: 'A track about the drive home.',
        used: false,
        edited: false,
        warnings: []
      })
    ])
    const calls = claude.calls.length

    const again = await store(claude).openStep(releaseId, 'write-track-description')
    expect(again).toEqual(opened)
    expect(claude.calls).toHaveLength(calls)
  })

  it('writes the track description first when the pitch step is opened before it, and builds the pitch on it', async () => {
    const { claude } = fakeClaude()

    const opened = await store(claude).openStep(releaseId, 'spotify-pitch')

    expect(opened.drafts.map((d) => [d.kind, d.text])).toEqual([['spotify-pitch', 'Late-night melodic techno for the drive home.']])
    const pitchCall = claude.calls.find((c) => !isCoaching(c) && asks(c, 'spotify pitch'))!
    expect(String(pitchCall.prompt)).toContain('A track about the drive home.')
    // The description was saved on its own step, so opening that step costs no new draft.
    const before = claude.calls.filter((c) => !isCoaching(c)).length
    const description = await store(claude).openStep(releaseId, 'write-track-description')
    expect(description.drafts.map((d) => d.text)).toEqual(['A track about the drive home.'])
    expect(claude.calls.filter((c) => !isCoaching(c))).toHaveLength(before)
  })

  it('shows the one pitch on every step that uses it', async () => {
    const s = store()
    const first = await s.openStep(releaseId, 'spotify-pitch')
    const deadline = await s.openStep(releaseId, 'spotify-pitch-deadline')
    expect(deadline.drafts.map((d) => d.id)).toEqual(first.drafts.map((d) => d.id))
  })

  it('only coaches a step without drafts', async () => {
    const { claude } = fakeClaude()
    const opened = await store(claude).openStep(releaseId, 'upload-distrokid')
    expect(opened.drafts).toEqual([])
    expect(claude.calls.every(isCoaching)).toBe(true)
  })

  it('offline, shows no drafts and a needs-internet note, saves nothing, and writes them once back online', async () => {
    let online = false
    const claude = createFakeClaudeClient((r) => {
      if (!online) throw new ClaudeError('offline', "Couldn't reach Claude.")
      return isCoaching(r) ? { why: 'w', how: 'h' } : { options: ['A track about the drive home.'] }
    })

    const offline = await store(claude).openStep(releaseId, 'write-track-description')
    expect(offline).toMatchObject({ drafts: [], coaching: null, problem: { code: 'offline', message: NEEDS_INTERNET } })

    online = true
    const back = await store(claude).openStep(releaseId, 'write-track-description')
    expect(back.problem).toBeNull()
    expect(back.drafts).toHaveLength(1)
    expect(back.coaching).toEqual({ why: 'w', how: 'h' })
  })

  it('says a key is needed when there is no Anthropic key', async () => {
    const claude = createFakeClaudeClient(new ClaudeError('no-key', 'Add your Anthropic API key in Settings to use this.'))
    const opened = await store(claude).openStep(releaseId, 'write-track-description')
    expect(opened.problem).toEqual({ code: 'no-key', message: 'Add your Anthropic API key in Settings to use this.' })
  })

  it('rejects a draft that keeps breaking a rule and saves nothing', async () => {
    const { claude } = fakeClaude({ description: 'A real banger.', pitch: 'x' })
    const opened = await store(claude).openStep(releaseId, 'write-track-description')
    expect(opened.drafts).toEqual([])
    expect(opened.problem).toMatchObject({ code: 'other', message: expect.stringMatching(/never-say.*banger/) })
  })

  it('refuses a step that is not in the plan', async () => {
    await expect(store().openStep(releaseId, 'no-such-step')).rejects.toThrow(/no-such-step/)
  })
})

describe('draft actions', () => {
  it('Regenerate writes the kind again and replaces it', async () => {
    const { claude, texts } = fakeClaude()
    const s = store(claude)
    const [first] = (await s.openStep(releaseId, 'write-track-description')).drafts

    texts.description = 'A second take on the drive home.'
    const again = await s.regenerate(releaseId, 'write-track-description', 'track-description')

    expect(again.drafts.map((d) => [d.text, d.edited])).toEqual([['A second take on the drive home.', false]])
    expect(again.drafts[0]!.id).not.toBe(first!.id)
  })

  it('Tweak rewrites a draft with the owner’s note on the fast tier', async () => {
    const { claude, texts } = fakeClaude()
    const s = store(claude)
    const [draft] = (await s.openStep(releaseId, 'write-track-description')).drafts

    texts.description = 'Shorter.'
    const tweaked = await s.tweak(releaseId, 'write-track-description', draft!.id, 'shorter')

    expect(tweaked.drafts.map((d) => d.text)).toEqual(['Shorter.'])
    const last = claude.calls.at(-1)!
    expect(last.tier).toBe('fast')
    expect(String(last.prompt)).toContain('shorter')
    expect(String(last.prompt)).toContain('A track about the drive home.')
  })

  it('a failed Regenerate keeps the old draft and says why', async () => {
    let fail = false
    const claude = createFakeClaudeClient((r) => {
      if (fail) throw new ClaudeError('offline', "Couldn't reach Claude.")
      return isCoaching(r) ? { why: 'w', how: 'h' } : { options: ['A track about the drive home.'] }
    })
    const s = store(claude)
    await s.openStep(releaseId, 'write-track-description')
    fail = true
    const again = await s.regenerate(releaseId, 'write-track-description', 'track-description')
    expect(again.drafts.map((d) => d.text)).toEqual(['A track about the drive home.'])
    expect(again.problem?.code).toBe('offline')
  })

  it('Edit saves the owner’s text, marks it edited and runs the rule check on it', async () => {
    const s = store()
    const [draft] = (await s.openStep(releaseId, 'write-track-description')).drafts

    const edited = s.edit(draft!.id, 'My own banger of a description.')

    expect(edited).toMatchObject({ text: 'My own banger of a description.', edited: true })
    expect(edited.warnings.map((w) => w.rule)).toEqual(['never-say'])
    expect((await s.openStep(releaseId, 'write-track-description')).drafts[0]).toEqual(edited)
  })

  it('Copy marks the draft used', async () => {
    const s = store()
    const [draft] = (await s.openStep(releaseId, 'write-track-description')).drafts
    expect(s.markUsed(draft!.id).used).toBe(true)
  })

  it('later drafts build on the edited track description', async () => {
    const { claude } = fakeClaude()
    const s = store(claude)
    const [draft] = (await s.openStep(releaseId, 'write-track-description')).drafts
    s.edit(draft!.id, 'My own words about the drive home.')

    await s.openStep(releaseId, 'spotify-pitch')

    const pitchCall = claude.calls.find((c) => !isCoaching(c) && asks(c, 'spotify pitch'))!
    expect(String(pitchCall.prompt)).toContain('My own words about the drive home.')
  })
})

/** Answers every kind with as many options as asked for, each passing the rule check. */
function anyKindClaude() {
  return createFakeClaudeClient((r) => {
    if (isCoaching(r)) return { why: 'w', how: 'h' }
    const count = Number(/exactly (\d+) string/.exec(String(r.prompt))?.[1] ?? 1)
    return { options: Array.from({ length: count }, (_, i) => `Hi [Name], option ${i + 1} #techno`) }
  })
}

describe('every draft kind on its step (R6)', () => {
  it('writes 3 caption and 3 hook options on a teaser step', async () => {
    const opened = await store(anyKindClaude()).openStep(releaseId, 'start-teasers')
    expect(opened.problem).toBeNull()
    expect(opened.drafts.map((d) => [d.kind, d.option])).toEqual([
      ['caption', 0],
      ['caption', 1],
      ['caption', 2],
      ['video-hook', 0],
      ['video-hook', 1],
      ['video-hook', 2]
    ])
  })

  it('writes both bios and the emails on their steps', async () => {
    const s = store(anyKindClaude())
    expect((await s.openStep(releaseId, 'refresh-profile')).drafts.map((d) => d.kind)).toEqual(['bio-short', 'bio-long'])
    expect((await s.openStep(releaseId, 'blog-emails')).drafts.map((d) => d.kind)).toEqual(['curator-email', 'blog-email'])
  })
})

describe('used drafts and voice learning (R6)', () => {
  it('ticking a step marks its drafts used', async () => {
    const s = store(anyKindClaude())
    await s.openStep(releaseId, 'labelradar-demo')
    const used = s.markStepUsed(releaseId, 'labelradar-demo')
    expect(used.map((d) => [d.kind, d.used])).toEqual([['labelradar-note', true]])
    expect((await s.openStep(releaseId, 'labelradar-demo')).drafts.every((d) => d.used)).toBe(true)
  })

  it('ticking a step marks only the edited option used when one was edited, and keeps a copied one', async () => {
    const s = store(anyKindClaude())
    const opened = await s.openStep(releaseId, 'start-teasers')
    const captions = opened.drafts.filter((d) => d.kind === 'caption')
    const hooks = opened.drafts.filter((d) => d.kind === 'video-hook')
    s.edit(captions[1]!.id, 'my own words #techno')
    s.markUsed(hooks[2]!.id)

    s.markStepUsed(releaseId, 'start-teasers')

    const after = (await s.openStep(releaseId, 'start-teasers')).drafts
    expect(after.filter((d) => d.used).map((d) => [d.kind, d.option])).toEqual([
      ['caption', 1],
      ['video-hook', 2]
    ])
  })

  it('an edited draft that gets copied becomes a voice example, once', async () => {
    const s = store(anyKindClaude())
    const [draft] = (await s.openStep(releaseId, 'labelradar-demo')).drafts
    s.edit(draft!.id, 'My own LabelRadar note.')

    s.markUsed(draft!.id)
    s.markUsed(draft!.id)

    expect(profile.get().voice.examples).toEqual(['My own LabelRadar note.'])
  })

  it('an unedited draft that gets used is not a voice example', async () => {
    const s = store(anyKindClaude())
    const [draft] = (await s.openStep(releaseId, 'labelradar-demo')).drafts
    s.markUsed(draft!.id)
    s.markStepUsed(releaseId, 'labelradar-demo')
    expect(profile.get().voice.examples).toEqual([])
  })

  it('an edited draft used by ticking its step, or edited after copying, becomes a voice example', async () => {
    const s = store(anyKindClaude())
    const [short, long] = (await s.openStep(releaseId, 'refresh-profile')).drafts
    s.edit(short!.id, 'Elynt makes melodic techno.')
    s.markStepUsed(releaseId, 'refresh-profile')
    s.edit(long!.id, 'Elynt makes melodic techno for late drives.')

    expect(profile.get().voice.examples).toEqual(['Elynt makes melodic techno.', 'Elynt makes melodic techno for late drives.'])
  })

  it('when the examples are full, the oldest learned one goes and the owner’s first five stay', async () => {
    const own = Array.from({ length: MAX_VOICE_EXAMPLES }, (_, i) => `example ${i}`)
    profile.save({ ...profile.get(), voice: { ...profile.get().voice, examples: own } })
    const s = store(anyKindClaude())
    const [draft] = (await s.openStep(releaseId, 'labelradar-demo')).drafts
    s.edit(draft!.id, 'Learned.')
    s.markUsed(draft!.id)

    const examples = profile.get().voice.examples
    expect(examples).toHaveLength(MAX_VOICE_EXAMPLES)
    expect(examples.slice(0, 5)).toEqual(own.slice(0, 5))
    expect(examples).not.toContain('example 5')
    expect(examples.at(-1)).toBe('Learned.')
  })
})
