import { describe, expect, it } from 'vitest'
import type { PlaybookStep } from './playbook'
import { currentPlaybook } from './playbooks'
import { emptyProfile } from './profile'
import { buildPlan, checkReleaseDay, type ReleasePlan } from './release-plan'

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
    const [warning] = checkReleaseDay('2026-12-04', today)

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
