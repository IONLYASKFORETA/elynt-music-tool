import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Section, TrackAnalysis } from '../shared/analysis'
import { DEFAULT_EXPORT_PRESETS } from '../shared/export-presets'
import { suggestMoments } from '../shared/promo-clips'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createExportQueue, type ExportQueue } from './export/queue'
import { createProfileStore } from './profile'
import { createPromoClipStore, type PromoClipStore } from './promo-clips'
import { createReleaseStore } from './releases'
import { createTrackLibrary, type TrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let tracks: TrackLibrary
let analyses: Map<number, TrackAnalysis>
let visions: Set<number>
let queue: ExportQueue
let store: PromoClipStore
let releaseId: number
let trackId: number

/** Started six weeks before a Friday release day, in Prep. */
const now = () => new Date('2026-12-04T10:00:00Z')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-promo-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  tracks = createTrackLibrary(db)
  analyses = new Map()
  visions = new Set()
  const profile = createProfileStore(db)
  const releases = createReleaseStore(db, { tracks, profile, now })
  queue = createExportQueue({
    db,
    tracks,
    analysisFor: (id) => analyses.get(id) ?? null,
    hasVision: (id) => visions.has(id),
    presets: () => DEFAULT_EXPORT_PRESETS,
    outputDir: join(dir, 'Videos'),
    now
  })
  store = createPromoClipStore(db, {
    releases,
    exportQueue: queue,
    analysisFor: (id) => analyses.get(id) ?? null,
    hasVision: (id) => visions.has(id),
    now
  })
  trackId = tracks.addFromMixdown(join(dir, 'Neon Drive.wav')).id
  releaseId = releases.start({ trackId, releaseDay: '2027-01-15' }).release.id
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function analysis(): TrackAnalysis {
  const beat = 60 / 128
  const beats = Array.from({ length: 500 }, (_, i) => i * beat)
  const section = (label: Section['label'], start: number, end: number): Section => ({ label, start, end, startBar: 0, confidence: 1, source: 'heuristic' })
  return {
    analyzerVersion: 1,
    durationSeconds: 210,
    bpm: 128,
    beatsPerBar: 4,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    beatSource: 'dsp',
    constantTempo: true,
    sections: [section('intro', 0, 30), section('build', 30, 60), section('drop', 60, 120), section('breakdown', 120, 150), section('outro', 150, 210)],
    energy: { hz: 1, values: [] },
    mood: { label: 'dark', arousal: 0, valence: 0, key: null, keyConfidence: 0, source: 'heuristic' },
    notes: [],
    seconds: 0
  } as TrackAnalysis
}

const ready = () => {
  analyses.set(trackId, analysis())
  visions.add(trackId)
}

describe('the promo clips of a release', () => {
  it('suggests moments from the track sections before anything is requested', () => {
    ready()
    const state = store.state(releaseId)
    expect(state.blocked).toBeNull()
    expect(state.request).toBeNull()
    expect(state.sections.map((s) => s.label)).toEqual(['intro', 'build', 'drop', 'breakdown', 'outro'])
    expect(state.suggested).toEqual({ moments: suggestMoments(analysis()), snippet: 0, titled: false })
  })

  it('explains that the track needs a vision first, and queues nothing when asked anyway', () => {
    analyses.set(trackId, analysis())
    expect(store.state(releaseId).blocked).toMatch(/needs a vision/)
    expect(() => store.request(releaseId, { moments: suggestMoments(analysis()), snippet: 0, titled: false })).toThrow(/needs a vision/)
    expect(queue.list()).toEqual([])
    expect(store.state(releaseId).request).toBeNull()
  })

  it('explains that the track needs its analysis first', () => {
    visions.add(trackId)
    expect(store.state(releaseId)).toMatchObject({ blocked: expect.stringMatching(/analysis/), sections: [], suggested: { moments: [] } })
  })

  it('sends one request with the track, the moments and the formats to the export queue', () => {
    ready()
    const moments = suggestMoments(analysis())
    const state = store.request(releaseId, { moments, snippet: 0, titled: false })

    const queued = queue.list({ trackId })
    expect(queued).toHaveLength(7)
    expect(queued.every((q) => q.requestedBy === 'release-assistant' && q.batch === state.request!.batch)).toBe(true)
    expect(queued.filter((q) => q.preset === 'vertical').map((q) => q.spec.length)).toEqual([15, 30, 15, 30, 15, 30])
    // One audio snippet (the drop with its lead-in), each clip in its own moment's look.
    expect(new Set(queued.filter((q) => q.preset === 'vertical').map((q) => q.plan.startSeconds))).toEqual(new Set([58]))
    expect(queued.filter((q) => q.preset === 'vertical').map((q) => q.spec.look)).toEqual([undefined, 1, 3, undefined, 1, 3])
    expect(queued.filter((q) => q.preset === 'canvas')).toHaveLength(1)
    expect(state.request).toMatchObject({ moments, snippet: 0, titled: false, requestedAt: '2026-12-04T10:00:00.000Z' })
    expect(state.renders.map((r) => r.id)).toEqual(queued.map((q) => q.id))
    // What was sent is what the step offers again.
    expect(store.state(releaseId).suggested).toEqual({ moments, snippet: 0, titled: false })
  })

  it('attaches finished clips to the track and puts them on the posting steps', () => {
    ready()
    store.request(releaseId, { moments: suggestMoments(analysis()), snippet: 0, titled: false })
    for (let item = queue.claimNext(); item; item = queue.claimNext()) queue.complete(item.id, { outputPath: item.outputPath!, bytes: 1000 })

    expect(queue.files(trackId)).toHaveLength(7)
    const { videos } = store.state(releaseId)
    expect(videos['start-teasers']).toMatchObject({ kind: 'clip', clip: { status: 'done', preset: 'vertical' } })
    expect(videos['make-canvas']).toMatchObject({ kind: 'clip', clip: { preset: 'canvas' } })
  })

  it('a new request replaces the clips the steps show', () => {
    ready()
    const moments = suggestMoments(analysis())
    const first = store.request(releaseId, { moments, snippet: 0, titled: false })
    const second = store.request(releaseId, { moments: moments.slice(0, 2), snippet: 1, titled: true })
    expect(second.request!.batch).not.toBe(first.request!.batch)
    expect(second.renders.every((r) => r.batch === second.request!.batch)).toBe(true)
    expect(second.renders.filter((r) => r.spec.variant === 'titled')).toHaveLength(6)
  })

  it("takes the owner's own video on a step instead, and lets it go again", () => {
    ready()
    const state = store.attachOwn(releaseId, 'start-teasers', 'D:\\Footage\\studio take.mp4')
    expect(state.videos['start-teasers']).toEqual({ kind: 'own', path: 'D:\\Footage\\studio take.mp4' })
    expect(store.detachOwn(releaseId, 'start-teasers').videos['start-teasers']).toMatchObject({ kind: 'ideas' })
    expect(() => store.attachOwn(releaseId, 'no-such-step', 'D:\\x.mp4')).toThrow(/no step/)
    expect(() => store.attachOwn(releaseId, 'start-teasers', 'D:\\notes.txt')).toThrow(/video/)
  })

  it('posting days with no clip show self-filmed ideas', () => {
    ready()
    expect(store.state(releaseId).videos['daily-teasers']).toMatchObject({ kind: 'ideas', ideas: expect.arrayContaining([expect.objectContaining({ id: 'drop-reaction' })]) })
  })
})
