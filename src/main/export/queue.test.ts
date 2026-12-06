import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Section, TrackAnalysis } from '../../shared/analysis'
import { DEFAULT_EXPORT_PRESETS, parseExportPresets } from '../../shared/export-presets'
import type { QueuedExport } from '../../shared/export-queue'
import { openSuiteDatabase, type SuiteDatabase } from '../db/database'
import { createTrackLibrary, type TrackLibrary } from '../tracks'
import { createExportQueue, exportFileName, type ExportQueueOptions } from './queue'

let dir: string
let db: SuiteDatabase
let tracks: TrackLibrary
let analyses: Map<number, TrackAnalysis>
let changes: QueuedExport[]
let noVision: Set<number>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-queue-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  tracks = createTrackLibrary(db)
  analyses = new Map()
  changes = []
  noVision = new Set()
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function analysis(): TrackAnalysis {
  const beat = 60 / 128
  const beats = Array.from({ length: 400 }, (_, i) => i * beat)
  const section = (label: Section['label'], start: number, end: number): Section => ({ label, start, end, startBar: 0, confidence: 1, source: 'heuristic' })
  return {
    analyzerVersion: 1,
    durationSeconds: 180,
    bpm: 128,
    beatsPerBar: 4,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    beatSource: 'dsp',
    constantTempo: true,
    sections: [section('intro', 0, 30), section('build', 30, 60), section('drop', 60, 120), section('outro', 120, 180)],
    energy: { hz: 1, values: [] },
    mood: { label: 'dark', arousal: 0, valence: 0, key: null, keyConfidence: 0, source: 'heuristic' },
    notes: [],
    seconds: 0
  }
}

function queue(overrides: Partial<ExportQueueOptions> = {}) {
  return createExportQueue({
    db,
    tracks,
    analysisFor: (id) => analyses.get(id) ?? null,
    hasVision: (id) => !noVision.has(id),
    presets: () => DEFAULT_EXPORT_PRESETS,
    outputDir: join(dir, 'Videos'),
    onChange: (item) => changes.push(item),
    ...overrides
  })
}

function analysedTrack(name = 'Neon Drive.wav') {
  const track = tracks.addFromMixdown(join(dir, name))
  analyses.set(track.id, analysis())
  return track
}

