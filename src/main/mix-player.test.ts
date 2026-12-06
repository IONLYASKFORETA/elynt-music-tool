import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Section } from '../shared/analysis'
import type { LiveSet } from '../shared/live-set'
import type { Measurements, MixRun } from '../shared/mix-analysis'
import type { MixProject } from '../shared/mix-project'
import { defaultMixSetup, type MixSetup } from '../shared/mix-setup'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createMixPlayer, type MixPlayer } from './mix-player'
import { createTrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let trackId: number
let bounces: string
let refA: string
let refB: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-mix-player-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  trackId = createTrackLibrary(db).addFromMixdown(join(dir, 'SUPERFLY.wav')).id
  bounces = join(dir, 'Project', 'Elynt Bounces')
  mkdirSync(bounces, { recursive: true })
  writeFileSync(join(bounces, 'SUPERFLY Main.wav'), 'new mixdown')
  writeFileSync(join(bounces, 'SUPERFLY Main old.wav'), 'old mixdown')
  refA = join(dir, 'Big Tune.wav')
  refB = join(dir, 'Other Tune.mp3')
  writeFileSync(refA, 'reference a')
  writeFileSync(refB, 'reference b')
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function project(): MixProject {
  const liveSetPath = join(dir, 'Project', 'SUPERFLY.als')
  return {
    trackId,
    folder: join(dir, 'Project'),
    folderFound: true,
    liveSet: { path: liveSetPath, savedAt: '2026-11-01T10:00:00.000Z', read: { path: liveSetPath } as LiveSet, readError: null },
    bouncesFolderFound: true,
    bouncesFolder: bounces,
    mixdowns: [
      { path: join(bounces, 'SUPERFLY Main old.wav'), file: 'SUPERFLY Main old.wav', savedAt: '2026-11-01T09:00:00.000Z' },
      { path: join(bounces, 'SUPERFLY Main.wav'), file: 'SUPERFLY Main.wav', savedAt: '2026-11-01T11:00:00.000Z' }
    ],
    stems: [],
    unmatchedStems: [],
    unmatchedLiveTracks: [],
    staleBounces: null,
    readyToAnalyze: true
  }
}

function setup(): MixSetup {
  return {
    ...defaultMixSetup(trackId),
    referenceTracks: [
      { path: refA, title: 'Big Tune' },
      { path: refB, title: 'Other Tune' }
    ]
  }
}

function measured(integratedLufs: number): Measurements {
  return {
    durationSeconds: 200,
    sampleRate: 48000,
    channels: 2,
    integratedLufs,
    maxShortTermLufs: integratedLufs + 2,
    maxMomentaryLufs: integratedLufs + 3,
    loudnessRangeLu: 4,
    truePeakDbtp: -1,
    samplePeakDbfs: -1.2,
    plrDb: 8,
    crestFactorDb: 9,
    clipping: { runs: 0, longestRun: 0, clippedSamples: 0 },
    bandsDb: { sub: -6, low: -3, 'low-mid': -7, presence: -12, air: -15 }
  }
}

/** An Analyze of the newest mixdown at −9 LUFS, which measured reference A at −7 only. */
function run(overrides: { file?: string; ranAt?: string } = {}): MixRun {
  return {
    id: 1,
    trackId,
    liveSetPath: project().liveSet!.path,
    ranAt: overrides.ranAt ?? '2026-11-01T12:00:00.000Z',
    result: {
      liveSet: { creator: 'Ableton Live 12.1.5', minorVersion: '12.0_12117' },
      mixdown: { file: overrides.file ?? 'SUPERFLY Main.wav', ...measured(-9) },
      references: [{ path: refA, ...measured(-7) }],
      findings: [],
      fine: [],
      seconds: 0.9
    }
  }
}

const sections: Section[] = [
  { label: 'intro', start: 0, end: 30, startBar: 0, confidence: 0.9, source: 'heuristic' },
  { label: 'drop', start: 30, end: 60, startBar: 16, confidence: 0.8, source: 'heuristic' }
]

function player(options: { project?: MixProject | null; latest?: MixRun | null } = {}): MixPlayer {
  return createMixPlayer({
    db,
    openProject: async () => (options.project === undefined ? project() : options.project),
    setupOf: () => setup(),
    sectionsOf: () => sections,
    latestRun: () => (options.latest === undefined ? run() : options.latest)
  })
}

describe('the A/B player: what it plays and how loud', () => {
  it('plays the newest mixdown with the track sections, and each reference, with their measured loudness', async () => {
    const sources = await player().sources(trackId)
    expect(sources.mix).toEqual({
      file: 'SUPERFLY Main.wav',
      integratedLufs: -9,
      sections: [
        { label: 'intro', start: 0, end: 30 },
        { label: 'drop', start: 30, end: 60 }
      ]
    })
    expect(sources.references).toEqual([
      { index: 0, title: 'Big Tune', integratedLufs: -7, drop: null },
      { index: 1, title: 'Other Tune', integratedLufs: null, drop: null }
    ])
  })

  it('does not trust a loudness measured on another bounce or before a re-bounce', async () => {
    expect((await player({ latest: run({ file: 'SUPERFLY Main old.wav' }) }).sources(trackId)).mix?.integratedLufs).toBeNull()
    expect((await player({ latest: run({ ranAt: '2026-11-01T10:30:00.000Z' }) }).sources(trackId)).mix?.integratedLufs).toBeNull()
    expect((await player({ latest: null }).sources(trackId)).mix?.integratedLufs).toBeNull()
  })

  it('has nothing to play before a project folder with a mixdown', async () => {
    expect((await player({ project: null }).sources(trackId)).mix).toBeNull()
    expect((await player({ project: { ...project(), mixdowns: [] } }).sources(trackId)).mix).toBeNull()
  })

  it('reads the mixdown and references it lists, and nothing else', async () => {
    const p = player()
    expect(Buffer.from(await p.read(trackId, 'mix')).toString()).toBe('new mixdown')
    expect(Buffer.from(await p.read(trackId, 1)).toString()).toBe('reference b')
    await expect(p.read(trackId, 2)).rejects.toThrow(/no reference/i)
  })

  it('keeps a marked reference drop per track and reference, until it is cleared', async () => {
    const p = player()
    await p.markDrop(trackId, 1, 62.5)
    expect((await p.sources(trackId)).references[1]!.drop).toEqual({ start: 62.5 })
    expect((await p.sources(trackId)).references[0]!.drop).toBeNull()
    await p.markDrop(trackId, 1, 64)
    expect((await p.sources(trackId)).references[1]!.drop).toEqual({ start: 64 })
    await p.markDrop(trackId, 1, null)
    expect((await p.sources(trackId)).references[1]!.drop).toBeNull()
  })

  it('refuses a drop mark that is not a time', async () => {
    await expect(player().markDrop(trackId, 0, -3)).rejects.toThrow()
    await expect(player().markDrop(trackId, 0, Number.NaN)).rejects.toThrow()
  })
})
