import type { DraftKind } from './playbook'

/**
 * A draft (see GLOSSARY.md): text the Release Assistant writes for the owner to post or send
 * themselves. Saved as a `drafts` row on the step that first used it.
 */
export interface Draft {
  id: number
  releaseId: number
  /** The step the draft was written on. Release-wide kinds (the pitch) show on every step that uses them. */
  stepId: string
  kind: DraftKind
  /** 0 for kinds with one option; 0 to 2 for kinds offered as 3 options. */
  option: number
  text: string
  /** Copied (or later, its step ticked). */
  used: boolean
  /** The owner changed Claude's text. */
  edited: boolean
  /** The rule check run on the text as it stands, so an edit that breaks a rule is shown. */
  warnings: RuleBreak[]
  createdAt: string
  updatedAt: string
}

/** How Claude tailored a step's Why and How to the owner and the track. */
export interface StepCoaching {
  why: string
  how: string
}

/** What a step shows when it is opened: its drafts and coaching, or why they are missing. */
export interface StepDrafts {
  releaseId: number
  stepId: string
  drafts: Draft[]
  /** Null when Claude couldn't be reached; the fixed What/Why/How still show. */
  coaching: StepCoaching | null
  /** Why drafts or coaching are missing, in words the UI shows as is. Null when all is well. */
  problem: DraftProblem | null
}

export interface DraftProblem {
  /** offline and no-key mean the AI features need internet or a key; the rest are one-off failures. */
  code: 'offline' | 'no-key' | 'other'
  message: string
}

/** What a draft kind needs: its length limit, how many options, and which Claude tier writes it. */
export interface DraftSpec {
  name: string
  maxChars: number
  options: 1 | 3
  tier: 'fast' | 'strongest'
  /** One draft per release, shown on every step that uses it, rather than one per step. */
  perRelease: boolean
  /** What Claude is asked to write. */
  brief: string
}

/** Instagram allows at most 5 hashtags on a post. */
export const MAX_HASHTAGS = 5

/** How an email leaves the recipient's name and outlet for the owner to fill in: "[Name]", "[Playlist]". */
const BLANKS_BRIEF =
  'Leave the recipient’s name as [Name] and their outlet as [Playlist], [Blog] or [Outlet], in square brackets, so the artist personalises each one. Never make up a name or outlet.'

/** Every draft kind the playbook uses. Captions and hooks come as 3 options on the fast tier. */
export const DRAFT_SPECS: Record<DraftKind, DraftSpec> = {
  'track-description': {
    name: 'Track description',
    maxChars: 400,
    options: 1,
    tier: 'strongest',
    perRelease: true,
    brief:
      "A short description of the track in two or three sentences: its sound, mood and story. Every later draft (the Spotify pitch, captions, emails) starts from it, so keep it factual and in the artist's own words."
  },
  'spotify-pitch': {
    name: 'Spotify pitch',
    // Spotify for Artists caps the pitch description at 500 characters.
    maxChars: 500,
    options: 1,
    tier: 'strongest',
    perRelease: true,
    brief:
      "The description for the Spotify for Artists editorial pitch of this one song. Say what the song sounds like (genre, mood, instruments), the story behind it, and any real plans for the release. Address Spotify's editors; never ask for placement and never mention other songs."
  },
  caption: {
    name: 'Social caption',
    // Instagram's and TikTok's caption limit; the brief asks for far less.
    maxChars: 2200,
    options: 3,
    tier: 'fast',
    perRelease: false,
    brief: `A social media caption for this step's post, under 300 characters so it works on every platform, ending with 3 to 5 hashtags that fit the subgenre (at most ${MAX_HASHTAGS}: Instagram's limit). Make each option a different angle.`
  },
  'video-hook': {
    name: 'Video hook idea',
    maxChars: 200,
    options: 3,
    tier: 'fast',
    perRelease: false,
    brief:
      'An idea for the first 2 seconds of a short vertical video (TikTok, Reels, Shorts) that stops the scroll: what is on screen and the text overlay, in one or two sentences. Something the artist can film alone with a phone.'
  },
  'curator-email': {
    name: 'Curator email',
    maxChars: 1200,
    options: 1,
    tier: 'strongest',
    perRelease: false,
    brief: `A short, friendly pitch to a playlist curator (on SubmitHub, Groover or by email): who the artist is, what the track sounds like, why it fits their playlist, the release day, and a thank-you. ${BLANKS_BRIEF}`
  },
  'blog-email': {
    name: 'Blog email',
    maxChars: 1500,
    options: 1,
    tier: 'strongest',
    perRelease: false,
    brief: `A short email to a music blog or online magazine offering the track for a feature or review: the story behind it, what it sounds like, the release day, and a line for a private SoundCloud link as [SoundCloud link]. ${BLANKS_BRIEF}`
  },
  'dj-promo-email': {
    name: 'DJ promo email',
    maxChars: 1000,
    options: 1,
    tier: 'strongest',
    perRelease: false,
    brief: `A short note to DJs in a promo pool: BPM and key if given, where the track works in a set (warm-up, peak time, closing), and the release day. ${BLANKS_BRIEF}`
  },
  'labelradar-note': {
    name: 'LabelRadar note',
    maxChars: 500,
    options: 1,
    tier: 'strongest',
    perRelease: false,
    brief:
      'A short personal note to go with a demo sent to labels on LabelRadar: who the artist is, what the track is, and why it could fit a label in this subgenre. Never name a label.'
  },
  'bio-short': {
    name: 'Short bio',
    maxChars: 300,
    options: 1,
    tier: 'strongest',
    perRelease: true,
    brief: 'A one- or two-sentence artist bio in the third person for profiles and press: who the artist is, their sound and where they are from if given.'
  },
  'bio-long': {
    name: 'Long bio',
    // Spotify for Artists caps the artist bio at 1,500 characters.
    maxChars: 1500,
    options: 1,
    tier: 'strongest',
    perRelease: true,
    brief:
      'A longer artist bio in the third person, two or three short paragraphs, for the Spotify profile and press: the sound, the story so far using only facts given here, and the new single.'
  }
}