describe('the export queue', () => {
  it('takes a request from another tool: a track, moments and formats, one render each', () => {
    const track = analysedTrack()
    const q = queue()
    const items = q.add({
      trackId: track.id,
      requestedBy: 'release-assistant',
      renders: [
        { preset: 'vertical', length: 15, variant: 'clean', moment: { kind: 'drop', leadInSeconds: 2 } },
        { preset: 'vertical', length: 30, variant: 'clean', moment: { kind: 'section', index: 1 } },
        { preset: 'canvas', length: 'loop', variant: 'clean' }
      ]
    })
    expect(items).toHaveLength(3)
    expect(items.every((i) => i.status === 'queued' && i.trackId === track.id && i.requestedBy === 'release-assistant')).toBe(true)
    // One request is one batch, so the tool that asked can find its clips again.
    expect(new Set(items.map((i) => i.batch)).size).toBe(1)
    expect(q.list({ batch: items[0]!.batch })).toHaveLength(3)
    expect(items.map((i) => i.plan.startSeconds)).toEqual([58, 30, 60])
    expect(changes).toHaveLength(3)
  })

  it('refuses the whole request, adding nothing, when any render is impossible', () => {
    const track = analysedTrack()
    const q = queue()
    expect(() =>
      q.add({
        trackId: track.id,
        requestedBy: 'visualizer',
        renders: [
          { preset: 'vertical', length: 15, variant: 'clean' },
          { preset: 'youtube', length: 30, variant: 'clean' }
        ]
      })
    ).toThrow(/YouTube has no 30 s/)
    expect(q.list()).toEqual([])
  })

  it('needs the track and its analysis, since cuts and loops sit on its sections and bars', () => {
    const q = queue()
    expect(() => q.add({ trackId: 42, requestedBy: 'visualizer', renders: [{ preset: 'youtube', length: 'full', variant: 'clean' }] })).toThrow(
      /No track/
    )
    const track = tracks.addFromMixdown(join(dir, 'raw.wav'))
    expect(() =>
      q.add({ trackId: track.id, requestedBy: 'visualizer', renders: [{ preset: 'youtube', length: 'full', variant: 'clean' }] })
    ).toThrow(/analysis/)
    expect(() => q.add({ trackId: track.id, requestedBy: 'visualizer', renders: [] })).toThrow(/at least one/)
  })

  it("renders in the track's existing vision, so a track with none is refused with what to do first", () => {
    const track = analysedTrack()
    noVision.add(track.id)
    expect(() =>
      queue().add({ trackId: track.id, requestedBy: 'release-assistant', renders: [{ preset: 'vertical', length: 15, variant: 'clean' }] })
    ).toThrow(/needs a vision.*Visualizer/)
  })

  it('hands renders out oldest first, one at a time, each with its own file', () => {
    const track = analysedTrack()
    const q = queue()
    const [first, second] = q.add({
      trackId: track.id,
      requestedBy: 'visualizer',
      renders: [
        { preset: 'youtube', length: 'full', variant: 'clean' },
        { preset: 'square', length: 15, variant: 'titled' }
      ]
    })
    const claimed = q.claimNext()!
    expect(claimed.id).toBe(first!.id)
    expect(claimed.status).toBe('running')
    expect(claimed.outputPath).toBe(join(dir, 'Videos', 'Neon Drive', `Neon Drive - YouTube full length clean #${first!.id}.mp4`))
    // Only one renders at a time.
    expect(q.claimNext()).toBeNull()
    q.complete(claimed.id, { outputPath: claimed.outputPath!, bytes: 1234 })
    expect(q.claimNext()!.id).toBe(second!.id)
  })

  it('reports progress and attaches finished files to the track', () => {
    const track = analysedTrack()
    const other = analysedTrack('Other.wav')
    const q = queue()
    q.add({ trackId: track.id, requestedBy: 'visualizer', renders: [{ preset: 'vertical', length: 15, variant: 'clean' }] })
    q.add({ trackId: other.id, requestedBy: 'visualizer', renders: [{ preset: 'vertical', length: 15, variant: 'clean' }] })
    const claimed = q.claimNext()!
    q.progress(claimed.id, 450)
    expect(q.list({ trackId: track.id })[0]).toMatchObject({ framesDone: 450, status: 'running' })
    expect(changes.at(-1)).toMatchObject({ id: claimed.id, framesDone: 450 })
    q.complete(claimed.id, { outputPath: claimed.outputPath!, bytes: 99 })
    const files = q.files(track.id)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ status: 'done', outputPath: claimed.outputPath, bytes: 99, framesDone: 900, preset: 'vertical' })
    expect(q.files(other.id)).toEqual([])
  })

  it('keeps a failure with its reason, and can try it again', () => {
    const track = analysedTrack()
    const q = queue()
    const [item] = q.add({ trackId: track.id, requestedBy: 'visualizer', renders: [{ preset: 'square', length: 30, variant: 'clean' }] })
    q.claimNext()
    q.fail(item!.id, 'NVENC is busy')
    expect(q.list()[0]).toMatchObject({ status: 'failed', error: 'NVENC is busy' })
    q.retry(item!.id)
    expect(q.claimNext()).toMatchObject({ id: item!.id, status: 'running', error: null, framesDone: 0 })
  })

  it('cancels a waiting or running render, and ignores what its renderer reports after', () => {
    const track = analysedTrack()
    const q = queue()
    const [a, b] = q.add({
      trackId: track.id,
      requestedBy: 'visualizer',
      renders: [
        { preset: 'square', length: 15, variant: 'clean' },
        { preset: 'square', length: 30, variant: 'clean' }
      ]
    })
    q.claimNext()
    expect(q.cancel(a!.id).status).toBe('cancelled')
    q.complete(a!.id, { outputPath: 'x.mp4', bytes: 1 })
    expect(q.files(track.id)).toEqual([])
    q.cancel(b!.id)
    expect(q.claimNext()).toBeNull()
  })

  it('puts renders interrupted by a quit back in line when the app starts', () => {
    const track = analysedTrack()
    queue().add({ trackId: track.id, requestedBy: 'visualizer', renders: [{ preset: 'square', length: 15, variant: 'clean' }] })
    queue().claimNext()
    const reopened = queue()
    expect(reopened.list()[0]).toMatchObject({ status: 'queued', framesDone: 0 })
    expect(reopened.claimNext()).not.toBeNull()
  })

  it('plans with the presets as they are when the render is queued', () => {
    const track = analysedTrack()
    const json = JSON.parse(JSON.stringify(DEFAULT_EXPORT_PRESETS))
    json.presets.square.videoMbps = 9
    const q = queue({ presets: () => parseExportPresets(json) })
    const [item] = q.add({ trackId: track.id, requestedBy: 'visualizer', renders: [{ preset: 'square', length: 15, variant: 'clean' }] })
    expect(item!.plan.videoBitrate).toBe(9_000_000)
  })
})

describe('export file names', () => {
  it('name the track, preset, length and variant, safe for Windows', () => {
    expect(exportFileName('Neon: Drive?', 'Vertical', { preset: 'vertical', length: 30, variant: 'titled' }, 61.5, 7)).toBe(
      'Neon_ Drive_ - Vertical 30 s titled at 1m01s #7.mp4'
    )
  })
})
