import {
  CHECK_IN_KINDS,
  fieldsFor,
  type CheckIn,
  type CheckInField,
  type Retrospective
} from '../shared/check-in'
import { checkDraft, type DraftFacts } from '../shared/drafts'
import { formatOffset, type Playbook } from '../shared/playbook'
import { GOALS, PLATFORMS, type ArtistProfile } from '../shared/profile'
import {
  ADDABLE_STEPS,
  checkChange,
  PROPOSAL_KINDS,
  type Proposal,
  type ProposalChange
} from '../shared/proposals'
import { CADENCE_WINDOWS, daysBetween, type ReleasePlan } from '../shared/release-plan'
import { ClaudeError, type ClaudeClient } from './claude'

/**
 * The check-in analyst (see #45, R9): through the strongest Claude tier it turns the R+7 check-in
 * into structured proposals for the rest of the plan, and the R+28 check-in into a retrospective.
 * Derived numbers and comparisons are worked out in shared/check-in.ts, never by Claude.
 */
export interface AnalystContext {
  releaseId: number
  trackId: number
  trackTitle: string
  profile: ArtistProfile
  plan: ReleasePlan
  /** The playbook version that built the plan. */
  playbook: Playbook
  /** The owner's calendar day, YYYY-MM-DD. */
  today: string
  /** The check-in being analysed: R+7 for proposals, R+28 for the retrospective. */
  checkIn: CheckIn
  /** The release's other saved check-ins (the baseline, and R+7 at R+28). */
  earlier: CheckIn[]
}

export interface AnalystDeps {
  claude: ClaudeClient
  /** Sees every raw reply, so ELYNT_RECORD_CLAUDE_DIR can save them to replay in tests. */
  onReply?: (kind: 'proposals' | 'retrospective', reply: unknown) => void
}

/** At most this many proposals reach the owner. */
const MAX_PROPOSALS = 6

const PROPOSALS_SCHEMA = {
  type: 'object',
  properties: {
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...PROPOSAL_KINDS] },
          title: { type: 'string' },
          why: { type: 'string' },
          stepId: { type: 'string' },
          offset: { type: 'integer' },
          window: { type: 'string' },
          postsPerWeek: { type: 'integer' },
          amount: { type: 'number' },
          on: { type: 'string' }
        },
        required: ['kind', 'title', 'why', 'stepId', 'offset', 'window', 'postsPerWeek', 'amount', 'on'],
        additionalProperties: false
      }
    }
  },
  required: ['proposals'],
  additionalProperties: false
}

const RETROSPECTIVE_SCHEMA = {
  type: 'object',
  properties: {
    worked: { type: 'array', items: { type: 'string' } },
    didnt: { type: 'array', items: { type: 'string' } },
    tryNext: { type: 'array', items: { type: 'string' } }
  },
  required: ['worked', 'didnt', 'tryNext'],
  additionalProperties: false
}

const SYSTEM =
  'You are the check-in analyst for an independent electronic music producer’s release plan. Be concrete and brief, speak to the artist as "you", and base everything on the numbers given. Never suggest paying for playlist placement, streams or followers: that breaks Spotify’s rules.'

/**
 * Proposes changes to the rest of the plan from the R+7 check-in. Only proposals the plan engine
 * can apply (checkChange) and free of payment-for-placement language are kept. When none can be
 * used, Claude is asked once more with the problems named; after that it returns no proposals.
 */
export async function proposeChanges(context: AnalystContext, { claude, onReply }: AnalystDeps): Promise<Proposal[]> {
  const ask = proposalAsk(context)
  let feedback = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await claude.json<{ proposals?: unknown }>({
      tool: 'release',
      tier: 'strongest',
      system: SYSTEM,
      prompt: `${contextBlock(context)}\n\n${ask}${feedback}`,
      schema: PROPOSALS_SCHEMA,
      maxTokens: 3_000,
      releaseId: context.releaseId,
      trackId: context.trackId
    })
    onReply?.('proposals', reply)
    const raws = Array.isArray(reply?.proposals) ? (reply.proposals as Record<string, unknown>[]) : []
    const kept: Proposal[] = []
    const problems: string[] = []
    for (const r of raws) {
      const title = String(r?.title ?? '').trim()
      const why = String(r?.why ?? '').trim()
      const change = toChange(r)
      const problem = !change
        ? `Unknown kind "${String(r?.kind)}"`
        : !title
          ? 'A proposal had no title'
          : checkChange(context.plan, context.playbook, change, context.today) ??
            (breaksRules([title, why, change.kind === 'spend-held-budget' ? change.on : ''], context) ? 'It suggested paying for placement or streams' : null)
      if (problem || !change) {
        problems.push(`${title || '(untitled)'} (${JSON.stringify(r)}): ${problem}`)
        continue
      }
      if (kept.some((k) => JSON.stringify(k.change) === JSON.stringify(change))) continue
      kept.push({ id: `p${kept.length + 1}`, title, why, change, status: 'pending', decidedAt: null })
    }
    if (kept.length > 0) return kept.slice(0, MAX_PROPOSALS)
    feedback = `\n\nNone of your last proposals could be used:\n${problems.map((p) => `- ${p}`).join('\n') || '- You sent none.'}\nPropose again within the rules above.`
  }
  return []
}

