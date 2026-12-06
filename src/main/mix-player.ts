import { readFile } from 'node:fs/promises'
import type { AbReference, AbSide, AbSources } from '../shared/ab-player'
import type { Section } from '../shared/analysis'
import type { MixRun } from '../shared/mix-analysis'
import type { Bounce, MixProject } from '../shared/mix-project'
import type { MixSetup } from '../shared/mix-setup'
import { samePath } from '../shared/paths'
import type { SuiteDatabase } from './db/database'

/** The A/B player (M11): what it plays, how loud each side measured, and the reference drops marked. */
export interface MixPlayer {
  sources(trackId: number): Promise<AbSources>
  /** The bytes of the newest mixdown or of a setup reference. Nothing else can be read. */
  read(trackId: number, side: AbSide): Promise<Uint8Array>
  /** Marks where a reference track's drop starts, in seconds; null clears the mark. */
  markDrop(trackId: number, referenceIndex: number, start: number | null): Promise<void>
}

export interface MixPlayerOptions {
  db: SuiteDatabase
  openProject: (trackId: number) => Promise<MixProject | null>
  setupOf: (trackId: number) => MixSetup | null
  /** The shared track's section grid (V1). */
  sectionsOf: (trackId: number) => Section[] | null
  /** The newest Analyze (M4): its integrated LUFS are what the sides are matched by. */
  latestRun: (trackId: number) => MixRun | null
}

function newestMixdown(project: MixProject | null): Bounce | null {
  if (!project) return null
  return [...project.mixdowns].sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0] ?? null
}

export function createMixPlayer({ db, openProject, setupOf, sectionsOf, latestRun }: MixPlayerOptions): MixPlayer {
  const drops = db.prepare('SELECT reference_path, drop_start FROM mix_reference_drops WHERE track_id = ?')
  const upsert = db.prepare(`
    INSERT INTO mix_reference_drops (track_id, reference_path, drop_start) VALUES (?, ?, ?)
    ON CONFLICT (track_id, reference_path) DO UPDATE SET drop_start = excluded.drop_start
  `)
  const clear = db.prepare('DELETE FROM mix_reference_drops WHERE track_id = ? AND reference_path = ?')

  const referencePath = (trackId: number, index: number): string => {
    const reference = setupOf(trackId)?.referenceTracks[index]
    if (!reference) throw new Error(`No reference track ${index + 1} in this track's setup.`)
    return reference.path
  }

  return {
    async sources(trackId) {
      const mixdown = newestMixdown(await openProject(trackId))
      const run = latestRun(trackId)
      const marks = drops.all(trackId) as unknown as { reference_path: string; drop_start: number }[]

      // A run only speaks for the bounce it measured, and only if that bounce wasn't re-bounced since.
      const measuredThis = mixdown && run && run.result.mixdown.file === mixdown.file && mixdown.savedAt <= run.ranAt
      const references = (setupOf(trackId)?.referenceTracks ?? []).map((reference, index): AbReference => {
        const measured = run?.result.references.find((r) => samePath(r.path, reference.path))
        const mark = marks.find((m) => samePath(m.reference_path, reference.path))
        return {
          index,
          title: reference.title,
          integratedLufs: measured?.integratedLufs ?? null,
          drop: mark ? { start: mark.drop_start } : null
        }
      })
      return {
        mix: mixdown
          ? {
              file: mixdown.file,
              integratedLufs: measuredThis ? run.result.mixdown.integratedLufs : null,
              sections: (sectionsOf(trackId) ?? []).map(({ label, start, end }) => ({ label, start, end }))
            }
          : null,
        references
      }
    },
    async read(trackId, side) {
      if (side === 'mix') {
        const mixdown = newestMixdown(await openProject(trackId))
        if (!mixdown) throw new Error('No mixdown in Elynt Bounces yet.')
        return readFile(mixdown.path)
      }
      return readFile(referencePath(trackId, Number(side)))
    },
    async markDrop(trackId, referenceIndex, start) {
      const path = referencePath(trackId, referenceIndex)
      if (start === null) {
        clear.run(trackId, path)
        return
      }
      if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
        throw new Error(`A drop starts at a time in seconds, not ${String(start)}.`)
      }
      upsert.run(trackId, path, start)
    }
  }
}
