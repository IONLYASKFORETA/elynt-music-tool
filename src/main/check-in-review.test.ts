import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCheckInReview } from './check-in-review'
import { createCheckInStore, type CheckInStore } from './check-ins'
import { ClaudeError, createFakeClaudeClient, type FakeReply } from './claude'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createDraftStore } from './drafts/store'
import { createProfileStore, type ProfileStore } from './profile'
import { createReleaseStore, type ReleaseStore } from './releases'
import { createTrackLibrary, type TrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let profile: ProfileStore
let tracks: TrackLibrary
/** The owner's day; tests move it along. */
let today = '2027-01-22'

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-check-in-review-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  profile = createProfileStore(db)
  profile.save({ ...profile.get(), artistName: 'Elynt', budgetPerRelease: 100 })
  tracks = createTrackLibrary(db)
  today = '2027-01-22'
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const now = () => new Date(`${today}T10:00:00Z`)
const releases = (): ReleaseStore => createReleaseStore(db, { tracks, profile, now, today: () => today })
const checkIns = (): CheckInStore => createCheckInStore(db, { profile, now })
const review = (...replies: FakeReply[]) => {
  const claude = createFakeClaudeClient(...replies)
  return { claude, review: createCheckInReview({ claude, releases: releases(), checkIns: checkIns(), profile, now, today: () => today }) }
}

function startRelease(title: string, releaseDay: string): number {
  const track = tracks.addFromMixdown(`D:\\Music\\${title}.wav`)
  const startedAt = new Date(Date.parse(`${releaseDay}T12:00:00Z`) - 42 * 86_400_000)
  const store = createReleaseStore(db, { tracks, profile, now: () => startedAt })
  return store.start({ trackId: track.id, releaseDay }).release.id
}

const raw = (fields: Record<string, unknown>) => ({
  title: 'A change',
  why: 'The sound is moving on TikTok.',
  stepId: '',
  offset: 0,
  window: '',
  postsPerWeek: 0,
  amount: 0,
  on: '',
  ...fields
})

const proposals = {
  proposals: [
    raw({ kind: 'add-step', title: 'Pitch 5 more curators', stepId: 'curator-reviews', offset: 10 }),
    raw({ kind: 'spend-held-budget', title: 'Boost the best clip', amount: 30, on: 'Boost the TikTok clip that is moving' })
  ]
}

const retro = { worked: ['The TikTok sound took off.'], didnt: ['Curators brought few saves.'], tryNext: ['Start teasers earlier.', 'Keep a boost ready.'] }

describe('R+7 proposals', () => {
  it('writes proposals for the saved R+7 check-in and saves them on it, with the next-single suggestion', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    checkIns().save(id, 'd7', { spotifyStreams: 900, spotifyListeners: 400 })

    const { checkIn, problem } = await review(proposals).review.propose(id)

    expect(problem).toBeNull()
    expect(checkIn.proposals.map((p) => [p.id, p.title, p.status])).toEqual([
      ['p1', 'Pitch 5 more curators', 'pending'],
      ['p2', 'Boost the best clip', 'pending']
    ])
    expect(checkIns().get(id, 'd7')).toEqual(checkIn)
    expect(checkIn.nextSingle?.releaseDay).toBe('2027-02-19')
  })

  it('accepting a proposal changes the plan and saves the choice', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    checkIns().save(id, 'd7', {})
    await review(proposals).review.propose(id)

    const added = review().review.decide(id, 'p1', 'accept')
    const boosted = review().review.decide(id, 'p2', 'accept')

    expect(added.release.plan.steps.find((s) => s.stepId === 'curator-reviews#10')).toMatchObject({ dueDate: '2027-01-25', status: 'open' })
    expect(boosted.checkIn.proposals.map((p) => [p.status, p.decidedAt])).toEqual([
      ['accepted', '2027-01-22T10:00:00.000Z'],
      ['accepted', '2027-01-22T10:00:00.000Z']
    ])
    // Read back fresh: the plan change and the choices were saved.
    const plan = releases().get(id)!.plan
    expect(plan.steps.some((s) => s.stepId === 'curator-reviews#10')).toBe(true)
    expect(plan.budget).toMatchObject({ heldBack: 10, boosts: [{ amount: 30, on: 'Boost the TikTok clip that is moving' }] })
    expect(checkIns().get(id, 'd7')!.proposals.every((p) => p.status === 'accepted')).toBe(true)
  })

  it('rejecting a proposal changes nothing in the plan, and the choice is saved', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    checkIns().save(id, 'd7', {})
    await review(proposals).review.propose(id)
    const before = releases().get(id)

    const { checkIn, release } = review().review.decide(id, 'p2', 'reject')

    expect(releases().get(id)).toEqual(before)
    expect(release.plan).toEqual(before!.plan)
    expect(checkIn.proposals.find((p) => p.id === 'p2')?.status).toBe('rejected')
    expect(() => review().review.decide(id, 'p2', 'accept')).toThrow(/already/)
  })

  it('writing proposals again replaces the pending ones and keeps the decided ones', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    checkIns().save(id, 'd7', {})
    await review(proposals).review.propose(id)
    review().review.decide(id, 'p1', 'reject')

    const { checkIn } = await review({ proposals: [raw({ kind: 'add-step', title: 'Repost fan videos', stepId: 'repost-fan-videos', offset: 9 })] }).review.propose(id)

    expect(checkIn.proposals.map((p) => [p.id, p.title, p.status])).toEqual([
      ['p1', 'Pitch 5 more curators', 'rejected'],
      ['p3', 'Repost fan videos', 'pending']
    ])
  })

  it('says it needs internet when offline, and keeps what was saved', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    checkIns().save(id, 'd7', {})

    const { checkIn, problem } = await review(new ClaudeError('offline', 'No internet')).review.propose(id)

    expect(problem?.code).toBe('offline')
    expect(checkIn.proposals).toEqual([])
  })

  it('needs the R+7 check-in saved first', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    await expect(review(proposals).review.propose(id)).rejects.toThrow(/R\+7 check-in/)
  })
})

