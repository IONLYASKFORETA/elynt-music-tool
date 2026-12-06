import type { TrackAnalysis } from '../../shared/analysis'
import { retrospectiveText, type Retrospective } from '../../shared/check-in'
import { checkDraft, DRAFT_SPECS, type DraftFacts, type RuleBreak, type StepCoaching } from '../../shared/drafts'
import { formatOffset, type DraftKind, type PlaybookStep } from '../../shared/playbook'
import { CAPS, EMOJI_USE, GOALS, PAST_RELEASE_NUMBERS, PLATFORMS, TONES, type ArtistProfile } from '../../shared/profile'
import { subgenreName, type SubgenreId } from '../../shared/subgenres'
import { ClaudeError, type ClaudeClient } from '../claude'

/** Everything a draft is written from: the artist profile, the track, the step and the track description. */
export interface DraftContext {
  releaseId: number
  trackId: number
  profile: ArtistProfile
  trackTitle: string
  /** The shared track analysis, when there is one. */
  analysis: TrackAnalysis | null
  /** The release's subgenre override; null uses the profile's main subgenre. */
  subgenre: SubgenreId | null
  /** YYYY-MM-DD. */
  releaseDay: string
  step: PlaybookStep
  /** The release's track description, which every later draft builds on. Null until written. */
  trackDescription: string | null
  /** The latest retrospective from an earlier release, which this plan learns from. */
  lastRetrospective?: { trackTitle: string; retrospective: Retrospective } | null
}

export interface WriterDeps {
  claude: ClaudeClient
  /** Tweak an existing draft with the owner's note ("shorter", "more hype") instead of writing afresh. */
  tweak?: { text: string; note: string }
  /** Sees every raw reply, so ELYNT_RECORD_CLAUDE_DIR can save them to replay in tests. */
  onReply?: (kind: DraftKind | 'coaching', reply: unknown) => void
}

/** A draft that breaks a rule is written again this many times in all before it is rejected. */
export const MAX_ATTEMPTS = 3

const OPTIONS_SCHEMA = {
  type: 'object',
  properties: { options: { type: 'array', items: { type: 'string' } } },
  required: ['options'],
  additionalProperties: false
}

const COACHING_SCHEMA = {
  type: 'object',
  properties: { why: { type: 'string' }, how: { type: 'string' } },
  required: ['why', 'how'],
  additionalProperties: false
}

/**
 * Writes the options for one draft kind through the shared Claude client. Every option passes the
 * rule check before it is returned; a set that breaks a rule is written again with the breaks
 * named, and rejected (ClaudeError 'bad-output') after MAX_ATTEMPTS. Claude errors pass through.
 */
export async function writeDraft(kind: DraftKind, context: DraftContext, { claude, tweak, onReply }: WriterDeps): Promise<string[]> {
  const spec = DRAFT_SPECS[kind]
  if (!spec) throw new Error(`The draft writer doesn't write "${kind}" drafts yet`)
  const facts = draftFacts(context)
  // A tweak rewrites one option; a fresh draft writes every option the kind offers.
  const count = tweak ? 1 : spec.options
  const task = tweak
    ? [
        `Rewrite this ${spec.name.toLowerCase()} following the artist's note. Keep everything else that works.`,
        `Current draft:\n${tweak.text}`,
        `Artist's note: ${tweak.note}`
      ].join('\n\n')
    : `Write ${spec.options === 1 ? 'one' : `${spec.options} different options for the`} ${spec.name.toLowerCase()}. ${spec.brief}`
  const base = [
    task,
    `Limit: at most ${spec.maxChars} characters${count > 1 ? ' per option' : ''}.`,
    `Reply with "options": a list of exactly ${count} string${count > 1 ? 's' : ''}, the text only.`
  ].join('\n')

  let lastBreaks: string[] = []
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const feedback = lastBreaks.length
      ? `\n\nYour last attempt broke these rules, so write it again without them:\n${lastBreaks.map((b) => `- ${b}`).join('\n')}`
      : ''
    const reply = await claude.json<{ options?: unknown }>({
      tool: 'release',
      tier: tweak ? 'fast' : spec.tier,
      system: systemPrompt(context),
      prompt: `${contextBlock(context)}\n\n${base}${feedback}`,
      schema: OPTIONS_SCHEMA,
      maxTokens: 2_000,
      releaseId: context.releaseId,
      trackId: context.trackId
    })
    onReply?.(kind, reply)
    const options = Array.isArray(reply?.options) ? reply.options.map((o) => String(o).trim()) : []
    if (options.length !== count) {
      lastBreaks = [`Reply with exactly ${count} option${count > 1 ? 's' : ''}; you sent ${options.length}.`]
      continue
    }
    const breaks = options.flatMap((o) => checkDraft(kind, o, facts).map((b) => quoteBreak(b, options.length > 1 ? o : null)))
    if (breaks.length === 0) return options
    lastBreaks = breaks
  }
  throw new ClaudeError(
    'bad-output',
    `Claude's ${spec.name.toLowerCase()} kept breaking the draft rules (${lastBreaks.join(' ')}). Try Regenerate.`
  )
}

/**
 * Tailors a step's fixed Why and How to the artist and the track, in a sentence or two each.
 * Returns null (show the fixed text) when the coaching keeps breaking a rule. Claude errors pass through.
 */