/**
 * Writes the R+28 retrospective: what worked, what didn't, and 2 or 3 things to try next time.
 * A reply that breaks a rule is written again; after three tries it fails (ClaudeError 'bad-output').
 */
export async function writeRetrospective(context: AnalystContext, { claude, onReply }: AnalystDeps): Promise<Retrospective> {
  const ask = [
    'This is the R+28 check-in, which closes the release. Write a short retrospective the next release plan will read:',
    '- "worked": 1 to 3 things that worked, each one sentence, citing the numbers.',
    '- "didnt": 1 to 3 things that didn’t work or were missing, each one sentence.',
    '- "tryNext": 2 or 3 concrete things to try on the next release, each one sentence.',
    'Judge only against the artist’s own past releases and goal given here, never internet benchmarks. On a first release, say what the numbers set as the baseline.'
  ].join('\n')
  let feedback = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    const reply = await claude.json<Partial<Record<keyof Retrospective, unknown>>>({
      tool: 'release',
      tier: 'strongest',
      system: SYSTEM,
      prompt: `${contextBlock(context)}\n\n${ask}${feedback}`,
      schema: RETROSPECTIVE_SCHEMA,
      maxTokens: 1_500,
      releaseId: context.releaseId,
      trackId: context.trackId
    })
    onReply?.('retrospective', reply)
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [])
    const retro: Retrospective = {
      worked: list(reply?.worked).slice(0, 3),
      didnt: list(reply?.didnt).slice(0, 3),
      tryNext: list(reply?.tryNext).slice(0, 3)
    }
    const problems = [
      retro.worked.length === 0 && 'Give at least one thing that worked.',
      retro.didnt.length === 0 && 'Give at least one thing that didn’t work.',
      retro.tryNext.length < 2 && 'Give 2 or 3 things to try next time.',
      breaksRules([...retro.worked, ...retro.didnt, ...retro.tryNext], context) &&
        'Never mention paying for placement, streams or followers.'
    ].filter((p): p is string => Boolean(p))
    if (problems.length === 0) return retro
    feedback = `\n\nYour last attempt broke these rules, so write it again:\n${problems.map((p) => `- ${p}`).join('\n')}`
  }
  throw new ClaudeError('bad-output', 'Claude’s retrospective kept breaking the rules. Try writing it again.')
}

/** Reads one raw proposal into a change, or null for an unknown kind. Range checks are checkChange's. */
function toChange(r: Record<string, unknown> | null | undefined): ProposalChange | null {
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v))
  switch (r?.kind) {
    case 'add-step':
    case 'move-step':
      return { kind: r.kind, stepId: String(r.stepId ?? ''), offset: num(r.offset) }
    case 'change-cadence':
      return { kind: 'change-cadence', window: String(r.window ?? '') as never, postsPerWeek: num(r.postsPerWeek) }
    case 'spend-held-budget':
      return { kind: 'spend-held-budget', amount: Math.round(num(r.amount) * 100) / 100, on: String(r.on ?? '').trim() }
    default:
      return null
  }
}

/** Proposals and retrospectives never suggest paying for placement or streams. */
function breaksRules(texts: string[], context: AnalystContext): boolean {
  const facts: DraftFacts = { trackTitle: context.trackTitle, neverSay: [], numbers: [] }
  return texts.some((t) => t.trim() !== '' && checkDraft('track-description', t, facts).some((b) => b.rule === 'payment'))
}

