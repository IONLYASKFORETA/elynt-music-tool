import { describe, expect, it } from 'vitest'
import type { Section } from './analysis'
import type { LiveSet } from './live-set'
import { analyzeRequest } from './mix-analysis'
import type { MixProject } from './mix-project'
import { defaultMixSetup, type MixSetup } from './mix-setup'

const liveSet = { path: 'D:\\Music Projects\\SUPERFLY Project\\SUPERFLY.als', creator: 'Ableton Live 12.1.5' } as LiveSet

function project(overrides: Partial<MixProject> = {}): MixProject {
  const folder = 'D:\\Music Projects\\SUPERFLY Project'
  const bounces = `${folder}\\Elynt Bounces`
  return {
    trackId: 7,
    folder,
    folderFound: true,
    liveSet: { path: liveSet.path, savedAt: '2026-11-01T10:00:00.000Z', read: liveSet, readError: null },
    bouncesFolderFound: true,
    bouncesFolder: bounces,
    mixdowns: [{ path: `${bounces}\\SUPERFLY Main.wav`, file: 'SUPERFLY Main.wav', savedAt: '2026-11-01T11:00:00.000Z' }],
    stems: [],
    unmatchedStems: [],
    unmatchedLiveTracks: [],
    staleBounces: null,
    readyToAnalyze: true,
    ...overrides
  }
}

// Stands in for the WSL path translation, so the test sees which paths are translated.
const toHelperPath = (path: string) => `helper:${path}`

describe('analyzeRequest: what the app sends to the helper for one Analyze', () => {
  it('sends the Live Set, the bounce folder and its mixdown, with the mix peak target', () => {
    const request = analyzeRequest(project(), null, null, toHelperPath)
    expect(request).toEqual({
      ok: true,
      params: {
        liveSetPath: 'helper:D:\\Music Projects\\SUPERFLY Project\\SUPERFLY.als',
        bouncesFolder: 'helper:D:\\Music Projects\\SUPERFLY Project\\Elynt Bounces',
        mixdown: 'SUPERFLY Main.wav',
        references: [],
        targets: { mixPeakDbtp: { min: -6, max: -3 } }
      }
    })
  })

  it('sends the stems matched to Live tracks, so the settings checks can read their peaks', () => {
    const bounces = 'D:\\Music Projects\\SUPERFLY Project\\Elynt Bounces'
    const request = analyzeRequest(
      project({
        stems: [
          { path: `${bounces}\\SUPERFLY Bass.wav`, file: 'SUPERFLY Bass.wav', savedAt: '2026-11-01T11:00:00.000Z', liveTrack: 'Bass' },
          { path: `${bounces}\\SUPERFLY Foo.wav`, file: 'SUPERFLY Foo.wav', savedAt: '2026-11-01T11:00:00.000Z', liveTrack: null }
        ],
        unmatchedStems: ['SUPERFLY Foo.wav']
      }),
      null,
      null,
      toHelperPath
    )
    expect(request.ok && request.params.stems).toEqual([{ file: 'SUPERFLY Bass.wav', liveTrack: 'Bass' }])
  })

  it('sends the reference tracks from the track setup', () => {
    const setup: MixSetup = {
      ...defaultMixSetup(7),
      referenceTracks: [{ path: 'D:\\Refs\\Big Tune.wav', title: 'Big Tune' }]
    }
    const request = analyzeRequest(project(), setup, null, toHelperPath)
    expect(request.ok && request.params.references).toEqual(['helper:D:\\Refs\\Big Tune.wav'])
  })

  it("sends the track's sections so each one gets its own loudness", () => {
    const sections: Section[] = [
      { label: 'intro', start: 0, end: 30, startBar: 0, confidence: 0.8, source: 'heuristic' },
      { label: 'drop', start: 30, end: 60, startBar: 16, confidence: 0.9, source: 'owner' }
    ]
    const request = analyzeRequest(project(), null, sections, toHelperPath)
    expect(request.ok && request.params.sections).toEqual([
      { label: 'intro', start: 0, end: 30 },
      { label: 'drop', start: 30, end: 60 }
    ])
  })

  it('measures the newest mixdown when there are several', () => {
    const bounces = 'D:\\Music Projects\\SUPERFLY Project\\Elynt Bounces'
    const request = analyzeRequest(
      project({
        mixdowns: [
          { path: `${bounces}\\SUPERFLY Main.wav`, file: 'SUPERFLY Main.wav', savedAt: '2026-11-01T11:00:00.000Z' },
          { path: `${bounces}\\SUPERFLY mixdown v2.wav`, file: 'SUPERFLY mixdown v2.wav', savedAt: '2026-11-02T09:00:00.000Z' }
        ]
      }),
      null,
      null,
      toHelperPath
    )
    expect(request.ok && request.params.mixdown).toBe('SUPERFLY mixdown v2.wav')
  })

  it('says why it cannot run without a mixdown', () => {
    const request = analyzeRequest(project({ mixdowns: [] }), null, null, toHelperPath)
    expect(request).toEqual({ ok: false, reason: expect.stringMatching(/mixdown/i) })
  })

  it('says why it cannot run without a readable Live Set', () => {
    const request = analyzeRequest(project({ liveSet: null, readyToAnalyze: false }), null, null, toHelperPath)
    expect(request).toEqual({ ok: false, reason: expect.stringMatching(/Live Set/) })
  })
})
