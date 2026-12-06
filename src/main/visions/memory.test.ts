import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyOverrides, pickedChoice, type ChosenVision } from '../../shared/vision-choices'
import type { VisionPlan } from '../../shared/vision-plan'
import { openSuiteDatabase, type SuiteDatabase } from '../db/database'
import { createTrackLibrary, type TrackLibrary } from '../tracks'
import { createSeriesStore, createTasteStore, createVisionMemory, type SeriesStore, type TasteStore } from './memory'
import { createVisionStore, type VisionStore } from './store'

const visions = (JSON.parse(readFileSync(join(import.meta.dirname, 'recorded', 'three-visions.json'), 'utf8')) as { visions: VisionPlan[] }).visions

let dir: string
let db: SuiteDatabase
let tracks: TrackLibrary
let store: VisionStore
let taste: TasteStore
let series: SeriesStore
let clockAt = 0
const now = () => new Date(Date.UTC(2026, 10, 16, 12, 0, clockAt++))

const addTrack = (name: string) => {
  const file = join(dir, `${name}.wav`)
  writeFileSync(file, '')
  return tracks.addFromMixdown(file).id
}

/** Picks vision `index` of a fresh set for the track, as the window does: saved and recorded. */
const pick = (trackId: number, index: number, overrides: ChosenVision['overrides'] = {}) => {
  const set = store.saveSet({ trackId, brief: '', questions: [], answers: {}, visions, attempts: 1, costUsd: 0 })
  const chosen: ChosenVision = { from: { setId: set.id, index }, plan: visions[index]!, overrides }
  store.saveWorking(trackId, { sections: [], chosen }, chosen.from)
  store.recordChoice(trackId, pickedChoice(visions, chosen))
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  tracks = createTrackLibrary(db)
  store = createVisionStore(db, now)
  taste = createTasteStore(db, () => store.choices().map((c) => c.choice))
  series = createSeriesStore(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('the taste profile', () => {
  it('starts empty', () => {
    expect(taste.get()).toEqual({ learned: [], edits: { ownWords: '', hidden: [] }, text: '', choiceCount: 0 })
  })

  it('updates from picks as they are recorded', () => {
    const a = addTrack('SUPERFLY')
    const b = addTrack('flip')
    pick(a, 0)
    pick(b, 0)
    const profile = taste.get()
    expect(profile.choiceCount).toBe(2)
    expect(profile.learned.map((l) => l.text)).toContain(`Leans toward the motif "${visions[0]!.motifs[0]}".`)
    expect(profile.text).toContain(visions[0]!.motifs[0])
  })

  it('keeps Aden’s edits across restarts and respects them in the text', () => {
    const a = addTrack('SUPERFLY')
    pick(a, 0)
    pick(a, 0)
    const line = taste.get().learned[0]!
    taste.edit({ ownWords: 'Never pink.', hidden: [line.key] })

    db.close()
    db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
    store = createVisionStore(db, now)
    const reopened = createTasteStore(db, () => store.choices().map((c) => c.choice)).get()
    expect(reopened.edits).toEqual({ ownWords: 'Never pink.', hidden: [line.key] })
    expect(reopened.text).toContain('Never pink.')
    expect(reopened.text).not.toContain(line.text)
  })

  it('refuses edits that are not words and keys', () => {
    expect(() => taste.edit({ ownWords: 3, hidden: [] } as never)).toThrow()
  })
})

describe('series', () => {
  it('groups tracks under a name, one series per track', () => {
    const a = addTrack('ANGEL 1')
    const b = addTrack('ANGEL 2')
    const ep = series.create('ANGEL EP')
    series.assign(a, ep.id)
    series.assign(b, ep.id)

    expect(series.list()).toEqual([{ id: ep.id, name: 'ANGEL EP', trackIds: [a, b] }])
    expect(series.seriesOf(a)).toEqual({ id: ep.id, name: 'ANGEL EP', trackIds: [a, b] })

    const other = series.create('Singles')
    series.assign(a, other.id)
    expect(series.seriesOf(b)!.trackIds).toEqual([b])
    series.assign(a, null)
    expect(series.seriesOf(a)).toBeNull()
  })

  it('refuses a blank name and a series that does not exist', () => {
    const a = addTrack('ANGEL 1')
    expect(() => series.create('  ')).toThrow(/name/)
    expect(() => series.assign(a, 999)).toThrow()
  })

  it('lets tracks go when a series is removed', () => {
    const a = addTrack('ANGEL 1')
    const ep = series.create('ANGEL EP')
    series.assign(a, ep.id)
    series.remove(ep.id)
    expect(series.list()).toEqual([])
    expect(series.seriesOf(a)).toBeNull()
  })
})

describe('what vision generation remembers', () => {
  const memoryFor = (trackId: number) => createVisionMemory({ store, tracks, taste, series })(trackId)

  it("remembers other tracks' picked visions as they stand, overrides on, newest first, to avoid", () => {
    const a = addTrack('SUPERFLY')
    const b = addTrack('flip')
    const now = addTrack('THE WAY I')
    pick(a, 0)
    pick(b, 1, { palette: ['#000000', '#ffffff', '#ff0000'] })

    const memory = memoryFor(now)
    expect(memory.earlier.map((e) => e.title)).toEqual(['flip', 'SUPERFLY'])
    expect(memory.earlier[0]!.vision.palette).toEqual(applyOverrides(visions[1]!, { palette: ['#000000', '#ffffff', '#ff0000'] }).palette)
    expect(memory.series).toBeNull()
  })

  it('leaves out the track itself and tracks with no pick', () => {
    const a = addTrack('SUPERFLY')
    addTrack('flip')
    pick(a, 0)
    expect(memoryFor(a).earlier).toEqual([])
  })

  it("gives a series track its series' visions as the family, and only the others to avoid", () => {
    const one = addTrack('ANGEL 1')
    const two = addTrack('ANGEL 2')
    const single = addTrack('SUPERFLY')
    const ep = series.create('ANGEL EP')
    series.assign(one, ep.id)
    series.assign(two, ep.id)
    pick(one, 2)
    pick(single, 0)

    const memory = memoryFor(two)
    expect(memory.series).toEqual({ name: 'ANGEL EP', family: [{ title: 'ANGEL 1', vision: expect.objectContaining({ name: visions[2]!.name }) }] })
    expect(memory.earlier.map((e) => e.title)).toEqual(['SUPERFLY'])
  })

  it('carries the taste profile in plain words', () => {
    taste.edit({ ownWords: 'Never pink.', hidden: [] })
    expect(memoryFor(addTrack('x')).taste).toContain('Never pink.')
  })
})
