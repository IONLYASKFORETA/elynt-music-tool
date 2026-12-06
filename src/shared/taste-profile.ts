/**
 * The taste profile (V19, GLOSSARY: Taste profile): what the Visualizer has learned about Aden's
 * preferences from his picks, remixes and overrides (V11's `VisionChoice` records), in plain
 * words he can read and edit. Learned lines are worked out again from the records every time,
 * so a new choice updates the profile at once. Aden's edits sit on top: he can hide a learned
 * line (it stays hidden however much more evidence comes in) and write his own words, which
 * take priority over anything learned.
 */
import type { VisionChoice, VisionSummary } from './vision-choices'

/** One thing learned, in plain words. `key` stays the same as evidence grows. */
export interface TasteLine {
  key: string
  text: string
  /** How strongly the choices point this way; only lines at or past the threshold are shown. */
  weight: number
}

/** Aden's edits to the taste profile. */
export interface TasteEdits {
  /** His own words about his taste, '' for none. They take priority over learned lines. */
  ownWords: string
  /** Keys of learned lines he said aren't him. */
  hidden: string[]
}

export const NO_TASTE_EDITS: TasteEdits = { ownWords: '', hidden: [] }

/** The taste profile as the window shows it. */
export interface TasteProfile {
  learned: TasteLine[]
  edits: TasteEdits
  /** What vision generation is given: the profile in plain words, '' when there is nothing yet. */
  text: string
  /** How many choices it was learned from. */
  choiceCount: number
}

/** How much the choices must agree before a leaning becomes a line. */
const THRESHOLD = 2
/** A pick counts once; each vision passed over counts against it by half. */
const PICKED = 1
const PASSED_OVER = 0.5
/** An override or a borrowed part is Aden saying exactly what he wants. */
const EXPLICIT = 1.5
/** How many remix notes are kept word for word, newest last. */
const NOTES_KEPT = 3
/** How far apart two drop intensities must be to say one hits harder. */
const DROP_STEP = 0.1

/** A color's family in plain words, or null for black, off-white and greys (every vision has those). */
export function colorFamily(hex: string): string | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return null
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x!, 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const light = (max + min) / 2
  const chroma = max - min
  if (light < 0.12 || light > 0.9 || chroma < 0.15) return null
  let hue: number
  if (max === r) hue = ((g - b) / chroma) % 6
  else if (max === g) hue = (b - r) / chroma + 2
  else hue = (r - g) / chroma + 4
  hue = (hue * 60 + 360) % 360
  if (hue < 20 || hue >= 300) return 'red and pink'
  if (hue < 70) return 'orange and gold'
  if (hue < 165) return 'green'
  if (hue < 255) return 'cyan and blue'
  return 'violet'
}

const families = (palette: string[]): string[] => [...new Set(palette.flatMap((c) => colorFamily(c) ?? []))]

