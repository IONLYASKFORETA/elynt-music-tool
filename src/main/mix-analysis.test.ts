import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LiveSet } from '../shared/live-set'
import type { MixAnalyzeParams, MixAnalyzeResult } from '../shared/mix-analysis'
import type { MixProject } from '../shared/mix-project'
import { defaultMixSetup, type MixSetup } from '../shared/mix-setup'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createMixAnalyzer, type MixAnalyzer } from './mix-analysis'
import { createTrackLibrary, type TrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let tracks: TrackLibrary
let trackId: number

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-mix-analysis-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  tracks = createTrackLibrary(db)
  trackId = tracks.addFromMixdown('C:\\Bounces\\SUPERFLY.wav').id
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const liveSetPath = 'D:\\SUPERFLY Project\\SUPERFLY.als'

function project(): MixProject {
  const bounces = 'D:\\SUPERFLY Project\\Elynt Bounces'
  return {
    trackId,
    folder: 'D:\\SUPERFLY Project',
    folderFound: true,
    liveSet: { path: liveSetPath, savedAt: '2026-11-01T10:00:00.000Z', read: { path: liveSetPath } as LiveSet, readError: null },
    bouncesFolderFound: true,
    bouncesFolder: bounces,
    mixdowns: [{ path: `${bounces}\\SUPERFLY Main.wav`, file: 'SUPERFLY Main.wav', savedAt: '2026-11-01T11:00:00.000Z' }],
    stems: [],
    unmatchedStems: [],
    unmatchedLiveTracks: [],
    staleBounces: null,
    readyToAnalyze: true
  }
}

/** A recorded helper answer: a mix with no headroom. */
function hotMix(params: MixAnalyzeParams): MixAnalyzeResult {
  const measurements = {
    durationSeconds: 300,
    sampleRate: 48000,
    channels: 2,
    integratedLufs: -8,
    maxShortTermLufs: -6.5,
    maxMomentaryLufs: -5.9,
    loudnessRangeLu: 4.2,
    truePeakDbtp: -0.4,
    samplePeakDbfs: -0.6,
    plrDb: 7.6,
    crestFactorDb: 9.1,
    clipping: { runs: 0, longestRun: 0, clippedSamples: 0 },
    bandsDb: { sub: -6, low: -3, 'low-mid': -7, presence: -12, air: -15 }
  }
  return {
    liveSet: { creator: 'Ableton Live 12.1.5', minorVersion: '12.0_12117' },
    mixdown: { file: params.mixdown, ...measurements },
    references: params.references.map((path) => ({ path, ...measurements })),
    findings: [
      {
        id: 'headroom.peaks-too-hot',
        check: 'headroom',
        step: 'Headroom',
        space: [],
        liveTrack: 'Main',
        where: 'Main',
        title: 'Mix peaks are too hot to master',
        detail: 'Peaks reach −0.4 dBTP.',
        measured: { label: 'Mix true peak', unit: 'dBTP', value: -0.4 },
        target: { min: -6, max: -3 },
        confidence: 'measured'
      }
    ],
    fine: [],
    seconds: 0.9
  }
}

function analyzer(options: { project?: MixProject | null; setup?: MixSetup | null; calls?: MixAnalyzeParams[] } = {}): MixAnalyzer {
  let tick = 0
  return createMixAnalyzer({
    db,
    openProject: async () => (options.project === undefined ? project() : options.project),
    setupOf: () => options.setup ?? null,
    sectionsOf: () => null,
    analyze: async (params) => {
      options.calls?.push(params)
      return hotMix(params)
    },
    toHelperPath: (path) => `/mnt/${path}`,
    now: () => new Date(Date.UTC(2026, 10, 20, 12, 0, tick++))
  })
}

describe('the Mix & Master analyzer: one Analyze, saved per track', () => {
  it('runs the helper on the project and saves the findings against the track', async () => {
    const run = await analyzer().run(trackId)
    expect(run.trackId).toBe(trackId)
    expect(run.liveSetPath).toBe(liveSetPath)
    expect(run.ranAt).toBe('2026-11-20T12:00:00.000Z')
    expect(run.result.findings.map((f) => f.id)).toEqual(['headroom.peaks-too-hot'])
    expect(analyzer().latest(trackId)).toEqual(run)
  })

  it('hands the helper paths as it sees them, and gives back the app’s reference paths', async () => {
    const calls: MixAnalyzeParams[] = []
    const setup = { ...defaultMixSetup(trackId), referenceTracks: [{ path: 'D:\\Refs\\Big Tune.wav', title: 'Big Tune' }] }
    const run = await analyzer({ calls, setup }).run(trackId)
    expect(calls[0]!.liveSetPath).toBe(`/mnt/${liveSetPath}`)
    expect(calls[0]!.references).toEqual(['/mnt/D:\\Refs\\Big Tune.wav'])
    expect(run.result.references[0]!.path).toBe('D:\\Refs\\Big Tune.wav')
  })

  it('latest is the newest run', async () => {
    const a = analyzer()
    await a.run(trackId)
    const second = await a.run(trackId)
    expect(a.latest(trackId)?.id).toBe(second.id)
  })

  it('has no run before the first Analyze', () => {
    expect(analyzer().latest(trackId)).toBeNull()
  })

  it('refuses to run before a project folder is picked', async () => {
    await expect(analyzer({ project: null }).run(trackId)).rejects.toThrow(/project folder/i)
  })

  it('refuses with the reason when there is no mixdown', async () => {
    await expect(analyzer({ project: { ...project(), mixdowns: [] } }).run(trackId)).rejects.toThrow(/mixdown/i)
  })
})

describe('the space map (M5): what Analyze sends for it', () => {
  const bounces = 'D:\\SUPERFLY Project\\Elynt Bounces'
  const stem = (file: string, liveTrack: string | null) => ({ path: `${bounces}\\${file}`, file, savedAt: '2026-11-01T11:00:00.000Z', liveTrack })
  const track = (name: string, kind: 'audio' | 'midi' | 'group') => ({ name, kind }) as LiveSet['tracks'][number]

  it('sends every stem with its Live track, leaving out group tracks (their bounce holds their Live tracks again)', async () => {
    const calls: MixAnalyzeParams[] = []
    const withStems: MixProject = {
      ...project(),
      liveSet: {
        ...project().liveSet!,
        read: { path: liveSetPath, tracks: [track('Kick', 'audio'), track('Low End', 'group'), track('Bass', 'midi')], returns: [] } as unknown as LiveSet
      },
      stems: [stem('SUPERFLY Kick.wav', 'Kick'), stem('SUPERFLY Low End.wav', 'Low End'), stem('SUPERFLY Bass.wav', 'Bass'), stem('Mystery.wav', null)]
    }
    await analyzer({ calls, project: withStems }).run(trackId)
    expect(calls[0]!.stems).toEqual([
      { file: 'SUPERFLY Kick.wav', liveTrack: 'Kick' },
      { file: 'SUPERFLY Bass.wav', liveTrack: 'Bass' },
      { file: 'Mystery.wav', liveTrack: null }
    ])
  })

  it('sends the side-vs-mid targets the space map falls back on without references', async () => {
    const calls: MixAnalyzeParams[] = []
    await analyzer({ calls }).run(trackId)
    expect(calls[0]!.targets.sideMinusMidDb.sub.max).toBe(-20)
    expect(calls[0]!.targets.sideMinusMidDb.presence).toEqual({ min: -24, max: -4 })
  })
})
