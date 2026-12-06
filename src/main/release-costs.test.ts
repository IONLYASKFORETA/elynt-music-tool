import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUsageLog, type UsageEntry, type UsageLog } from './claude'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createProfileStore } from './profile'
import { releaseCosts } from './release-costs'
import { createReleaseStore, type ReleaseStore } from './releases'
import { createTrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let releases: ReleaseStore
let usage: UsageLog
let first: number
let second: number

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-release-costs-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  const tracks = createTrackLibrary(db)
  const profile = createProfileStore(db)
  releases = createReleaseStore(db, { tracks, profile, now: () => new Date('2026-11-16T12:00:00.000Z') })
  usage = createUsageLog(db)
  first = releases.start({ trackId: tracks.addFromMixdown('D:\\Music\\Neon Rain.wav').id, releaseDay: '2027-01-15' }).release.id
  second = releases.start({ trackId: tracks.addFromMixdown('D:\\Music\\Glass Sky.wav').id, releaseDay: '2027-03-05' }).release.id
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const call = (releaseId: number | null, costUsd: number, tool: UsageEntry['tool'] = 'release'): UsageEntry => ({
  calledAt: '2026-11-16T12:00:00.000Z',
  tool,
  trackId: null,
  releaseId,
  tier: 'fast',
  model: 'claude-haiku',
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd
})

describe('releaseCosts', () => {
  it('totals the API cost logged against each release, newest release first', () => {
    usage.record(call(first, 0.02))
    usage.record(call(first, 0.03))
    usage.record(call(second, 0.5))
    usage.record(call(null, 9, 'visualizer'))

    const costs = releaseCosts({ releases, usage })

    expect(costs.map((c) => [c.trackTitle, c.releaseDay, Number(c.costUsd.toFixed(4))])).toEqual([
      ['Glass Sky', '2027-03-05', 0.5],
      ['Neon Rain', '2027-01-15', 0.05]
    ])
    expect(costs[0]!.releaseId).toBe(second)
  })

  it('shows a release with no calls yet at no cost', () => {
    expect(releaseCosts({ releases, usage }).map((c) => c.costUsd)).toEqual([0, 0])
  })
})
