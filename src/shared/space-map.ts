import type { Finding } from './mix-analysis'
import type { BandId, Range } from './mix-setup'

/**
 * The space map (M5; GLOSSARY.md: Space, Space map): the 5 bands x mid/side, which Live track fills
 * each space and which spaces have problems. The helper's mix.analyze builds it
 * (helper/src/elynt_helper/mix/space.py); keep the two in step.
 */

export type Zone = 'mid' | 'side'

/** One stem's share of a space's energy (0 to 1). */
export interface StemShare {
  /** Null when the stem matched no Live track. */
  liveTrack: string | null
  file: string
  /** The Live track, or the file name when there is none. */
  name: string
  share: number
}

export type SpaceProblemKind = 'collision' | 'too-wide' | 'too-narrow'

export interface SpaceProblem {
  kind: SpaceProblemKind
  /** The Live tracks behind it, biggest share first. */
  liveTracks: string[]
  title: string
  detail: string
}

export interface SpaceCell {
  /** "<band>-<zone>", e.g. "sub-side": what findings name in their `space`. */
  id: string
  band: BandId
  zone: Zone
  /** The mixdown's energy in this space against its whole energy (dB). */
  energyDb: number
  /** Biggest first. Empty when no stems were bounced. */
  shares: StemShare[]
  /** The name of the stem with the biggest share, or null. */
  leader: string | null
  /** Side cells only: the mixdown's side level against its mid level in this band (dB). */
  sideMinusMidDb: number | null
  /** Side cells only: the same for the references (their average), or null without references. */
  referenceSideMinusMidDb: number | null
  /** Side cells only: where side-vs-mid should sit. */
  target: Range | null
  /** True for side cells judged against the rough table because there are no references. */
  rough: boolean
  problems: SpaceProblem[]
}

export interface SpaceMap {
  bands: BandId[]
  /** Mid cells then side cells, each in band order. */
  cells: SpaceCell[]
  /** Ids of the cells with problems. */
  flagged: string[]
}

/** One cell as the grid draws it. */
export interface GridCell {
  cell: SpaceCell
  /** It has problems of its own, or a finding names it. */
  highlighted: boolean
  /** How many findings name it. */
  findings: number
}

export interface GridRow {
  band: BandId
  mid: GridCell
  side: GridCell
}

/** The grid as drawn: high bands at the top, mid on the left and side on the right. */
export function spaceRows(map: SpaceMap, findings: Pick<Finding, 'space'>[]): GridRow[] {
  const grid = (band: BandId, zone: Zone): GridCell => {
    const cell = map.cells.find((c) => c.band === band && c.zone === zone)!
    const count = findings.filter((f) => f.space.includes(cell.id)).length
    return { cell, highlighted: cell.problems.length > 0 || count > 0, findings: count }
  }
  return [...map.bands].reverse().map((band) => ({ band, mid: grid(band, 'mid'), side: grid(band, 'side') }))
}

/** The findings in one space (a tapped cell), or all of them when none is picked. */
export function findingsInSpace<F extends Pick<Finding, 'space'>>(findings: F[], spaceId: string | null): F[] {
  return spaceId === null ? findings : findings.filter((f) => f.space.includes(spaceId))
}
