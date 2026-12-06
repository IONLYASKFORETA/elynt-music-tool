import type { CheckIn, CheckInAnalysis, ProposalDecision } from '../shared/check-in'
import type { DraftProblem } from '../shared/drafts'
import type { Playbook } from '../shared/playbook'
import { PLAYBOOKS } from '../shared/playbooks'
import type { Proposal } from '../shared/proposals'
import type { ReleaseToday, ReleaseWithPlan } from '../shared/release'
import { localDay } from '../shared/release-plan'
import { proposeChanges, writeRetrospective, type AnalystContext } from './check-in-analyst'
import { ClaudeError, type ClaudeClient } from './claude'
import type { CheckInStore } from './check-ins'
import type { ProfileStore } from './profile'
import type { ReleaseStore } from './releases'


/**
 * What the R+7 and R+28 check-ins do once their numbers are saved (R9): R+7 proposals the owner
 * accepts or rejects one by one, and the R+28 retrospective that closes the release.
 */
export interface CheckInReview {
  /**
   * Writes proposals for the saved R+7 check-in. Pending proposals are replaced; accepted and
   * rejected ones stay. Offline or without a key, it returns what is saved and a problem to show.
   */
  propose(releaseId: number): Promise<CheckInAnalysis>
  /** Accepting applies the change to the plan; rejecting changes nothing. Either way the choice is saved. */
  decide(releaseId: number, proposalId: string, decision: ProposalDecision): { checkIn: CheckIn; release: ReleaseToday }
  /** Writes the retrospective for the saved R+28 check-in, saves it and closes the release. */
  retrospect(releaseId: number): Promise<CheckInAnalysis>
}

export interface CheckInReviewDeps {
  claude: ClaudeClient
  releases: ReleaseStore
  checkIns: CheckInStore
  profile: Pick<ProfileStore, 'get'>
  playbooks?: readonly Playbook[]
  now?: () => Date
  today?: () => string
  onReply?: (kind: 'proposals' | 'retrospective', reply: unknown) => void
}

export function createCheckInReview({
  claude,
  releases,
  checkIns,
  profile,
  playbooks = PLAYBOOKS,
  now = () => new Date(),
  today = () => localDay(now()),
  onReply
}: CheckInReviewDeps): CheckInReview {
  const contextFor = (releaseId: number, checkIn: CheckIn): AnalystContext => {
    const found = releases.get(releaseId)
    if (!found) throw new Error(`No release with id ${releaseId}`)
    const playbook = playbooks.find((p) => p.version === found.release.playbookVersion)
    if (!playbook) throw new Error(`This app doesn’t have playbook version ${found.release.playbookVersion}`)
    return {
      releaseId,
      trackId: found.release.trackId,
      trackTitle: found.release.trackTitle,
      profile: profile.get(),
      plan: found.plan,
      playbook,
      today: today(),
      checkIn,
      earlier: checkIns.list(releaseId).filter((c) => c.kind !== checkIn.kind)
    }
  }

  const mustGet = (releaseId: number, kind: 'd7' | 'd28'): CheckIn => {
    const checkIn = checkIns.get(releaseId, kind)
    if (!checkIn) throw new Error(`Save the ${kind === 'd7' ? 'R+7' : 'R+28'} check-in first`)
    return checkIn
  }

  return {
    async propose(releaseId) {
      const checkIn = mustGet(releaseId, 'd7')
      let written: Proposal[] = []
      const problem = await attempt(async () => {
        written = await proposeChanges(contextFor(releaseId, checkIn), { claude, onReply })
      })
      if (problem) return { checkIn, problem }
      const decided = checkIn.proposals.filter((p) => p.status !== 'pending')
      // New ids carry on from the highest so far, so a choice never lands on the wrong proposal.
      let next = Math.max(0, ...checkIn.proposals.map((p) => Number(p.id.slice(1)) || 0))
      const fresh = written.map((p) => ({ ...p, id: `p${++next}` }))
      return { checkIn: checkIns.setProposals(releaseId, [...decided, ...fresh]), problem: null }
    },
    decide(releaseId, proposalId, decision) {
      if (decision !== 'accept' && decision !== 'reject') throw new Error(`Unknown choice: ${String(decision)}`)
      const checkIn = mustGet(releaseId, 'd7')
      const proposal = checkIn.proposals.find((p) => p.id === proposalId)
      if (!proposal) throw new Error(`The R+7 check-in has no proposal "${proposalId}"`)
      if (proposal.status !== 'pending') throw new Error(`“${proposal.title}” was already ${proposal.status}`)
      const release =
        decision === 'accept'
          ? releases.applyProposals(releaseId, [proposal.change])
          : { ...(releases.get(releaseId) as ReleaseWithPlan), today: today(), lost: [] }
      const status = decision === 'accept' ? 'accepted' : 'rejected'
      const proposals = checkIn.proposals.map((p) =>
        p.id === proposalId ? { ...p, status, decidedAt: now().toISOString() } : p
      ) as Proposal[]
      return { checkIn: checkIns.setProposals(releaseId, proposals), release }
    },
    async retrospect(releaseId) {
      const checkIn = mustGet(releaseId, 'd28')
      let saved = checkIn
      const problem = await attempt(async () => {
        const retrospective = await writeRetrospective(contextFor(releaseId, checkIn), { claude, onReply })
        saved = checkIns.setRetrospective(releaseId, retrospective)
        releases.close(releaseId)
      })
      return { checkIn: saved, problem }
    }
  }
}

/** Runs a Claude job, turning a Claude failure into a problem to show. Other errors are bugs and throw. */
async function attempt(job: () => Promise<void>): Promise<DraftProblem | null> {
  try {
    await job()
    return null
  } catch (error) {
    if (!(error instanceof ClaudeError)) throw error
    if (error.code === 'offline') return { code: 'offline', message: NEEDS_INTERNET_ANALYST }
    if (error.code === 'no-key') return { code: 'no-key', message: error.message }
    return { code: 'other', message: error.message }
  }
}

/** Shown when the analyst can't reach Claude; the numbers and comparison still work offline. */
export const NEEDS_INTERNET_ANALYST =
  'Proposals and the retrospective need internet. Your numbers are saved and the comparison works offline; try again once you’re connected.'
