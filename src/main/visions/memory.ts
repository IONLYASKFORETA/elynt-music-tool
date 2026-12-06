import type { Series } from '../../shared/series'
import { describeTaste, learnTaste, NO_TASTE_EDITS, tasteEditsProblem, type TasteEdits, type TasteProfile } from '../../shared/taste-profile'
import { applyOverrides, summarize, type ChosenVision, type VisionChoice } from '../../shared/vision-choices'
import type { SuiteDatabase } from '../db/database'
import type { TrackLibrary } from '../tracks'
import type { RememberedVision, VisionMemory } from './propose'
import type { VisionStore } from './store'

/** The taste profile (V19): learned from every recorded choice, with Aden's edits on top. */
export interface TasteStore {
  get(): TasteProfile
  /** Replaces Aden's edits: his own words and the learned lines he hid. Throws for bad input. */
  edit(edits: TasteEdits): TasteProfile
}

export function createTasteStore(db: SuiteDatabase, choices: () => VisionChoice[], now: () => Date = () => new Date()): TasteStore {
  const read = db.prepare('SELECT own_words, hidden FROM taste_profile WHERE id = 1')
  const write = db.prepare(`
    INSERT INTO taste_profile (id, own_words, hidden, updated_at) VALUES (1, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET own_words = excluded.own_words, hidden = excluded.hidden, updated_at = excluded.updated_at
  `)
  const edits = (): TasteEdits => {
    const row = read.get() as { own_words: string; hidden: string } | undefined
    return row ? { ownWords: row.own_words, hidden: JSON.parse(row.hidden) } : { ...NO_TASTE_EDITS, hidden: [] }
  }
  const get = (): TasteProfile => {
    const all = choices()
    const learned = learnTaste(all)
    const e = edits()
    return { learned, edits: e, text: describeTaste(learned, e), choiceCount: all.length }
  }
  return {
    get,
    edit(input) {
      const problem = tasteEditsProblem(input)
      if (problem) throw new Error(problem)
      write.run(input.ownWords.trim(), JSON.stringify([...new Set(input.hidden)]), now().toISOString())
      return get()
    }
  }
}

/** Series of tracks (V19), such as an EP. */
export interface SeriesStore {
  list(): Series[]
  create(name: string): Series
  rename(id: number, name: string): Series
  /** Removes the series; its tracks are in none afterwards. */
  remove(id: number): void
  /** Puts a track in a series (leaving any other), or in none with null. */
  assign(trackId: number, seriesId: number | null): void
  seriesOf(trackId: number): Series | null
}

export function createSeriesStore(db: SuiteDatabase, now: () => Date = () => new Date()): SeriesStore {
  const insert = db.prepare('INSERT INTO series (name, created_at) VALUES (?, ?)')
  const all = db.prepare('SELECT id, name FROM series ORDER BY id')
  const byId = db.prepare('SELECT id, name FROM series WHERE id = ?')
  const setName = db.prepare('UPDATE series SET name = ? WHERE id = ?')
  const del = db.prepare('DELETE FROM series WHERE id = ?')
  const members = db.prepare('SELECT track_id FROM track_series WHERE series_id = ? ORDER BY rowid')
  const join = db.prepare(`
    INSERT INTO track_series (track_id, series_id) VALUES (?, ?)
    ON CONFLICT (track_id) DO UPDATE SET series_id = excluded.series_id
  `)
  const leave = db.prepare('DELETE FROM track_series WHERE track_id = ?')
  const ofTrack = db.prepare('SELECT series_id FROM track_series WHERE track_id = ?')

  const toSeries = (row: { id: number; name: string }): Series => ({
    id: row.id,
    name: row.name,
    trackIds: (members.all(row.id) as unknown as { track_id: number }[]).map((r) => r.track_id)
  })
  const get = (id: number) => {
    const row = byId.get(id) as { id: number; name: string } | undefined
    if (!row) throw new Error(`No series with id ${id}.`)
    return toSeries(row)
  }
  const cleanName = (name: string) => {
    const clean = name.trim()
    if (!clean) throw new Error('A series needs a name.')
    return clean
  }

  return {
    list: () => (all.all() as unknown as { id: number; name: string }[]).map(toSeries),
    create(name) {
      return get(Number(insert.run(cleanName(name), now().toISOString()).lastInsertRowid))
    },
    rename(id, name) {
      setName.run(cleanName(name), id)
      return get(id)
    },
    remove(id) {
      del.run(id)
    },
    assign(trackId, seriesId) {
      if (seriesId === null) {
        leave.run(trackId)
        return
      }
      get(seriesId)
      // Leaving first puts the track at the end of the new series' order.
      leave.run(trackId)
      join.run(trackId, seriesId)
    },
    seriesOf(trackId) {
      const row = ofTrack.get(trackId) as { series_id: number } | undefined
      return row ? get(row.series_id) : null
    }
  }
}

/** How many earlier tracks' visions Claude is shown to avoid, newest first. */
export const EARLIER_VISIONS_SHOWN = 12

export interface VisionMemoryDeps {
  store: Pick<VisionStore, 'workingVisions'>
  tracks: Pick<TrackLibrary, 'get'>
  taste: Pick<TasteStore, 'get'>
  series: Pick<SeriesStore, 'seriesOf'>
}

/**
 * What vision generation remembers for a track (V19): the taste profile, and every other track's
 * picked vision as it stands now (overrides on). Those in the track's series are its family
 * look; the rest are visions not to repeat.
 */
export function createVisionMemory({ store, tracks, taste, series }: VisionMemoryDeps): (trackId: number) => VisionMemory {
  return (trackId) => {
    const own = series.seriesOf(trackId)
    const inSeries = new Set(own?.trackIds ?? [])
    const family: RememberedVision[] = []
    const earlier: RememberedVision[] = []
    for (const w of store.workingVisions()) {
      if (w.trackId === trackId) continue
      const chosen = (w.vision as { chosen?: ChosenVision } | null)?.chosen
      const track = tracks.get(w.trackId)
      if (!chosen?.plan || !track) continue
      const remembered = { title: track.title, vision: summarize(applyOverrides(chosen.plan, chosen.overrides ?? {})) }
      if (inSeries.has(w.trackId)) family.push(remembered)
      else earlier.push(remembered)
    }
    return {
      taste: taste.get().text,
      earlier: earlier.slice(0, EARLIER_VISIONS_SHOWN),
      series: own ? { name: own.name, family } : null
    }
  }
}
