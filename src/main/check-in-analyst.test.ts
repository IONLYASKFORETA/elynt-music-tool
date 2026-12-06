import { describe, expect, it } from 'vitest'
import { compareWithPast, deriveNumbers, metricsOf, type CheckIn, type CheckInNumbers } from '../shared/check-in'
import { currentPlaybook } from '../shared/playbooks'
import { emptyProfile } from '../shared/profile'
import { applyProposals, PROPOSAL_KINDS } from '../shared/proposals'
import { buildPlan } from '../shared/release-plan'
import { proposeChanges, writeRetrospective, type AnalystContext } from './check-in-analyst'
import { ClaudeError, createFakeClaudeClient, type ClaudeJsonRequest } from './claude'

/** 15 January 2027 is a Friday; R+7 is 22 January. */
const releaseDay = '2027-01-15'
const playbook = currentPlaybook()
const profile = { ...emptyProfile(), artistName: 'Elynt', budgetPerRelease: 100 }
const plan = buildPlan(playbook, profile, { releaseDay })

function checkIn(kind: 'd7' | 'd28', numbers: CheckInNumbers): CheckIn {
  const derived = deriveNumbers(numbers, null)
  return {
    releaseId: 7,
    kind,
    numbers,
    derived,
    comparison: compareWithPast(metricsOf(numbers, derived), [], 'grow-fans'),
    proposals: [],
    nextSingle: null,
    retrospective: null,
    savedAt: '2027-01-22T10:00:00.000Z'
  }
}

function context(overrides: Partial<AnalystContext> = {}): AnalystContext {
  return {
    releaseId: 7,
    trackId: 3,
    trackTitle: 'Neon Rain',
    profile,
    plan,
    playbook,
    today: '2027-01-22',
    checkIn: checkIn('d7', { spotifyStreams: 900, spotifyListeners: 400, spotifySaves: 80, tiktokSoundUses: 37 }),
    earlier: [],
    ...overrides
  }
}

/** A raw proposal as Claude sends it: every field present, the unused ones blank. */
const raw = (fields: Record<string, unknown>) => ({
  title: 'A change',
  why: 'Because the numbers say so.',
  stepId: '',
  offset: 0,
  window: '',
  postsPerWeek: 0,
  amount: 0,
  on: '',
  ...fields
})

const fourKinds = [
  raw({ kind: 'add-step', title: 'Post twice more on TikTok', stepId: 'keep-posting', offset: 9 }),
  raw({ kind: 'move-step', title: 'Repost fan videos sooner', stepId: 'pitch-next-single', offset: 8 }),
  raw({ kind: 'change-cadence', title: 'Post 5 times a week', window: 'after', postsPerWeek: 5 }),
  raw({ kind: 'spend-held-budget', title: 'Boost the best clip', amount: 30, on: 'Boost the TikTok clip that is moving' })
]

describe('proposeChanges', () => {
  it('returns proposals in the shape the plan engine accepts', async () => {
    const claude = createFakeClaudeClient({ proposals: fourKinds })

    const proposals = await proposeChanges(context(), { claude })

    expect(proposals.map((p) => p.change)).toEqual([
      { kind: 'add-step', stepId: 'keep-posting', offset: 9 },
      { kind: 'move-step', stepId: 'pitch-next-single', offset: 8 },
      { kind: 'change-cadence', window: 'after', postsPerWeek: 5 },
      { kind: 'spend-held-budget', amount: 30, on: 'Boost the TikTok clip that is moving' }
    ])
    expect(proposals.map((p) => [p.id, p.status, p.decidedAt])).toEqual([
      ['p1', 'pending', null],
      ['p2', 'pending', null],
      ['p3', 'pending', null],
      ['p4', 'pending', null]
    ])
    expect(proposals[0]).toMatchObject({ title: 'Post twice more on TikTok', why: 'Because the numbers say so.' })
    expect(() => applyProposals(plan, playbook, proposals.map((p) => p.change), '2027-01-22')).not.toThrow()
  })

  it('asks the strongest tier, with the numbers, the plan left and the held-back budget', async () => {
    const claude = createFakeClaudeClient({ proposals: fourKinds })

    await proposeChanges(context(), { claude })

    const [call] = claude.calls as ClaudeJsonRequest[]
    expect(call).toMatchObject({ tool: 'release', tier: 'strongest', releaseId: 7, trackId: 3 })
    const schema = JSON.stringify(call!.schema)
    for (const kind of PROPOSAL_KINDS) expect(schema).toContain(kind)
    const text = `${call!.system}\n${String(call!.prompt)}`
    for (const fact of ['Neon Rain', 'Streams: 900', 'Save rate: 20%', 'Videos using the sound: 37', '$40', 'keep-posting', 'R+28']) {
      expect(text).toContain(fact)
    }
  })

  it('drops proposals the plan engine can’t apply, and any that suggest paying for placement', async () => {
    const claude = createFakeClaudeClient({
      proposals: [
        raw({ kind: 'add-step', stepId: 'buy-streams', offset: 9 }),
        raw({ kind: 'add-step', stepId: 'repost-fan-videos', offset: 2 }),
        raw({ kind: 'spend-held-budget', amount: 500, on: 'Ads' }),
        raw({ kind: 'spend-held-budget', amount: 20, on: 'Pay for playlist placement' }),
        raw({ kind: 'teleport', stepId: 'keep-posting', offset: 9 }),
        raw({ kind: 'add-step', stepId: 'curator-reviews', offset: 12, title: 'Pitch 5 more curators' })
      ]
    })

    const proposals = await proposeChanges(context(), { claude })

    expect(proposals.map((p) => [p.id, p.title])).toEqual([['p1', 'Pitch 5 more curators']])
  })

  it('asks again once when nothing it sent can be used, then gives up with no proposals', async () => {
    const claude = createFakeClaudeClient({ proposals: [raw({ kind: 'add-step', stepId: 'nope', offset: 9 })] })

    expect(await proposeChanges(context(), { claude })).toEqual([])
    expect(claude.calls).toHaveLength(2)
    expect(String(claude.calls[1]!.prompt)).toContain('nope')
  })

  it('passes Claude errors through', async () => {
    const claude = createFakeClaudeClient(new ClaudeError('offline', 'No internet'))
    await expect(proposeChanges(context(), { claude })).rejects.toMatchObject({ code: 'offline' })
  })
})

