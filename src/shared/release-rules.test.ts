import { describe, expect, it } from 'vitest'
import type { Eligibility, PlaybookStep } from './playbook'
import { currentPlaybook } from './playbooks'
import { emptyProfile, type ArtistProfile } from './profile'
import {
  buildPlan,
  checkReleaseDay,
  DEFAULT_CADENCE,
  isPostingStep,
  rebuildPostingDays,
  splitBudget,
  stepBudget,
  type Cadence,
  type NewRelease,
  type ReleasePlan
} from './release-plan'

/** Table-driven tests for the plan engine's rules (#62). R1's basics are in release-plan.test.ts. */

// 2026-11-16 is a Monday. The first Friday at least 21 days away is 2026-12-11.
const today = '2026-11-16'

function step(id: string, changes: Partial<PlaybookStep> = {}): PlaybookStep {
  return {
    id,
    phase: 'setup',
    lane: 'distribution',
    when: { offset: -28 },
    hardDeadline: false,
    tag: 'thumb',
    title: `Step ${id}`,
    what: `What ${id}`,
    why: `Why ${id}`,
    how: `How ${id}`,
    eligibility: {},
    draftKinds: [],
    dependsOn: [],
    ...changes
  }
}

const ids = (plan: ReleasePlan) => plan.steps.map((s) => s.stepId)
const byId = (plan: ReleasePlan, id: string) => plan.steps.find((s) => s.stepId === id)

describe('checkReleaseDay: the Friday and short-notice rules', () => {
  it.each([
    // release day, expected warnings as [kind, suggested day]
    ['2027-01-15', []], // a Friday 60 days away
    ['2026-12-11', []], // a Friday 25 days away
    ['2027-01-13', [['not-friday', '2027-01-15']]], // Wednesday: the nearest Friday is two days later
    ['2027-01-16', [['not-friday', '2027-01-15']]], // Saturday: the nearest Friday is the day before
    ['2026-12-07', [['not-friday', '2026-12-11']]], // Monday 21 days away: never suggests a Friday that loses the pitch
    ['2026-12-04', [['short-notice', '2026-12-11']]], // a Friday 18 days away
    ['2026-11-20', [['short-notice', '2026-12-11']]], // a Friday 4 days away
    [
      '2026-11-25',
      [
        ['not-friday', '2026-11-27'],
        ['short-notice', '2026-12-11']
      ]
    ] // a Wednesday 9 days away
  ] as const)('%s', (releaseDay, expected) => {
    expect(checkReleaseDay(releaseDay, today).map((w) => [w.kind, w.suggestedDay])).toEqual(expected)
  })

  it('says the Spotify pitch is lost at short notice', () => {
    const warning = checkReleaseDay('2026-12-04', today)[0]!

    expect(warning.message).toMatch(/18 days away/)
    expect(warning.message).toMatch(/Spotify editorial pitch/)
  })
})

describe('buildPlan: release-day warnings', () => {
  it.each([
    ['a Friday with notice', '2027-01-15', []],
    ['a Wednesday', '2027-01-13', ['not-friday']],
    ['a Friday 18 days away', '2026-12-04', ['short-notice']]
  ])('warns for %s', (_name, releaseDay, kinds) => {
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay, today })

    expect(plan.warnings.map((w) => w.kind)).toEqual(kinds)
    expect(plan.compressed).toBe(false)
  })

  it('checks nothing when it is not told what day it is', () => {
    expect(buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-13' }).warnings).toEqual([])
  })
})