/** Kinds sent to one person, which leave the recipient's name and outlet as blanks. */
export const EMAIL_KINDS: readonly DraftKind[] = ['curator-email', 'blog-email', 'dj-promo-email']

/** A piece of a draft: plain text, or a blank such as "[Name]" the owner fills in. */
export interface DraftPiece {
  text: string
  blank: boolean
}

const BLANK = /\[[^[\]\n]{1,40}\]/g

/** Splits a draft into text and blanks, so the window can highlight the blanks. */
export function draftBlanks(text: string): DraftPiece[] {
  const pieces: DraftPiece[] = []
  let at = 0
  for (const m of text.matchAll(BLANK)) {
    if (m.index > at) pieces.push({ text: text.slice(at, m.index), blank: false })
    pieces.push({ text: m[0], blank: true })
    at = m.index + m[0].length
  }
  if (at < text.length || pieces.length === 0) pieces.push({ text: text.slice(at), blank: false })
  return pieces
}

export function isDraftKindWritten(kind: DraftKind): boolean {
  return DRAFT_SPECS[kind] !== undefined
}

/** What the rule check compares a draft against: things the owner told the suite. */
export interface DraftFacts {
  trackTitle: string
  neverSay: string[]
  /** Every number the profile and track hold (followers, listeners, past results, BPM). */
  numbers: number[]
}

export type RuleId = 'empty' | 'too-long' | 'never-say' | 'payment' | 'one-track' | 'invented-fact' | 'hashtags' | 'blanks'

export interface RuleBreak {
  rule: RuleId
  message: string
}

const PAYMENT = [
  /\bpa(?:y|id|ying)\s+(?:\w+\s+){0,2}(?:for|to\s+get)\s+(?:\w+\s+){0,2}(?:placements?|playlists?|streams|plays|adds)\b/i,
  /\bpaid\s+(?:playlist\s+)?(?:placements?|adds)\b/i,
  /\bguarantee(?:d|s)?\s+(?:\w+\s+){0,2}(?:streams|plays|placements?|adds|listeners|followers)\b/i,
  /\bbuy(?:ing)?\s+(?:\w+\s+){0,2}(?:streams|plays|followers|listeners|placements?)\b/i,
  /\bplacement\s+fees?\b/i,
  /\bsponsored\s+playlists?\b/i
]

const MORE_THAN_ONE_TRACK = /\b(?:EP|album|mixtape)\b|\b(?:these|both|two|three|all\s+(?:my|the))\s+(?:tracks|songs|singles)\b/i

const STAT = /(\d[\d,.]*)\s*(k|m|thousand|million)?\+?\s+(?:monthly\s+)?(?:streams|plays|listeners|followers|fans|saves|views|downloads|subscribers)\b/gi

/** "to be added to", "get featured on": asking for a placement, not claiming one. */
const ASKING = String.raw`(?<!\b(?:be|get|being|getting)\s+)`