describe('R+28 retrospective', () => {
  it('writes the retrospective, saves it on the release and closes the release', async () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    today = '2027-02-12'
    checkIns().save(id, 'd28', { spotifyStreams: 3000 })

    const { checkIn, problem } = await review(retro).review.retrospect(id)

    expect(problem).toBeNull()
    expect(checkIn.retrospective).toEqual(retro)
    expect(checkIns().get(id, 'd28')!.retrospective).toEqual(retro)
    expect(releases().get(id)!.release.status).toBe('closed')
    // Saving the numbers again keeps the retrospective.
    expect(checkIns().save(id, 'd28', { spotifyStreams: 3100 }).retrospective).toEqual(retro)
  })

  it('gives a new release plan’s coaching and drafts the latest retrospective as context', async () => {
    const first = startRelease('Neon Rain', '2027-01-15')
    today = '2027-02-12'
    checkIns().save(first, 'd28', {})
    await review(retro).review.retrospect(first)
    const older = startRelease('Old One', '2026-10-02')
    checkIns().save(older, 'd28', {})
    await review({ worked: ['old'], didnt: ['old'], tryNext: ['old a', 'old b'] }).review.retrospect(older)

    const next = startRelease('Second Wave', '2027-03-19')
    expect(checkIns().latestRetrospective(next)?.trackTitle).toBe('Neon Rain')

    const claude = createFakeClaudeClient((request) =>
      'schema' in request && JSON.stringify(request.schema).includes('"why"') ? { why: 'w', how: 'h' } : { options: ['a track.'] }
    )
    const drafts = createDraftStore(db, {
      claude,
      releases: releases(),
      profile,
      retrospective: (releaseId) => checkIns().latestRetrospective(releaseId)
    })
    await drafts.openStep(next, 'write-track-description')

    expect(claude.calls.length).toBeGreaterThan(1)
    for (const call of claude.calls) {
      expect(String(call.prompt)).toContain('Start teasers earlier.')
      expect(String(call.prompt)).not.toContain('old a')
    }
  })
})
