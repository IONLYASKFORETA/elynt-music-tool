import type { Playbook } from './playbook'
import { applyStepAction } from './release-plan-actions'
import {
  addDays,
  CADENCE_WINDOWS,
  daysBetween,
  rebuildPostingDays,
  type CadenceWindowId,
  type PlanStep,
  type ReleasePlan
} from './release-plan'
import { PHASES } from './playbook'

/**
 * Proposals (see #45, R9): the R+7 check-in's suggested changes to the rest of a release plan.
 * Claude writes them in this structured shape, the owner accepts or rejects each one, and the
 * plan engine applies the accepted ones with applyProposals. Days are offsets from release day.
 */
export type ProposalChange =
  /** Adds another dated copy of a playbook step, such as an extra post or more curator pitches. */
  | { kind: 'add-step'; stepId: string; offset: number }
  /** Moves an open plan step to another day. */
  | { kind: 'move-step'; stepId: string; offset: number }
  /** Changes posts a week for a stretch of the plan that isn't over yet. */
  | { kind: 'change-cadence'; window: CadenceWindowId; postsPerWeek: number }
  /** Spends some of the held-back budget, such as a boost for the clip that is working. */
  | { kind: 'spend-held-budget'; amount: number; on: string }

export type ProposalKind = ProposalChange['kind']
export const PROPOSAL_KINDS: readonly ProposalKind[] = ['add-step', 'move-step', 'change-cadence', 'spend-held-budget']

export type ProposalStatus = 'pending' | 'accepted' | 'rejected'

/** One proposal as the owner sees it, with the choice they made. */
export interface Proposal {
  /** Unique within its check-in: "p1", "p2"… */
  id: string
  /** One line: what changes. */
  title: string
  /** Why, from this release's numbers. */
  why: string
  change: ProposalChange
  status: ProposalStatus
  /** ISO 8601 time of the accept or reject; null while pending. */
  decidedAt: string | null
}

/** Money taken from the held-back budget by an accepted proposal. */
export interface BudgetBoost {
  amount: number
  on: string
}

/**
 * The playbook steps a proposal may add more of after release: posts, fan-video reposts and
 * outreach. Everything else has a fixed day for a reason (rules, deadlines, check-ins).
 */
export const ADDABLE_STEPS = ['keep-posting', 'repost-fan-videos', 'curator-reviews', 'blog-emails'] as const

/** The last day of a plan, as an offset from release day. */
const LAST_OFFSET = 28

/**
 * Why a change can't be applied to the plan on `today`, in plain words, or null when it can.
 * Days must be from today to R+28; budget can't go past what is held back.
 */
export function checkChange(plan: ReleasePlan, playbook: Playbook, change: ProposalChange, today: string): string | null {
  const todayOffset = daysBetween(plan.releaseDay, today)
  const checkDay = (offset: number): string | null => {
    if (!Number.isInteger(offset)) return 'Pick a whole day'
    if (offset < todayOffset) return 'Pick a day from today on'
    if (offset > LAST_OFFSET) return 'The plan ends at R+28'
    return null
  }
  switch (change.kind) {
    case 'add-step': {
      const step = playbook.steps.find((s) => s.id === change.stepId)
      if (!step) return `The playbook has no step “${change.stepId}”`
      if (!(ADDABLE_STEPS as readonly string[]).includes(step.id)) return `“${step.title}” can’t be added again after release`
      const dayProblem = checkDay(change.offset)
      if (dayProblem) return dayProblem
      if (plan.steps.some((s) => s.stepId === addedStepId(step.id, step.when.offset, change.offset))) {
        return `“${step.title}” is already on the plan that day`
      }
      return null
    }
    case 'move-step': {
      const s = plan.steps.find((p) => p.stepId === change.stepId)
      if (!s) return `This plan has no step “${change.stepId}”`
      if (s.status !== 'open') return `Only open steps can be moved; “${s.step.title}” is ${s.status}`
      return checkDay(change.offset)
    }
    case 'change-cadence': {
      const w = CADENCE_WINDOWS.find((x) => x.id === change.window)
      if (!w) return `Unknown posting stretch “${String(change.window)}”`
      if (!Number.isInteger(change.postsPerWeek) || change.postsPerWeek < 0 || change.postsPerWeek > 7) {
        return 'Set posts a week from 0 to 7'
      }
      if (w.to < todayOffset) return `The ${w.name} stretch is over`
      return null
    }
    case 'spend-held-budget': {
      if (!Number.isFinite(change.amount) || change.amount <= 0) return 'Spend more than $0'
      if (change.amount > plan.budget.heldBack + 1e-9) return `Only ${dollars(plan.budget.heldBack)} is held back`
      if (!change.on.trim()) return 'Say what the money is for'
      return null
    }
    default:
      return `Unknown proposal: ${JSON.stringify(change)}`
  }
}

/**
 * The plan engine's applyProposals: applies accepted changes in turn and returns the new plan.
 * Throws a readable message if one can't be applied; with none accepted the plan is unchanged.
 */
export function applyProposals(plan: ReleasePlan, playbook: Playbook, accepted: ProposalChange[], today: string): ReleasePlan {
  return accepted.reduce((p, change) => {
    const problem = checkChange(p, playbook, change, today)
    if (problem) throw new Error(problem)
    return applyOne(p, playbook, change, today)
  }, plan)
}

function applyOne(plan: ReleasePlan, playbook: Playbook, change: ProposalChange, today: string): ReleasePlan {
  switch (change.kind) {
    case 'add-step': {
      const step = playbook.steps.find((s) => s.id === change.stepId)!
      const added: PlanStep = {
        stepId: addedStepId(step.id, step.when.offset, change.offset),
        offset: change.offset,
        dueDate: addDays(plan.releaseDay, change.offset),
        phase: phaseOf(change.offset),
        hardDeadline: false,
        status: 'open',
        movedFrom: null,
        step
      }
      const steps = [...plan.steps]
      const at = steps.findIndex((s) => s.dueDate > added.dueDate)
      steps.splice(at === -1 ? steps.length : at, 0, added)
      return { ...plan, steps }
    }
    case 'move-step':
      return applyStepAction(plan, change.stepId, { kind: 'move', to: addDays(plan.releaseDay, change.offset) })
    case 'change-cadence':
      return rebuildPostingDays(plan, playbook, { ...plan.cadence, [change.window]: change.postsPerWeek }, today)
    case 'spend-held-budget': {
      const { budget } = plan
      return {
        ...plan,
        budget: {
          ...budget,
          heldBack: Math.round((budget.heldBack - change.amount) * 100) / 100,
          boosts: [...(budget.boosts ?? []), { amount: change.amount, on: change.on.trim() }]
        }
      }
    }
  }
}

/** A step added by a proposal keeps the playbook id on its own day, else "<id>#<offset>". */
function addedStepId(stepId: string, playbookOffset: number, offset: number): string {
  return offset === playbookOffset ? stepId : `${stepId}#${offset}`
}

function phaseOf(offset: number): PlanStep['phase'] {
  return PHASES.find((p) => offset >= p.from && offset <= p.to)?.id ?? 'post-release'
}

function dollars(n: number): string {
  return `$${Number.isInteger(n) ? n : n.toFixed(2)}`
}