const CLAIMS = [
  new RegExp(String.raw`${ASKING}\b(?:featured|playlisted|placed|added)\s+(?:on|in|to)\b`, 'i'),
  new RegExp(String.raw`${ASKING}\b(?:supported|played|championed|premiered|remixed|signed)\s+by\b`, 'i'),
  /\bsigned\s+(?:to|with)\b/i,
  /\bcollab(?:oration|orating|orated)?s?\b|\bfeat\.|\bfeaturing\b|\bft\.\s/i,
  /\btop\s*\d+\b|#\s*1\b|\bnumber\s+one\b|\bchart(?:ed|ing)\b/i
]

/**
 * The rule check every draft passes before it is shown: the kind's length limit, the owner's
 * never-say words, no payment-for-placement language, one track per pitch, and no stats,
 * placements or collaborations the profile doesn't hold. Pure; returns every break found.
 */
export function checkDraft(kind: DraftKind, text: string, facts: DraftFacts): RuleBreak[] {
  const breaks: RuleBreak[] = []
  const add = (rule: RuleId, message: string) => {
    if (!breaks.some((b) => b.rule === rule)) breaks.push({ rule, message })
  }
  const spec = DRAFT_SPECS[kind]
  const trimmed = text.trim()
  if (!trimmed) {
    add('empty', 'The draft is empty.')
    return breaks
  }
  if (spec && trimmed.length > spec.maxChars) {
    add('too-long', `It is ${trimmed.length} characters; a ${spec.name.toLowerCase()} can be at most ${spec.maxChars}.`)
  }

  const said = facts.neverSay.filter((word) => wholeWord(word).test(trimmed))
  if (said.length > 0) add('never-say', `It uses your never-say words: ${said.join(', ')}.`)

  if (PAYMENT.some((re) => re.test(trimmed))) {
    add('payment', 'It mentions paying for placement or streams, which breaks Spotify’s rules.')
  }

  if (kind === 'spotify-pitch') {
    const title = facts.trackTitle.trim().toLowerCase()
    const otherTitle = [...trimmed.matchAll(/["“]([^"”]{2,80})["”]/g)].some((m) => m[1]!.trim().toLowerCase() !== title)
    if (otherTitle || MORE_THAN_ONE_TRACK.test(trimmed)) {
      add('one-track', 'A Spotify pitch is about this one song; it mentions others.')
    }
  }

  if (kind === 'caption') {
    const tags = [...trimmed.matchAll(/(?<![\p{L}\p{N}&])#[\p{L}\p{N}_]+/gu)].length
    if (tags === 0 || tags > MAX_HASHTAGS) {
      add('hashtags', `A caption needs 1 to ${MAX_HASHTAGS} hashtags (Instagram's limit); it has ${tags}.`)
    }
  }

  if (EMAIL_KINDS.includes(kind)) {
    const greeting = trimmed.match(/^(?:hi|hey|hello|dear|yo)\s+([^\s,!.]+)/i)
    const namedSomeone = greeting && !greeting[1]!.startsWith('[') && !/^(?:there|all|everyone|team|folks)$/i.test(greeting[1]!)
    if (namedSomeone || draftBlanks(trimmed).every((p) => !p.blank)) {
      add('blanks', 'Leave the recipient’s name and outlet as blanks such as [Name] and [Playlist], for you to fill in.')
    }
  }

  const known = new Set(facts.numbers.map((n) => Math.round(n)))
  for (const m of trimmed.matchAll(STAT)) {
    const value = statValue(m[1]!, m[2])
    if (value === null || !known.has(value)) {
      add('invented-fact', `It states “${m[0].trim()}”, which isn't in your profile.`)
    }
  }
  const claim = CLAIMS.map((re) => trimmed.match(re)).find(Boolean)
  if (claim) {
    add('invented-fact', `It claims “${claim[0].trim()}”: placements, support and collaborations must come from you.`)
  }
  return breaks
}

function wholeWord(word: string): RegExp {
  const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu')
}

function statValue(digits: string, unit: string | undefined): number | null {
  const n = Number(digits.replace(/,/g, '').replace(/\.$/, ''))
  if (!Number.isFinite(n)) return null
  const u = unit?.toLowerCase()
  const scale = u === 'k' || u === 'thousand' ? 1_000 : u === 'm' || u === 'million' ? 1_000_000 : 1
  return Math.round(n * scale)
}

/** Shown on drafts and coaching when Claude can't be reached; the fixed text still works. */
export const NEEDS_INTERNET =
  'Drafts and tailored coaching need internet. The What, Why and How above work offline; open this step again once you’re connected.'
