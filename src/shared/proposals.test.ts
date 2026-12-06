import { describe, expect, it } from 'vitest'
import { currentPlaybook } from './playbooks'
import { emptyProfile } from './profile'
import { addDays, buildPlan, type ReleasePlan } from './release-plan'
import { applyProposals } from './proposals'

/** 15 January 2027 is a Friday; R+7 is 22 January. */
const releaseDay = '2027-01-15'
const r7 = '2027-01-22'
const playbook = currentPlaybook()

function plan(budget = 100): ReleasePlan {
  return buildPlan(playbook, { ...emptyProfile(), budgetPerRelease: budget }, { releaseDay })
}

const ids = (p: ReleasePlan) => p.steps.map((s) => s.stepId)

describe('applyProposals', () => {
  it('adds a playbook step on the proposed day, in date order', () => {
    const before = plan()

    const after = applyProposals(before, playbook, [{ kind: 'add-step', stepId: 'curator-reviews', offset: 10 }], r7)

    const added = after.steps.find((s) => s.stepId === 'curator-reviews#10')
    expect(added).toMatchObject({ dueDate: '2027-01-25', offset: 10, phase: 'post-release', status: 'open', movedFrom: null })
    expect(added?.step.title).toBe(before.steps.find((s) => s.stepId === 'curator-reviews')?.step.title)
    expect(after.steps).toHaveLength(before.steps.length + 1)
    const dates = after.steps.map((s) => s.dueDate)
    expect(dates).toEqual([...dates].sort())
  })

  it('moves an open step to the proposed day and remembers where it was', () => {
    const moved = applyProposals(plan(), playbook, [{ kind: 'move-step', stepId: 'pitch-next-single', offset: 9 }], '2027-01-20')
    expect(moved.steps.find((s) => s.stepId === 'pitch-next-single')).toMatchObject({
      dueDate: '2027-01-24',
      movedFrom: '2027-01-22'
    })
  })

  it('changes the posting cadence and rebuilds posting days from today on', () => {
    const before = plan()
    const posts = (p: ReleasePlan) => p.steps.filter((s) => s.stepId.startsWith('keep-posting') && s.offset >= 8).length

    const after = applyProposals(before, playbook, [{ kind: 'change-cadence', window: 'after', postsPerWeek: 5 }], r7)

    expect(after.cadence).toEqual({ ...before.cadence, after: 5 })
    expect(posts(before)).toBe(9)
    expect(posts(after)).toBe(15)
    expect(ids(after).filter((id) => !id.startsWith('keep-posting'))).toEqual(
      ids(before).filter((id) => !id.startsWith('keep-posting'))
    )
  })

  it('spends held-back budget on a boost', () => {
    const after = applyProposals(plan(100), playbook, [{ kind: 'spend-held-budget', amount: 25, on: 'Boost the best TikTok clip' }], r7)

    expect(after.budget).toEqual({
      total: 100,
      curatorReviews: 50,
      djPool: 10,
      heldBack: 15,
      boosts: [{ amount: 25, on: 'Boost the best TikTok clip' }]
    })
  })

  it('applies several accepted proposals in turn', () => {
    const after = applyProposals(
      plan(100),
      playbook,
      [
        { kind: 'spend-held-budget', amount: 25, on: 'TikTok boost' },
        { kind: 'spend-held-budget', amount: 15, on: 'Instagram boost' },
        { kind: 'add-step', stepId: 'repost-fan-videos', offset: 12 }
      ],
      r7
    )

    expect(after.budget.heldBack).toBe(0)
    expect(after.budget.boosts).toHaveLength(2)
    expect(ids(after)).toContain('repost-fan-videos#12')
  })

  it('changes nothing when no proposal is accepted', () => {
    const before = plan()
    expect(applyProposals(before, playbook, [], r7)).toEqual(before)
  })

  it.each([
    ['a step the playbook lacks', { kind: 'add-step', stepId: 'buy-streams', offset: 10 }, /no step/],
    ['a step that cannot be added', { kind: 'add-step', stepId: 'spotify-pitch', offset: 10 }, /can’t be added/],
    ['a day already past', { kind: 'add-step', stepId: 'repost-fan-videos', offset: 5 }, /from today/],
    ['a day after R+28', { kind: 'add-step', stepId: 'repost-fan-videos', offset: 30 }, /R\+28/],
    ['a step already on that day', { kind: 'add-step', stepId: 'keep-posting', offset: 8 }, /already/],
    ['moving a step the plan lacks', { kind: 'move-step', stepId: 'nope', offset: 10 }, /no step/],
    ['moving a finished step', { kind: 'move-step', stepId: 'check-in-release-day', offset: 10 }, /open/],
    ['a cadence out of range', { kind: 'change-cadence', window: 'after', postsPerWeek: 9 }, /0 to 7/],
    ['a cadence window already over', { kind: 'change-cadence', window: 'buildUp', postsPerWeek: 5 }, /over/],
    ['more than is held back', { kind: 'spend-held-budget', amount: 41, on: 'Boost' }, /\$40/],
    ['nothing to spend', { kind: 'spend-held-budget', amount: 0, on: 'Boost' }, /more than \$0/]
  ] as const)('refuses %s', (_name, change, error) => {
    const before = plan(100)
    // Steps before R+7 count as past; the release-day check-in is done.
    const p = { ...before, steps: before.steps.map((s) => (s.stepId === 'check-in-release-day' ? { ...s, dueDate: addDays(r7, 3), status: 'done' as const } : s)) }
    expect(() => applyProposals(p, playbook, [change], r7)).toThrow(error)
  })
})