describe('buildPlan: a compressed plan at short notice', () => {
  // Friday 2026-12-04 is 18 days after Monday 2026-11-16.
  const full = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2026-12-04', today })
  const compressed = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2026-12-04', today, compress: true })

  it('drops the pitch-dependent steps and the hard deadline already passed', () => {
    expect(compressed.compressed).toBe(true)
    expect(compressed.warnings.map((w) => w.kind)).toEqual(['short-notice'])
    for (const id of ['spotify-pitch', 'spotify-pitch-deadline', 'distrokid-deadline']) {
      expect(ids(full)).toContain(id)
      expect(ids(compressed)).not.toContain(id)
    }
  })

  it('pulls the steps still possible but already overdue to today, and keeps the rest on their days', () => {
    expect(byId(compressed, 'finish-master')).toMatchObject({ dueDate: today, offset: -18 })
    expect(byId(compressed, 'upload-distrokid')).toMatchObject({ dueDate: today, offset: -18 })
    expect(byId(compressed, 'start-teasers')).toMatchObject({ dueDate: '2026-11-20', offset: -14 })
    expect(byId(compressed, 'release-day-posts')).toMatchObject({ dueDate: '2026-12-04', offset: 0 })
    expect(compressed.steps.every((s) => s.dueDate >= today)).toBe(true)
    expect([...compressed.steps.map((s) => s.dueDate)].sort()).toEqual(compressed.steps.map((s) => s.dueDate))
  })

  it('also drops the steps that depend on a dropped one', () => {
    const plan = buildPlan(
      {
        version: 1,
        steps: [
          step('pitch', { draftKinds: ['spotify-pitch'], when: { offset: -10 }, phase: 'pre-release' }),
          step('follow-up', { dependsOn: ['pitch'], when: { offset: -5 }, phase: 'pre-release' }),
          step('after-follow-up', { dependsOn: ['follow-up'], when: { offset: 3 }, phase: 'post-release' }),
          step('unrelated', { when: { offset: 3 }, phase: 'post-release' })
        ]
      },
      emptyProfile(),
      { releaseDay: '2026-12-04', today, compress: true }
    )

    expect(ids(plan)).toEqual(['unrelated'])
  })

  it('compresses nothing when the release has enough notice', () => {
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15', today, compress: true })

    expect(plan.compressed).toBe(false)
    expect(ids(plan)).toContain('spotify-pitch')
  })
})

describe('splitBudget: about $50 for curator reviews, $10 for a DJ pool, the rest held back', () => {
  it.each([
    // total, curator reviews, DJ pool, held back
    [100, 50, 10, 40],
    [60, 50, 10, 0],
    [75.5, 50, 10, 15.5],
    [30, 25, 5, 0],
    [0, 0, 0, 0]
  ])('$%d', (total, curatorReviews, djPool, heldBack) => {
    expect(splitBudget(total)).toEqual({ total, curatorReviews, djPool, heldBack })
  })
})

describe('buildPlan: budget and per-release overrides', () => {
  const profile: ArtistProfile = {
    ...emptyProfile(),
    budgetPerRelease: 100,
    subgenres: { main: 'melodic-techno', others: [] },
    defaultGoal: 'streams'
  }

  it('uses the profile, and puts the split on the outreach steps', () => {
    const plan = buildPlan(currentPlaybook(), profile, { releaseDay: '2027-01-15' })

    expect(plan.budget).toEqual({ total: 100, curatorReviews: 50, djPool: 10, heldBack: 40 })
    expect(plan.subgenre).toBe('melodic-techno')
    expect(plan.goal).toBe('streams')
    expect(stepBudget(plan, 'curator-reviews')).toBe(50)
    expect(stepBudget(plan, 'dj-promo-pool')).toBe(10)
    expect(stepBudget(plan, 'blog-emails')).toBeNull()
  })

  it('lets the release override subgenre, budget and goal', () => {
    const plan = buildPlan(currentPlaybook(), profile, {
      releaseDay: '2027-01-15',
      overrides: { subgenre: 'drum-and-bass', budget: 30, goal: 'dj-support' }
    })

    expect(plan.budget).toEqual({ total: 30, curatorReviews: 25, djPool: 5, heldBack: 0 })
    expect(plan.subgenre).toBe('drum-and-bass')
    expect(plan.goal).toBe('dj-support')
  })

  it('treats a profile with no budget as $0 and no goal as the default goal', () => {
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' })

    expect(plan.budget.total).toBe(0)
    expect(plan.subgenre).toBeNull()
    expect(plan.goal).toBe('grow-fans')
  })
})

