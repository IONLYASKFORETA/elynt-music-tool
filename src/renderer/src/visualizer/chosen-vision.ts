import type { Section } from '../../../shared/analysis'
import {
  applyOverrides,
  borrowPart,
  OVERRIDE_FIELDS,
  OVERRIDE_OF_PART,
  overridesProblem,
  pickedChoice,
  planValueOf,
  summarize,
  type BorrowablePart,
  type ChosenVision,
  type VisionChoice,
  type VisionOverrides
} from '../../../shared/vision-choices'
import type { VisionPlan } from '../../../shared/vision-plan'
import type { BeatGrid } from './beat-grid'
import type { Vision } from './vision'
import { buildVision } from './vision-build'

/** The track as analysed: what a vision plan is built onto. */
export interface TrackShape {
  sections: Section[]
  durationSeconds: number
  grid: BeatGrid
}

/** The set a vision is picked from: its id and its three visions. */
export interface PickableSet {
  id: number
  visions: VisionPlan[]
}

/**
 * Pick, remix and light overrides (V11) as steps on the working vision. Each step returns the
 * next vision, which the editor shows through its history (V15), so every one can be undone; the
 * pick, its remixes and the overrides travel inside the vision as `chosen`. Scenes are rebuilt
 * from the picked plan with the overrides on top, keeping the moments, transitions and the
 * whole-video intensity already set.
 */

/** Picks one of a set's visions: it becomes the track's vision. */
export function pickVision(set: PickableSet, index: number, track: TrackShape): { vision: Vision; choice: VisionChoice } {
  const plan = set.visions[index]
  if (!plan) throw new Error(`There is no vision ${index + 1} to pick.`)
  const chosen: ChosenVision = { from: { setId: set.id, index }, plan, overrides: {} }
  return { vision: fromChosen(chosen, track), choice: pickedChoice(set.visions, chosen) }
}

/** Applies light overrides on top of the earlier ones, recording one choice per field changed. */
export function overrideChosen(vision: Vision, patch: VisionOverrides, track: TrackShape): { vision: Vision; choices: VisionChoice[] } {
  const chosen = chosenOf(vision)
  const problem = overridesProblem(patch)
  if (problem) throw new Error(problem)
  const overrides = { ...chosen.overrides, ...patch }
  const next = { ...chosen, overrides }
  const shown = summarize(applyOverrides(chosen.plan, overrides))
  const choices = OVERRIDE_FIELDS.filter((f) => f in patch).map(
    (field): VisionChoice => ({ kind: 'override', setId: chosen.from.setId, field, planValue: planValueOf(chosen.plan, field), value: patch[field], vision: shown })
  )
  return { vision: fromChosen(next, track, vision), choices }
}

/**
 * A remix by borrowing `part` from vision `donorIndex` of the set. Borrowing a part clears
 * Aden's override of it, so what was borrowed shows.
 */
export function borrowInto(
  vision: Vision,
  set: PickableSet,
  donorIndex: number,
  part: BorrowablePart,
  track: TrackShape
): { vision: Vision; choice: VisionChoice } {
  const chosen = chosenOf(vision)
  const donor = set.visions[donorIndex]
  if (!donor) throw new Error(`There is no vision ${donorIndex + 1} to borrow from.`)
  const plan = borrowPart(chosen.plan, donor, part, track.sections.map((s) => s.label))
  const { [OVERRIDE_OF_PART[part]]: _cleared, ...overrides } = chosen.overrides
  const next: ChosenVision = { ...chosen, plan, overrides }
  return {
    vision: fromChosen(next, track, vision),
    choice: { kind: 'borrow', setId: chosen.from.setId, part, from: summarize(donor), into: summarize(chosen.plan) }
  }
}

/** A remix by note: Claude's fresh plan in place of the picked one, the overrides kept on top. */
export function remixChosen(vision: Vision, plan: VisionPlan, track: TrackShape): Vision {
  const chosen = chosenOf(vision)
  return fromChosen({ ...chosen, plan }, track, vision)
}

function chosenOf(vision: Vision): ChosenVision {
  if (!vision.chosen) throw new Error('Pick one of the three visions first.')
  return vision.chosen
}

function fromChosen(chosen: ChosenVision, track: TrackShape, keep?: Vision): Vision {
  const built = buildVision(applyOverrides(chosen.plan, chosen.overrides), track.sections, track.durationSeconds, track.grid)
  return {
    ...built,
    moments: keep ? [...keep.moments] : built.moments,
    sections: built.sections.map((s, i) => {
      const kept = keep?.sections[i]
      return { ...s, transition: kept?.transition ?? s.transition, ...(kept?.intensity !== undefined && { intensity: kept.intensity }) }
    }),
    ...(keep?.intensity !== undefined && { intensity: keep.intensity }),
    chosen
  }
}