function proposalAsk({ plan, playbook, today }: AnalystContext): string {
  const todayOffset = daysBetween(plan.releaseDay, today)
  const open = plan.steps.filter((s) => s.status === 'open' && s.offset >= todayOffset)
  const addable = ADDABLE_STEPS.map((id) => playbook.steps.find((s) => s.id === id))
    .filter((s) => s !== undefined)
    .map((s) => `  - ${s.id}: ${s.title}`)
  const windows = CADENCE_WINDOWS.filter((w) => w.to >= todayOffset).map((w) => `  - ${w.id} (${w.name}): ${plan.cadence[w.id]} a week now`)
  return [
    `Today is ${formatOffset(todayOffset)}. The plan ends at R+28.`,
    `Open steps from today on (stepId, day):\n${open.map((s) => `  - ${s.stepId} (${formatOffset(s.offset)}): ${s.step.title}`).join('\n') || '  (none)'}`,
    `Held-back budget: $${plan.budget.heldBack} (of $${plan.budget.total}).`,
    '',
    'Propose 2 to 5 changes to the rest of the plan, based on what these numbers show is working. Good examples: more posts where the sound is moving, boosting the best clip with the held-back budget, more curator pitches, reposting fan videos. Each proposal is one of:',
    `- "add-step": another copy of one of these steps on day "offset" (days from release day, from ${todayOffset} to 28):\n${addable.join('\n')}`,
    '- "move-step": move an open step above ("stepId") to day "offset".',
    `- "change-cadence": set "postsPerWeek" (0 to 7) for a posting stretch ("window") that isn’t over:\n${windows.join('\n')}`,
    `- "spend-held-budget": spend "amount" dollars (at most $${plan.budget.heldBack}) on "on", such as boosting the clip that is working. Never on playlist placement or streams.`,
    'Fill in only the fields your kind uses; set the others to "" or 0. "title" says the change in a few words; "why" gives the reason from the numbers in one sentence.'
  ].join('\n')
}

function contextBlock({ profile, trackTitle, plan, checkIn, earlier }: AnalystContext): string {
  const goal = GOALS.find((g) => g.id === plan.goal)?.name ?? plan.goal
  const lines = [
    `Artist: ${profile.artistName ?? '(not given)'}`,
    `Track: "${trackTitle}", released ${plan.releaseDay} (a single).`,
    profile.platforms.length > 0 && `Platforms: ${profile.platforms.map((p) => PLATFORMS.find((x) => x.id === p)?.name).join(', ')}`,
    `Goal: ${goal}`,
    '',
    numbersBlock(checkIn),
    ...earlier.filter((c) => c.kind !== checkIn.kind).map(numbersBlock)
  ]
  return lines.filter((l) => l !== false && l !== null).join('\n')
}

function numbersBlock(c: CheckIn): string {
  const name = CHECK_IN_KINDS.find((k) => k.id === c.kind)?.name ?? c.kind
  const platformName = (f: CheckInField) => PLATFORMS.find((p) => p.id === f.platform)?.name ?? f.platform
  const typed = fieldsFor(c.kind).map((f) => {
    const v = c.numbers[f.key]
    return `  ${platformName(f)} — ${f.label}: ${v === null || v === undefined ? 'blank' : v}`
  })
  const d = c.derived
  const pct = (n: number) => `${Math.round(n * 1000) / 10}%`
  const derived = [
    d.saveRate !== null && `  Save rate: ${pct(d.saveRate)}`,
    d.streamsPerListener !== null && `  Streams per listener: ${Math.round(d.streamsPerListener * 100) / 100}`,
    d.totalFollowerGain !== null && `  Follower gain since release day: ${d.totalFollowerGain}`
  ].filter(Boolean)
  const compared = c.comparison
    ? c.comparison.graded
      ? c.comparison.rows
          .filter((r) => r.verdict)
          .map((r) => `  ${r.name}: ${r.verdict} the artist’s own past average${r.forGoal ? ' (goal number)' : ''}`)
      : ['  First release here: nothing to compare with, nothing graded.']
    : []
  const decided = c.proposals
    .filter((p) => p.status !== 'pending')
    .map((p) => `  ${p.status === 'accepted' ? 'Accepted' : 'Rejected'}: ${p.title}`)
  return [
    `${name}:`,
    ...typed,
    ...derived,
    ...(compared.length ? ['Compared with past releases:', ...compared] : []),
    ...(decided.length ? ['Proposals the artist decided on:', ...decided] : [])
  ].join('\n')
}