describe('buildPlan: eligibility', () => {
  const profileWith = (changes: Partial<ArtistProfile>): ArtistProfile => ({ ...emptyProfile(), ...changes })
  const audience = (listeners: number | null, streams?: number) => ({
    followers: {},
    spotifyMonthlyListeners: listeners,
    ...(streams === undefined ? {} : { spotifyStreamsLast28Days: streams })
  })
  const scPlan = (soundcloudPlan: 'free' | 'artist') => ({ setupCheck: { ...emptyProfile().setupCheck, soundcloudPlan } })

  it.each<[string, Eligibility, Partial<ArtistProfile>, NewRelease['overrides'], boolean]>([
    ['no conditions', {}, {}, undefined, true],
    ['listeners: not filled in', { minSpotifyMonthlyListeners: 5000 }, {}, undefined, false],
    ['listeners: below', { minSpotifyMonthlyListeners: 5000 }, { audience: audience(4999) }, undefined, false],
    ['listeners: at the threshold', { minSpotifyMonthlyListeners: 5000 }, { audience: audience(5000) }, undefined, true],
    ['streams: not filled in', { minStreamsLast28Days: 1000 }, { audience: audience(9000) }, undefined, false],
    ['streams: below', { minStreamsLast28Days: 1000 }, { audience: audience(null, 999) }, undefined, false],
    ['streams: at the threshold', { minStreamsLast28Days: 1000 }, { audience: audience(null, 1000) }, undefined, true],
    ['platforms: none picked yet', { platforms: ['soundcloud'] }, {}, undefined, true],
    ['platforms: not used', { platforms: ['soundcloud'] }, { platforms: ['tiktok'] }, undefined, false],
    ['platforms: used', { platforms: ['soundcloud'] }, { platforms: ['tiktok', 'soundcloud'] }, undefined, true],
    ['SoundCloud plan: not answered', { soundcloudPlans: ['artist-pro'] }, {}, undefined, true],
    ['SoundCloud plan: another plan', { soundcloudPlans: ['artist', 'artist-pro'] }, scPlan('free'), undefined, false],
    ['SoundCloud plan: one of them', { soundcloudPlans: ['artist', 'artist-pro'] }, scPlan('artist'), undefined, true],
    ['budget: not filled in', { minBudget: 20 }, {}, undefined, false],
    ['budget: profile too low', { minBudget: 20 }, { budgetPerRelease: 10 }, undefined, false],
    ['budget: release override wins', { minBudget: 20 }, { budgetPerRelease: 10 }, { budget: 25 }, true],
    ['EPs and albums only', { notForSingles: true }, { audience: audience(1_000_000) }, undefined, false]
  ])('%s', (_name, eligibility, profile, overrides, shown) => {
    const plan = buildPlan({ version: 1, steps: [step('gated', { eligibility })] }, profileWith(profile), {
      releaseDay: '2027-01-15',
      overrides
    })

    expect(ids(plan)).toEqual(shown ? ['gated'] : [])
  })

  it('hides Countdown Page, Marquee and Showcase from a new artist, and shows Marquee and Showcase once they qualify', () => {
    const fresh = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' })
    const grown = buildPlan(currentPlaybook(), profileWith({ audience: audience(5200, 1400) }), {
      releaseDay: '2027-01-15'
    })

    for (const id of ['countdown-page', 'marquee', 'showcase']) expect(ids(fresh)).not.toContain(id)
    expect(ids(grown)).toEqual(expect.arrayContaining(['marquee', 'showcase']))
    expect(ids(grown)).not.toContain('countdown-page')
  })

  it('never suggests paying for playlist placement or streams', () => {
    for (const s of currentPlaybook().steps) {
      expect(`${s.title} ${s.what} ${s.how}`).not.toMatch(/guaranteed (streams|placement)|buy (streams|placements?)/i)
    }
  })

  it('sends pre-saves through HyperFollow', () => {
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' })

    expect(byId(plan, 'share-hyperfollow')).toBeDefined()
  })
})

