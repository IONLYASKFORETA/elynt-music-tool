import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emptyPastRelease, emptyProfile } from '../shared/profile'
import { createCheckInStore } from './check-ins'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createProfileStore, type ProfileStore } from './profile'
import { createReleaseStore } from './releases'
import { createTrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let profile: ProfileStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-check-ins-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  profile = createProfileStore(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function startRelease(title: string, releaseDay: string): number {
  const tracks = createTrackLibrary(db)
  const track = tracks.addFromMixdown(`D:\\Music\\${title}.wav`)
  // Each release is started six weeks before its release day, as the owner would.
  const startedAt = new Date(Date.parse(`${releaseDay}T12:00:00Z`) - 42 * 86_400_000)
  const releases = createReleaseStore(db, { tracks, profile, now: () => startedAt })
  return releases.start({ trackId: track.id, releaseDay }).release.id
}

const store = () => createCheckInStore(db, { profile, now: () => new Date('2027-01-22T10:00:00Z') })

describe('saving check-ins', () => {
  it('saves a check-in with blank fields as nulls, and reads it back', () => {
    const id = startRelease('Neon Rain', '2027-01-15')

    const saved = store().save(id, 'd7', { spotifyStreams: 900, spotifyListeners: 400, spotifySaves: null })

    expect(saved).toMatchObject({ releaseId: id, kind: 'd7', savedAt: '2027-01-22T10:00:00.000Z', retrospective: null })
    expect(saved.numbers.spotifyStreams).toBe(900)
    expect(saved.numbers.spotifySaves).toBeNull()
    expect(saved.numbers.tiktokSoundUses).toBeNull()
    expect(saved.derived).toMatchObject({ saveRate: null, streamsPerListener: 2.25 })
    expect(store().get(id, 'd7')).toEqual(saved)
    expect(store().get(id, 'd28')).toBeNull()
  })

  it('replaces a check-in saved again, keeping one row per kind', () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    store().save(id, 'd7', { spotifyStreams: 900 })

    store().save(id, 'd7', { spotifyStreams: 950 })

    expect(store().list(id).map((c) => [c.kind, c.numbers.spotifyStreams])).toEqual([['d7', 950]])
  })

  it('refuses numbers that are not whole counts, and a percentage over 100', () => {
    const id = startRelease('Neon Rain', '2027-01-15')

    expect(() => store().save(id, 'd7', { spotifyStreams: -1 })).toThrow(/Spotify streams must be a whole number/)
    expect(() => store().save(id, 'd7', { spotifySaves: 2.5 })).toThrow(/whole number/)
    expect(() => store().save(id, 'd28', { releaseEngagementPct: 140 })).toThrow(/0 to 100/)
    expect(store().save(id, 'd28', { releaseEngagementPct: 12.5 }).numbers.releaseEngagementPct).toBe(12.5)
  })

  it('ignores fields the check-in does not ask for', () => {
    const id = startRelease('Neon Rain', '2027-01-15')

    const saved = store().save(id, 'baseline', { spotifyFollowers: 240, spotifyStreams: 900 })

    expect(saved.numbers).not.toHaveProperty('spotifyStreams')
  })

  it('refuses an unknown release', () => {
    expect(() => store().save(999, 'd7', {})).toThrow(/No release/)
  })
})

describe('follower gain against the release-day baseline', () => {
  it('works out gain from the baseline, and catches up when the baseline is typed in later', () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    store().save(id, 'd7', { spotifyFollowers: 260, tiktokFollowers: 90 })
    expect(store().get(id, 'd7')?.derived.totalFollowerGain).toBeNull()

    store().save(id, 'baseline', { spotifyFollowers: 240, tiktokFollowers: null })

    expect(store().get(id, 'd7')?.derived).toMatchObject({ followerGain: { spotify: 20 }, totalFollowerGain: 20 })
  })
})

describe('the artist profile', () => {
  it('takes follower counts and monthly listeners from a check-in, leaving blanks alone', () => {
    profile.save({ ...emptyProfile(), audience: { followers: { spotify: 100, instagram: 50 }, spotifyMonthlyListeners: 300 } })
    const id = startRelease('Neon Rain', '2027-01-15')

    store().save(id, 'baseline', { spotifyFollowers: 240, soundcloudFollowers: 80, spotifyMonthlyListeners: 1200 })

    expect(profile.get().audience).toEqual({
      followers: { spotify: 240, instagram: 50, soundcloud: 80 },
      spotifyMonthlyListeners: 1200
    })
  })

  it('does not overwrite newer counts when an earlier check-in is corrected', () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    store().save(id, 'd7', { spotifyFollowers: 260 })

    store().save(id, 'baseline', { spotifyFollowers: 240, tiktokFollowers: 70 })

    expect(profile.get().audience.followers).toEqual({ spotify: 260, tiktok: 70 })
  })
})

describe('comparison with past releases', () => {
  it('does not grade the first release', () => {
    const id = startRelease('Neon Rain', '2027-01-15')

    const saved = store().save(id, 'd7', { spotifyStreams: 900 })

    expect(saved.comparison).toMatchObject({ graded: false })
    expect(saved.comparison?.rows[0]).toMatchObject({ key: 'spotifyStreams', verdict: null })
  })

  it('has no comparison for the release-day baseline', () => {
    const id = startRelease('Neon Rain', '2027-01-15')
    expect(store().save(id, 'baseline', { spotifyFollowers: 10 }).comparison).toBeNull()
  })

  it('compares R+7 with earlier releases at R+7 only', () => {
    const first = startRelease('Old One', '2026-10-02')
    store().save(first, 'd7', { spotifyStreams: 1000 })
    store().save(first, 'd28', { spotifyStreams: 5000 })
    const later = startRelease('Not Yet', '2027-03-05')
    store().save(later, 'd7', { spotifyStreams: 9999 })
    const id = startRelease('Neon Rain', '2027-01-15')

    const c = store().save(id, 'd7', { spotifyStreams: 1500 }).comparison

    expect(c?.graded).toBe(true)
    expect(c?.rows.find((r) => r.key === 'spotifyStreams')).toMatchObject({ pastAverage: 1000, pastCount: 1, verdict: 'above' })
  })

  it('compares R+28 with past singles from the profile too, using the release goal', () => {
    profile.save({
      ...emptyProfile(),
      defaultGoal: 'streams',
      pastReleases: [{ ...emptyPastRelease(), title: 'Old Single', releasedOn: '2026-05-01', spotifyStreams: 2000 }]
    })
    const id = startRelease('Neon Rain', '2027-01-15')

    const c = store().save(id, 'd28', { spotifyStreams: 1500 }).comparison

    expect(c).toMatchObject({ graded: true, goal: 'streams' })
    expect(c?.rows[0]).toMatchObject({ key: 'spotifyStreams', forGoal: true, pastAverage: 2000, verdict: 'below' })
  })
})
