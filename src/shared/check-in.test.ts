import { describe, expect, it } from 'vitest'
import { CHECK_IN_KINDS, compareWithPast, deriveNumbers, fieldsFor, nextSingleSuggestion, type PastNumbers } from './check-in'

describe('derived numbers', () => {
  it('works out save rate, streams per listener and follower gain against the release-day baseline', () => {
    const derived = deriveNumbers(
      { spotifyStreams: 900, spotifyListeners: 400, spotifySaves: 80, spotifyFollowers: 260, soundcloudFollowers: 95 },
      { spotifyFollowers: 240, soundcloudFollowers: 100 }
    )

    expect(derived).toEqual({
      saveRate: 0.2,
      streamsPerListener: 2.25,
      followerGain: { spotify: 20, soundcloud: -5 },
      totalFollowerGain: 15
    })
  })

  it.each([
    ['no listeners typed in', { spotifyStreams: 900, spotifySaves: 80 }],
    ['zero listeners', { spotifyStreams: 900, spotifySaves: 80, spotifyListeners: 0 }],
    ['listeners blank', { spotifyStreams: 900, spotifySaves: 80, spotifyListeners: null }]
  ])('leaves the ratios blank with %s', (_, numbers) => {
    expect(deriveNumbers(numbers, null)).toMatchObject({ saveRate: null, streamsPerListener: null })
  })

  it('works out one ratio when only its own inputs are there', () => {
    expect(deriveNumbers({ spotifyListeners: 50, spotifySaves: 5 }, null)).toMatchObject({
      saveRate: 0.1,
      streamsPerListener: null
    })
  })

  it('counts follower gain only on platforms with both a baseline and a check-in number', () => {
    const derived = deriveNumbers(
      { spotifyFollowers: 130, tiktokFollowers: 400, instagramFollowers: null },
      { spotifyFollowers: 100, instagramFollowers: 50, soundcloudFollowers: 12 }
    )

    expect(derived.followerGain).toEqual({ spotify: 30 })
    expect(derived.totalFollowerGain).toBe(30)
  })

  it('has no follower gain without a baseline, or with a blank form', () => {
    expect(deriveNumbers({ spotifyFollowers: 130 }, null)).toMatchObject({ followerGain: {}, totalFollowerGain: null })
    expect(deriveNumbers({}, {})).toEqual({
      saveRate: null,
      streamsPerListener: null,
      followerGain: {},
      totalFollowerGain: null
    })
  })
})

describe('check-in forms', () => {
  it('asks only for follower counts and monthly listeners on release day', () => {
    expect(fieldsFor('baseline').map((f) => f.key)).toEqual([
      'spotifyFollowers',
      'spotifyMonthlyListeners',
      'soundcloudFollowers',
      'tiktokFollowers',
      'instagramFollowers',
      'youtubeSubscribers'
    ])
  })

  it('asks for release engagement only at R+28, and marks YouTube optional', () => {
    expect(fieldsFor('d7').some((f) => f.key === 'releaseEngagementPct')).toBe(false)
    expect(fieldsFor('d28').find((f) => f.key === 'releaseEngagementPct')).toMatchObject({ percent: true })
    expect(fieldsFor('d7').filter((f) => f.platform === 'youtube').every((f) => f.optional)).toBe(true)
  })

  it('says where to find every field', () => {
    for (const { id } of CHECK_IN_KINDS) {
      for (const f of fieldsFor(id)) expect(f.where.length, f.key).toBeGreaterThan(10)
    }
  })
})

describe('comparison with past releases and goal', () => {
  const past = (title: string, metrics: PastNumbers['metrics']): PastNumbers => ({
    title,
    releasedOn: '2026-01-01',
    metrics
  })

  it('does not grade a first release, but still shows its numbers', () => {
    const c = compareWithPast({ spotifyStreams: 900, saveRate: 0.2 }, [], 'streams')

    expect(c.graded).toBe(false)
    expect(c.note).toMatch(/first release/i)
    expect(c.rows.map((r) => [r.key, r.value, r.verdict])).toEqual([
      ['spotifyStreams', 900, null],
      ['saveRate', 0.2, null]
    ])
  })

  it('compares each number with the average of past releases', () => {
    const c = compareWithPast(
      { spotifyStreams: 1500, spotifySaves: 50, soundcloudPlays: 210 },
      [
        past('Older', { spotifyStreams: 800, spotifySaves: 100, soundcloudPlays: 200 }),
        past('Old', { spotifyStreams: 1200, spotifySaves: 60, soundcloudPlays: 200 })
      ],
      'grow-fans'
    )

    expect(c.graded).toBe(true)
    const row = (key: string) => c.rows.find((r) => r.key === key)
    expect(row('spotifyStreams')).toMatchObject({ pastAverage: 1000, pastBest: 1200, pastCount: 2, verdict: 'above' })
    expect(row('spotifySaves')).toMatchObject({ pastAverage: 80, verdict: 'below' })
    expect(row('soundcloudPlays')).toMatchObject({ pastAverage: 200, verdict: 'about' })
  })

  it('leaves a number ungraded when no past release has it, and skips numbers left blank', () => {
    const c = compareWithPast(
      { spotifyStreams: 1500, tiktokSoundUses: 12, spotifySaves: null },
      [past('Old', { spotifyStreams: 1000, spotifySaves: 70 })],
      'streams'
    )

    expect(c.rows.find((r) => r.key === 'tiktokSoundUses')).toMatchObject({ verdict: null, pastCount: 0 })
    expect(c.rows.some((r) => r.key === 'spotifySaves')).toBe(false)
  })

  it('puts the numbers that matter for the goal first and marks them', () => {
    const c = compareWithPast({ spotifyStreams: 1500, followerGain: 30, saveRate: 0.1 }, [], 'grow-fans')

    expect(c.goalName).toBe('Grow fans and followers')
    expect(c.rows.map((r) => [r.key, r.forGoal])).toEqual([
      ['followerGain', true],
      ['saveRate', true],
      ['spotifyStreams', false]
    ])
  })
})

describe('nextSingleSuggestion', () => {
  it.each([
    ['on R+7', '2027-01-22', '2027-02-19'],
    ['before R+7, counted from R+7', '2027-01-20', '2027-02-19'],
    ['a few days late, from today', '2027-01-25', '2027-02-26']
  ])('suggests the first Friday at least four weeks out, %s', (_name, today, expected) => {
    const s = nextSingleSuggestion('2027-01-15', today)
    expect(s.releaseDay).toBe(expected)
    expect(s.message).toContain('weeks out')
  })
})
