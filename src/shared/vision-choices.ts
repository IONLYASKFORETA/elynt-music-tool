/**
 * Pick, remix and light overrides (V11, Vision flow steps 7 and 8). Aden picks one of the three
 * visions; it becomes the track's vision. A remix is a fresh take on it (GLOSSARY: Remix),
 * steered by a note through Claude or by borrowing a part from another vision. Light overrides
 * (palette, motifs on or off, drop intensity, the words on screen) sit on top of whatever the
 * remixes made, and stay through later remixes, because they are Aden's own explicit choices.
 *
 * Every pick, remix and override is also recorded as a `VisionChoice`, the raw material the
 * taste profile (V19) learns from.
 */
import type { SectionLabel } from './analysis'
import { MAX_PALETTE, MIN_PALETTE, type VisionPlan } from './vision-plan'

/** Aden's light overrides. A field left out keeps what the plan says. */
export interface VisionOverrides {
  /** 3 to 5 #rrggbb colors in place of the plan's palette. */
  palette?: string[]
  /** The plan's motifs Aden turned off, by name. */
  motifsOff?: string[]
  /** How hard the drop lands, 0 to 1, in place of the plan's. */
  dropIntensity?: number
  /** The words on screen in place of the plan's; '' for none. */
  words?: string
}

export const NO_OVERRIDES: VisionOverrides = {}

export type OverrideField = keyof VisionOverrides
export const OVERRIDE_FIELDS: readonly OverrideField[] = ['palette', 'motifsOff', 'dropIntensity', 'words']

/**
 * The vision Aden picked, as it stands after remixes, with the overrides on top. It is kept
 * inside the working vision (see the renderer's `Vision.chosen`), so its history (V15) gives
 * picks, remixes and overrides undo like any other edit.
 */
export interface ChosenVision {
  /** Which vision of which set was picked. Remixes keep it: they are takes on that pick. */
  from: { setId: number; index: number }
  /** The picked plan after any remixes, before overrides. */
  plan: VisionPlan
  overrides: VisionOverrides
}

/** The parts of a vision a remix can borrow from another one. */
export type BorrowablePart = 'palette' | 'motifs' | 'drop'
export const BORROWABLE_PARTS: readonly BorrowablePart[] = ['palette', 'motifs', 'drop']

/** Which override a borrowed part would otherwise hide, so borrowing clears it. */
export const OVERRIDE_OF_PART: Record<BorrowablePart, OverrideField> = {
  palette: 'palette',
  motifs: 'motifsOff',
  drop: 'dropIntensity'
}

const HEX = /^#[0-9a-f]{6}$/i

/** What is wrong with a set of overrides, in words the window can show, or null. */
export function overridesProblem(o: VisionOverrides): string | null {
  if (o.palette) {
    if (o.palette.length < MIN_PALETTE || o.palette.length > MAX_PALETTE) return `A palette has ${MIN_PALETTE} to ${MAX_PALETTE} colors.`
    const bad = o.palette.find((c) => !HEX.test(c))
    if (bad !== undefined) return `"${bad}" is not a color like #ff2e88.`
  }
  if (o.dropIntensity !== undefined && !(o.dropIntensity >= 0 && o.dropIntensity <= 1)) return 'Drop intensity runs from 0 to 1.'
  return null
}

/**
 * The plan as Aden sees it: the overrides applied. With every motif turned off there is nothing
 * for a Subject layer to picture, so Subject layers are left out.
 */
export function applyOverrides(plan: VisionPlan, o: VisionOverrides): VisionPlan {
  const off = new Set(o.motifsOff ?? [])
  const motifs = plan.motifs.filter((m) => !off.has(m))
  const noSubjects = plan.motifs.length > 0 && motifs.length === 0
  return {
    ...plan,
    palette: o.palette ? o.palette.map((c) => c.toLowerCase()) : plan.palette,
    motifs,
    sections: noSubjects ? plan.sections.map((s) => ({ ...s, layers: s.layers.filter((l) => l.kind !== 'subject') })) : plan.sections,
    drop: o.dropIntensity === undefined ? plan.drop : { ...plan.drop, intensity: o.dropIntensity },
    type: o.words === undefined ? plan.type : { ...plan.type, words: o.words }
  }
}

/**
 * A remix by borrowing: `part` of `donor` swapped into `plan`. The drop is how it lands, its
 * intensity, and the plan of every section labelled drop (`labels` are the track's sections).
 */
export function borrowPart(plan: VisionPlan, donor: VisionPlan, part: BorrowablePart, labels: SectionLabel[]): VisionPlan {
  switch (part) {
    case 'palette':
      return { ...plan, palette: [...donor.palette] }
    case 'motifs':
      return { ...plan, motifs: [...donor.motifs] }
    case 'drop':
      return {
        ...plan,
        drop: { ...donor.drop },
        sections: plan.sections.map((s) => {
          const theirs = donor.sections.find((d) => d.section === s.section)
          return labels[s.section] === 'drop' && theirs ? { ...theirs } : s
        })
      }
  }
}

/** A vision in brief: enough for the taste profile to tell what Aden liked. */
export interface VisionSummary {
  name: string
  concept: string
  palette: string[]
  motifs: string[]
  dropIntensity: number
}

export const summarize = (p: VisionPlan): VisionSummary => ({
  name: p.name,
  concept: p.concept,
  palette: [...p.palette],
  motifs: [...p.motifs],
  dropIntensity: p.drop.intensity
})

/**
 * One choice Aden made, as recorded for the taste profile (V19). Undoing one later does not
 * take the record back: it is what Aden reached for, not what the vision ended up as.
 */
export type VisionChoice =
  | { kind: 'pick'; setId: number; index: number; picked: VisionSummary; passedOver: VisionSummary[] }
  | { kind: 'remix-note'; setId: number; note: string; before: VisionSummary; after: VisionSummary }
  | { kind: 'borrow'; setId: number; part: BorrowablePart; from: VisionSummary; into: VisionSummary }
  | { kind: 'override'; setId: number; field: OverrideField; planValue: unknown; value: unknown; vision: VisionSummary }

export type VisionChoiceKind = VisionChoice['kind']
export const VISION_CHOICE_KINDS: readonly VisionChoiceKind[] = ['pick', 'remix-note', 'borrow', 'override']

/** The record of a pick: the vision picked and the ones passed over. */
export function pickedChoice(visions: VisionPlan[], chosen: ChosenVision): VisionChoice {
  const { setId, index } = chosen.from
  return {
    kind: 'pick',
    setId,
    index,
    picked: summarize(visions[index]!),
    passedOver: visions.filter((_, i) => i !== index).map(summarize)
  }
}

/** What the plan says for an override's field, to record beside what Aden set. */
export function planValueOf(plan: VisionPlan, field: OverrideField): unknown {
  switch (field) {
    case 'palette':
      return plan.palette
    case 'motifsOff':
      return plan.motifs
    case 'dropIntensity':
      return plan.drop.intensity
    case 'words':
      return plan.type.words
  }
}

/** A choice as saved, with where and when. */
export interface RecordedChoice {
  id: number
  trackId: number
  choice: VisionChoice
  createdAt: string
}