describe('writeRetrospective', () => {
  const d28 = context({
    today: '2027-02-12',
    checkIn: checkIn('d28', { spotifyStreams: 3000, spotifyListeners: 1500, releaseEngagementPct: 12 })
  })

  it('writes what worked, what didn’t and 2 or 3 things to try, on the strongest tier', async () => {
    const claude = createFakeClaudeClient({
      worked: ['The TikTok sound took off in week one.'],
      didnt: ['Curator reviews brought few saves.'],
      tryNext: ['Start teasers a week earlier.', 'Keep a boost ready for the clip that moves.', 'Pitch fewer, better-fitting curators.', 'A fourth idea.']
    })

    const retro = await writeRetrospective(d28, { claude })

    expect(retro).toEqual({
      worked: ['The TikTok sound took off in week one.'],
      didnt: ['Curator reviews brought few saves.'],
      tryNext: ['Start teasers a week earlier.', 'Keep a boost ready for the clip that moves.', 'Pitch fewer, better-fitting curators.']
    })
    const [call] = claude.calls as ClaudeJsonRequest[]
    expect(call).toMatchObject({ tool: 'release', tier: 'strongest', releaseId: 7 })
    expect(String(call!.prompt)).toContain('Release engagement %: 12')
  })

  it('tells Claude which R+7 proposals were accepted and rejected', async () => {
    const d7 = {
      ...checkIn('d7', {}),
      proposals: [
        { id: 'p1', title: 'Post 5 times a week', why: '', change: { kind: 'change-cadence' as const, window: 'after' as const, postsPerWeek: 5 }, status: 'accepted' as const, decidedAt: 'x' },
        { id: 'p2', title: 'Boost the clip', why: '', change: { kind: 'spend-held-budget' as const, amount: 20, on: 'Boost' }, status: 'rejected' as const, decidedAt: 'x' }
      ]
    }
    const claude = createFakeClaudeClient({ worked: ['a'], didnt: ['b'], tryNext: ['c', 'd'] })

    await writeRetrospective({ ...d28, earlier: [d7] }, { claude })

    const text = String(claude.calls[0]!.prompt)
    expect(text).toContain('Accepted: Post 5 times a week')
    expect(text).toContain('Rejected: Boost the clip')
  })

  it('writes it again when it breaks a rule, and fails after that', async () => {
    const bad = { worked: ['Paid playlist placements worked.'], didnt: ['x'], tryNext: ['y', 'z'] }
    const claude = createFakeClaudeClient(bad, { worked: ['ok'], didnt: ['x'], tryNext: ['only one'] }, bad)

    await expect(writeRetrospective(d28, { claude })).rejects.toMatchObject({ code: 'bad-output' })
    expect(claude.calls).toHaveLength(3)

    const fixed = createFakeClaudeClient(bad, { worked: ['ok'], didnt: ['x'], tryNext: ['y', 'z'] })
    expect(await writeRetrospective(d28, { claude: fixed })).toEqual({ worked: ['ok'], didnt: ['x'], tryNext: ['y', 'z'] })
  })
})
