import type { Section } from '../shared/analysis'
import { analyzeRequest, type MixAnalyzeParams, type MixAnalyzeResult, type MixRun } from '../shared/mix-analysis'
import type { MixProject } from '../shared/mix-project'
import type { MixSetup } from '../shared/mix-setup'
import type { SuiteDatabase } from './db/database'

/** Analyze (M4): runs the helper's mix.analyze on a track's project and keeps every run. */
export interface MixAnalyzer {
  /** Measures the newest mixdown and runs the checks. Rejects with the reason when it can't run. */
  run(trackId: number): Promise<MixRun>
  /** The newest run for a track, or null before the first Analyze. */
  latest(trackId: number): MixRun | null
}

export interface MixAnalyzerOptions {
  db: SuiteDatabase
  /** The project folder as it is now (M2). Null before one is picked. */
  openProject: (trackId: number) => Promise<MixProject | null>
  /** The per-track setup (M3). Null before it is saved: the defaults are used. */
  setupOf: (trackId: number) => MixSetup | null
  /** The track's section grid (V1), when it has been analysed. */
  sectionsOf: (trackId: number) => Section[] | null
  /** The helper's mix.analyze. */
  analyze: (params: MixAnalyzeParams) => Promise<MixAnalyzeResult>
  toHelperPath: (path: string) => string
  now?: () => Date
}

interface RunRow {
  id: number
  track_id: number
  live_set_path: string
  result: string
  ran_at: string
}

export function createMixAnalyzer({
  db,
  openProject,
  setupOf,
  sectionsOf,
  analyze,
  toHelperPath,
  now = () => new Date()
}: MixAnalyzerOptions): MixAnalyzer {
  const insert = db.prepare('INSERT INTO mix_runs (track_id, live_set_path, result, ran_at) VALUES (?, ?, ?, ?)')
  const newest = db.prepare('SELECT * FROM mix_runs WHERE track_id = ? ORDER BY id DESC LIMIT 1')

  return {
    async run(trackId) {
      const project = await openProject(trackId)
      if (!project) throw new Error('Pick the project folder first.')
      const setup = setupOf(trackId)
      const request = analyzeRequest(project, setup, sectionsOf(trackId), toHelperPath)
      if (!request.ok) throw new Error(request.reason)

      const answer = await analyze(request.params)
      // The helper names references by its own paths (WSL under WSL2); give back the app's, in the order sent.
      const appPaths = setup?.referenceTracks.map((r) => r.path) ?? []
      const result: MixAnalyzeResult = {
        ...answer,
        references: answer.references.map((r, i) => ({ ...r, path: appPaths[i] ?? r.path }))
      }
      const liveSetPath = project.liveSet!.path
      const ranAt = now().toISOString()
      const { lastInsertRowid } = insert.run(trackId, liveSetPath, JSON.stringify(result), ranAt)
      return { id: Number(lastInsertRowid), trackId, liveSetPath, ranAt, result }
    },
    latest(trackId) {
      const row = newest.get(trackId) as unknown as RunRow | undefined
      if (!row) return null
      return {
        id: row.id,
        trackId: row.track_id,
        liveSetPath: row.live_set_path,
        ranAt: row.ran_at,
        result: JSON.parse(row.result) as MixAnalyzeResult
      }
    }
  }
}
