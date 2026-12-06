import { describe, expect, it } from 'vitest'
import type { Finding } from './mix-analysis'
import type { BandId } from './mix-setup'
import { findingsInSpace, spaceRows, type SpaceCell, type SpaceMap, type Zone } from './space-map'

function cell(band: BandId, zone: Zone, extra: Partial<SpaceCell> = {}): SpaceCell {
  return {
    id: `${band}-${zone}`,
    band,
    zone,
    energyDb: -10,
    shares: [],
    leader: null,
    sideMinusMidDb: null,
    referenceSideMinusMidDb: null,
    target: null,
    rough: false,
    problems: [],
    ...extra
  }
}

const BAND_IDS: BandId[] = ['sub', 'low', 'low-mid', 'presence', 'air']

function map(changed: SpaceCell[] = []): SpaceMap {
  const cells = (['mid', 'side'] as const).flatMap((zone) =>
    BAND_IDS.map((band) => changed.find((c) => c.band === band && c.zone === zone) ?? cell(band, zone))
  )
  return { bands: BAND_IDS, cells, flagged: cells.filter((c) => c.problems.length > 0).map((c) => c.id) }
}

function finding(id: string, space: string[]): Finding {
  return {
    id,
    check: 'test',
    step: 'Low space',
    space,
    liveTrack: 'Bass',
    where: 'Bass',
    title: id,
    detail: '',
    measured: { label: 'x', unit: 'dB', value: 0 },
    target: { min: 0, max: 1 },
    confidence: 'measured'
  }
}

describe('the space map grid', () => {
  it('lays the bands out top to bottom from air to sub, mid on the left and side on the right', () => {
    const rows = spaceRows(map(), [])
    expect(rows.map((r) => r.band)).toEqual(['air', 'presence', 'low-mid', 'low', 'sub'])
    expect(rows.map((r) => [r.mid.cell.id, r.side.cell.id])[4]).toEqual(['sub-mid', 'sub-side'])
  })

  it('highlights a cell with its own problems', () => {
    const wideSub = cell('sub', 'side', { problems: [{ kind: 'too-wide', liveTracks: ['Bass'], title: 'The sub is too wide', detail: '' }] })
    const rows = spaceRows(map([wideSub]), [])
    const sub = rows.find((r) => r.band === 'sub')!
    expect(sub.side.highlighted).toBe(true)
    expect(sub.mid.highlighted).toBe(false)
  })

  it('highlights a cell a finding names, and counts the findings in it', () => {
    const rows = spaceRows(map(), [finding('kick-bass', ['low-mid', 'sub-mid']), finding('headroom', [])])
    const low = rows.find((r) => r.band === 'low')!
    expect(low.mid.highlighted).toBe(true)
    expect(low.mid.findings).toBe(1)
    expect(rows.find((r) => r.band === 'low-mid')!.mid.highlighted).toBe(false)
  })
})

describe('tapping a space filters the findings', () => {
  const findings = [finding('headroom', []), finding('wide-sub', ['sub-side']), finding('kick-bass', ['sub-mid', 'low-mid'])]

  it('shows only the findings in that space', () => {
    expect(findingsInSpace(findings, 'sub-side').map((f) => f.id)).toEqual(['wide-sub'])
    expect(findingsInSpace(findings, 'low-mid').map((f) => f.id)).toEqual(['kick-bass'])
  })

  it('shows every finding when no space is picked', () => {
    expect(findingsInSpace(findings, null)).toHaveLength(3)
  })
})