export async function coachStep(context: DraftContext, { claude, onReply }: Pick<WriterDeps, 'claude' | 'onReply'>): Promise<StepCoaching | null> {
  const facts = draftFacts(context)
  const { step } = context
  const ask = [
    `Release plan step (${formatOffset(step.when.offset)}): ${step.title}`,
    `What: ${step.what}`,
    `Why: ${step.why}`,
    `How: ${step.how}`,
    'Rewrite Why and How in one to three sentences each, tailored to this artist and this track. Keep every fact and rule in the fixed text. Add no dates, steps, platforms or numbers that are not given above. Speak to the artist as "you".'
  ].join('\n')

  let feedback = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await claude.json<Partial<StepCoaching>>({
      tool: 'release',
      tier: 'strongest',
      system: 'You coach an independent electronic music producer through a release plan. Be brief, warm and concrete.',
      prompt: `${contextBlock(context)}\n\n${ask}${feedback}`,
      schema: COACHING_SCHEMA,
      maxTokens: 1_000,
      releaseId: context.releaseId,
      trackId: context.trackId
    })
    onReply?.('coaching', reply)
    const why = String(reply?.why ?? '').trim()
    const how = String(reply?.how ?? '').trim()
    const breaks = [why, how].flatMap((t) =>
      checkDraft(context.step.draftKinds[0] ?? 'track-description', t, facts).filter((b) => b.rule !== 'too-long' && b.rule !== 'one-track')
    )
    if (why && how && breaks.length === 0) return { why, how }
    feedback = `\n\nYour last attempt broke these rules:\n${breaks.map((b) => `- ${b.message}`).join('\n') || '- Why or How was empty.'}`
  }
  return null
}

/** The facts the rule check holds a draft to: the track title, never-say words and known numbers. */
export function draftFacts(context: DraftContext): DraftFacts {
  const { profile, analysis } = context
  const numbers = [
    ...Object.values(profile.audience.followers),
    profile.audience.spotifyMonthlyListeners,
    profile.budgetPerRelease,
    ...profile.pastReleases.flatMap((r) => PAST_RELEASE_NUMBERS.map(({ key }) => r[key])),
    analysis ? Math.round(analysis.bpm) : null
  ].filter((n): n is number => typeof n === 'number')
  return { trackTitle: context.trackTitle, neverSay: profile.voice.neverSay, numbers }
}

function quoteBreak(b: RuleBreak, option: string | null): string {
  return option ? `${b.message} (in “${option.slice(0, 60)}”)` : b.message
}

function systemPrompt({ profile }: DraftContext): string {
  const v = profile.voice
  const name = (list: ReadonlyArray<{ id: string; name: string }>, id: string | null) => list.find((x) => x.id === id)?.name
  const switches = [
    v.tone && `Tone: ${name(TONES, v.tone)}.`,
    v.emoji && `Emoji: ${name(EMOJI_USE, v.emoji)}.`,
    v.caps && `Capitals: ${name(CAPS, v.caps)}.`
  ].filter(Boolean)
  return [
    `You write release copy for ${profile.artistName ?? 'an independent electronic music producer'}, in their own voice. The artist posts and sends everything themselves.`,
    v.examples.length
      ? `How the artist writes (their own captions):\n${v.examples.map((e) => `"""${e}"""`).join('\n')}`
      : 'The artist has not given voice examples yet: write plainly and warmly.',
    switches.join(' '),
    v.neverSay.length ? `Never use these words or phrases: ${v.neverSay.join(', ')}.` : '',
    [
      'Rules:',
      '- Use only facts given here. Never invent stats, numbers, playlist placements, DJ support, labels or collaborations.',
      '- Never suggest paying for playlist placement or guaranteed streams.',
      '- A Spotify pitch is about this one song only.',
      '- Stay within the character limit.'
    ].join('\n')
  ]
    .filter(Boolean)
    .join('\n\n')
}

function contextBlock(context: DraftContext): string {
  const { profile, analysis } = context
  const subgenre = context.subgenre ?? profile.subgenres.main
  const lines = [
    `Artist: ${profile.artistName ?? '(not given)'}`,
    `Track: "${context.trackTitle}", out ${context.releaseDay} (a single).`,
    subgenre && `Subgenre: ${subgenreName(subgenre)}${profile.subgenres.others.length ? ` (also ${profile.subgenres.others.map(subgenreName).join(', ')})` : ''}`,
    profile.referenceArtists.length && `Reference artists (for "for fans of", never as collaborators): ${profile.referenceArtists.join(', ')}`,
    profile.platforms.length && `Platforms: ${profile.platforms.map((p) => PLATFORMS.find((x) => x.id === p)?.name).join(', ')}`,
    audienceLine(profile),
    `Goal: ${GOALS.find((g) => g.id === profile.defaultGoal)?.name ?? GOALS[0].name}`,
    analysis && trackLine(analysis),
    context.lastRetrospective &&
      `What the artist learned from their last release, "${context.lastRetrospective.trackTitle}" (use it where it fits this step):\n${retrospectiveText(context.lastRetrospective.retrospective)}`,
    context.trackDescription && `Track description (build on it so every draft tells the same story):\n${context.trackDescription}`
  ]
  return lines.filter(Boolean).join('\n')
}

function audienceLine(profile: ArtistProfile): string | null {
  const parts = [
    ...PLATFORMS.flatMap(({ id, name }) => {
      const n = profile.audience.followers[id]
      return n === undefined ? [] : [`${n} ${name} followers`]
    }),
    profile.audience.spotifyMonthlyListeners !== null && `${profile.audience.spotifyMonthlyListeners} Spotify monthly listeners`
  ].filter(Boolean)
  return parts.length ? `Audience: ${parts.join(', ')}` : null
}

function trackLine(a: TrackAnalysis): string {
  const mood = a.moodDetail ? `${a.moodDetail.label} (${a.moodDetail.words.join(', ')}). ${a.moodDetail.summary}` : a.mood.label
  const sections = a.sections.map((s) => s.label).join(', ')
  return `Sound: ${Math.round(a.bpm)} BPM${a.mood.key ? `, ${a.mood.key}` : ''}, mood ${mood}. Sections: ${sections}.`
}