describe('buildPlan: posting cadence', () => {
  const postingDays = (plan: ReleasePlan) => plan.steps.filter((s) => isPostingStep(s.stepId))

  it('expands the default cadence: 3 a week from R−14, daily from R−7 to R+7, 3 a week until R+28', () => {
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' })

    expect(plan.cadence).toEqual(DEFAULT_CADENCE)
    expect(postingDays(plan).map((s) => s.offset)).toEqual([
      -14, -12, -10, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 17, 19, 22, 24, 26
    ])
    expect(byId(plan, 'start-teasers')).toMatchObject({ offset: -14, dueDate: '2027-01-01' })
    expect(byId(plan, 'start-teasers#-12')).toMatchObject({ dueDate: '2027-01-03', step: { id: 'start-teasers' } })
    expect(byId(plan, 'daily-teasers#-3')).toMatchObject({ phase: 'pre-release', step: { id: 'daily-teasers' } })
    expect(byId(plan, 'release-day-posts')).toMatchObject({ offset: 0 })
    expect(byId(plan, 'keep-posting#26')).toMatchObject({ dueDate: '2027-02-10', phase: 'post-release' })
    expect(new Set(ids(plan)).size).toBe(plan.steps.length)
  })

  it.each<[string, Cadence, number[]]>([
    ['once a week before, 3 a week around release, none after', { buildUp: 1, launch: 3, after: 0 }, [-14, -7, -5, -3, 0, 2, 4, 7]],
    ['twice a week throughout', { buildUp: 2, launch: 2, after: 2 }, [-14, -11, -7, -4, 0, 3, 7, 8, 11, 15, 18, 22, 25]],
    ['no posting at all still posts on release day', { buildUp: 0, launch: 0, after: 0 }, [0]]
  ])('%s', (_name, cadence, offsets) => {
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15', cadence })

    expect(postingDays(plan).map((s) => s.offset)).toEqual(offsets)
  })

  it('drops posting days already past in a compressed plan rather than piling them on today', () => {
    // Friday 2026-11-27 is 11 days away: R−14 to R−12 have passed.
    const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2026-11-27', today, compress: true })

    expect(postingDays(plan).slice(0, 2).map((s) => [s.stepId, s.dueDate])).toEqual([
      ['start-teasers#-10', '2026-11-17'],
      ['daily-teasers', '2026-11-20']
    ])
  })

  it('rebuilds the posting days from today on when the cadence changes, keeping the past and anything done', () => {
    const before = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' })
    const worked = {
      ...before,
      steps: before.steps.map((s) => (s.stepId === 'keep-posting#10' ? { ...s, status: 'done' as const } : s))
    }

    // Today is R+3 (2027-01-18).
    const after = rebuildPostingDays(worked, currentPlaybook(), { buildUp: 3, launch: 1, after: 1 }, '2027-01-18')

    expect(after.cadence).toEqual({ buildUp: 3, launch: 1, after: 1 })
    expect(postingDays(after).map((s) => [s.offset, s.status])).toEqual([
      ...[-14, -12, -10, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2].map((o) => [o, 'open']),
      [7, 'open'],
      [8, 'open'],
      [10, 'done'],
      [15, 'open'],
      [22, 'open']
    ])
    expect(after.steps.filter((s) => !isPostingStep(s.stepId))).toEqual(
      before.steps.filter((s) => !isPostingStep(s.stepId))
    )
    expect([...after.steps.map((s) => s.dueDate)].sort()).toEqual(after.steps.map((s) => s.dueDate))
  })
})