/** Learns the taste profile's lines from every recorded choice, oldest first. */
export function learnTaste(choices: VisionChoice[]): TasteLine[] {
  const scores = new Map<string, number>()
  const add = (key: string, by: number) => scores.set(key, (scores.get(key) ?? 0) + by)
  const like = (v: VisionSummary, by: number) => {
    for (const f of families(v.palette)) add(`palette:${f}`, by)
    for (const m of v.motifs) add(`motif:${m}`, by)
  }
  const drop = (chosen: number, other: number, by: number) => {
    if (chosen - other > DROP_STEP) add('drop:harder', by)
    else if (other - chosen > DROP_STEP) add('drop:softer', by)
  }
  const notes: string[] = []

  for (const c of choices) {
    switch (c.kind) {
      case 'pick': {
        like(c.picked, PICKED)
        for (const v of c.passedOver) like(v, -PASSED_OVER)
        if (c.passedOver.length) drop(c.picked.dropIntensity, mean(c.passedOver.map((v) => v.dropIntensity)), PICKED)
        break
      }
      case 'borrow': {
        if (c.part === 'palette') for (const f of families(c.from.palette)) add(`palette:${f}`, EXPLICIT)
        if (c.part === 'motifs') for (const m of c.from.motifs) add(`motif:${m}`, EXPLICIT)
        if (c.part === 'drop') drop(c.from.dropIntensity, c.into.dropIntensity, EXPLICIT)
        break
      }
      case 'override': {
        if (c.field === 'palette' && Array.isArray(c.value)) for (const f of families(c.value as string[])) add(`palette:${f}`, EXPLICIT)
        if (c.field === 'motifsOff' && Array.isArray(c.value)) for (const m of c.value as string[]) add(`motif:${m}`, -EXPLICIT)
        if (c.field === 'dropIntensity' && typeof c.value === 'number' && typeof c.planValue === 'number') {
          if (c.value > c.planValue) add('drop:up', EXPLICIT)
          else if (c.value < c.planValue) add('drop:down', EXPLICIT)
        }
        if (c.field === 'words' && typeof c.value === 'string') add(c.value.trim() ? 'words:own' : 'words:none', EXPLICIT)
        break
      }
      case 'remix-note': {
        if (c.note.trim()) notes.push(c.note.trim())
        break
      }
    }
  }

  const lines: TasteLine[] = [...scores]
    .filter(([, w]) => Math.abs(w) >= THRESHOLD)
    .map(([key, weight]) => ({ key: weight > 0 ? key : `${key}:avoid`, text: say(key, weight), weight: Math.abs(weight) }))
    .sort((a, b) => order(a.key) - order(b.key) || b.weight - a.weight || a.key.localeCompare(b.key))
  if (notes.length) {
    const recent = notes.slice(-NOTES_KEPT)
    lines.push({ key: 'remix-notes', text: `Asked in remixes: ${recent.map((n) => `"${n}"`).join('; ')}.`, weight: notes.length })
  }
  return lines
}

const GROUPS = ['palette', 'motif', 'drop', 'words']
const order = (key: string) => GROUPS.indexOf(key.split(':')[0]!)

function say(key: string, weight: number): string {
  const [group, ...rest] = key.split(':')
  const what = rest.join(':')
  const toward = weight > 0
  switch (group) {
    case 'palette':
      return toward ? `Leans toward ${what} palettes.` : `Tends to pass over ${what} palettes.`
    case 'motif':
      return toward ? `Leans toward the motif "${what}".` : `Tends to pass over the motif "${what}".`
    case 'drop':
      return {
        harder: 'Picks visions whose drop hits harder.',
        softer: 'Picks visions whose drop is more restrained.',
        up: 'Turns the drop up.',
        down: 'Turns the drop down.'
      }[what]!
    default:
      return what === 'none' ? 'Prefers no words on screen.' : 'Likes his own words on screen.'
  }
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/** The taste profile in plain words for vision generation, '' when there is nothing yet. */
export function describeTaste(learned: TasteLine[], edits: TasteEdits): string {
  const hidden = new Set(edits.hidden)
  const shown = learned.filter((l) => !hidden.has(l.key))
  const own = edits.ownWords.trim()
  const parts: string[] = []
  if (own) parts.push(`In the producer's own words (these take priority over anything learned):\n${own}`)
  if (shown.length) parts.push(`Learned from their past picks, remixes and overrides:\n${shown.map((l) => `- ${l.text}`).join('\n')}`)
  return parts.join('\n\n')
}

/** What is wrong with edits to the taste profile, or null. */
export function tasteEditsProblem(e: unknown): string | null {
  const edits = e as Partial<TasteEdits> | null
  if (!edits || typeof edits.ownWords !== 'string') return 'The taste profile needs its own words as text.'
  if (!Array.isArray(edits.hidden) || edits.hidden.some((k) => typeof k !== 'string')) return 'Hidden lines are a list of keys.'
  return null
}
