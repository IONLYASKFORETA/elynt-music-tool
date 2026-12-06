import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { TrackAnalysis } from '../../shared/analysis'
import { describeLength, isExportPresetId, planRender, type ExportPresets, type RenderPlan, type RenderSpec } from '../../shared/export-presets'
import { EXPORT_REQUESTERS, type ExportQueueRequest, type QueuedExport, type QueuedExportStatus } from '../../shared/export-queue'
import type { SuiteDatabase } from '../db/database'
import type { TrackLibrary } from '../tracks'

/**
 * The export queue (V17). The main process keeps the list; the window that owns the GPU claims
 * the oldest render, draws it, reports progress and hands back the file. Every tool adds renders
 * through `add`, in-process or over IPC.
 */
export interface ExportQueue {
  /** Plans and queues every render in the request, or none: throws, adding nothing, if any is impossible. */
  add(request: ExportQueueRequest): QueuedExport[]
  /** Renders, oldest first, optionally for one track or one request. */
  list(filter?: { trackId?: number; batch?: string }): QueuedExport[]
  /** The finished videos attached to a track, newest first. */
  files(trackId: number): QueuedExport[]
  cancel(id: number): QueuedExport
  /** Puts a failed or cancelled render back in line. */
  retry(id: number): QueuedExport
  /** Starts the oldest waiting render and gives it its file. Null while one is already running or none is waiting. */
  claimNext(): QueuedExport | null
  progress(id: number, framesDone: number): void
  complete(id: number, result: { outputPath: string; bytes: number }): void
  fail(id: number, message: string): void
}

export interface ExportQueueOptions {
  db: SuiteDatabase
  tracks: TrackLibrary
  analysisFor(trackId: number): TrackAnalysis | null
  /** Renders use the track's existing vision, so one must be saved first. */
  hasVision(trackId: number): boolean
  /** Read on every add, so an owner's edited presets apply without a restart. */
  presets(): ExportPresets
  /** Videos go in a folder per track under here. */
  outputDir: string
  onChange?(item: QueuedExport): void
  now?(): Date
}

interface Row {
  id: number
  batch: string
  track_id: number
  requested_by: string
  preset: string
  spec: string
  plan: string
  status: QueuedExportStatus
  frames_done: number
  output_path: string | null
  bytes: number | null
  error: string | null
  queued_at: string
  updated_at: string
}

export function createExportQueue({ db, tracks, analysisFor, hasVision, presets, outputDir, onChange, now = () => new Date() }: ExportQueueOptions): ExportQueue {
  const stamp = () => now().toISOString()
  const insert = db.prepare(
    `INSERT INTO export_queue (batch, track_id, requested_by, preset, spec, plan, status, queued_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`
  )
  const byId = db.prepare('SELECT * FROM export_queue WHERE id = ?')
  const setStatus = db.prepare('UPDATE export_queue SET status = ?, error = ?, updated_at = ? WHERE id = ?')

  // A render that was running when the app quit starts over.
  db.prepare("UPDATE export_queue SET status = 'queued', frames_done = 0, output_path = NULL, updated_at = ? WHERE status = 'running'").run(
    stamp()
  )

  const get = (id: number): QueuedExport => {
    const row = byId.get(id) as unknown as Row | undefined
    if (!row) throw new Error(`No export with id ${id}.`)
    return toQueued(row)
  }
  const changed = (id: number) => {
    const item = get(id)
    onChange?.(item)
    return item
  }

  return {
    add(request) {
      if (!EXPORT_REQUESTERS.includes(request.requestedBy)) throw new Error(`Unknown requester: ${String(request.requestedBy)}.`)
      const track = tracks.get(request.trackId)
      if (!track) throw new Error(`No track with id ${request.trackId}.`)
      if (!Array.isArray(request.renders) || request.renders.length === 0) throw new Error('An export request needs at least one render.')
      const analysis = analysisFor(track.id)
      if (!analysis) throw new Error(`"${track.title}" needs its track analysis before it can be exported.`)
      if (!hasVision(track.id)) {
        throw new Error(`"${track.title}" needs a vision before clips can be rendered: open it in the Visualizer and pick or build one first.`)
      }
      const current = presets()
      const planned = request.renders.map((spec) => {
        if (!isExportPresetId(spec.preset)) throw new Error(`Unknown export preset: ${String(spec.preset)}.`)
        return { spec: cleanSpec(spec), plan: planRender(current, spec, analysis) }
      })
      const batch = randomUUID()
      const at = stamp()
      const ids: number[] = []
      db.exec('BEGIN')
      try {
        for (const { spec, plan } of planned) {
          ids.push(Number(insert.run(batch, track.id, request.requestedBy, spec.preset, JSON.stringify(spec), JSON.stringify(plan), at, at).lastInsertRowid))
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return ids.map(changed)
    },

    list(filter = {}) {
      const where: string[] = []
      const args: (number | string)[] = []
      if (filter.trackId !== undefined) where.push('track_id = ?') && args.push(filter.trackId)
      if (filter.batch !== undefined) where.push('batch = ?') && args.push(filter.batch)
      const sql = `SELECT * FROM export_queue ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`
      return (db.prepare(sql).all(...args) as unknown as Row[]).map(toQueued)
    },

    files(trackId) {
      const rows = db.prepare("SELECT * FROM export_queue WHERE track_id = ? AND status = 'done' ORDER BY updated_at DESC, id DESC").all(trackId)
      return (rows as unknown as Row[]).map(toQueued)
    },

    cancel(id) {
      const item = get(id)
      if (item.status === 'queued' || item.status === 'running') {
        setStatus.run('cancelled', null, stamp(), id)
        return changed(id)
      }
      return item
    },

    retry(id) {
      const item = get(id)
      if (item.status !== 'failed' && item.status !== 'cancelled') return item
      db.prepare("UPDATE export_queue SET status = 'queued', error = NULL, frames_done = 0, output_path = NULL, bytes = NULL, updated_at = ? WHERE id = ?").run(
        stamp(),
        id
      )
      return changed(id)
    },

    claimNext() {
      if (db.prepare("SELECT 1 FROM export_queue WHERE status = 'running' LIMIT 1").get()) return null
      const row = db.prepare("SELECT * FROM export_queue WHERE status = 'queued' ORDER BY id LIMIT 1").get() as unknown as Row | undefined
      if (!row) return null
      const item = toQueued(row)
      const track = tracks.get(item.trackId)
      const label = presets().presets[item.preset]?.label ?? item.preset
      const title = track?.title ?? `Track ${item.trackId}`
      const outputPath = join(outputDir, safeName(title), exportFileName(title, label, item.spec, item.plan.startSeconds, item.id))
      db.prepare("UPDATE export_queue SET status = 'running', frames_done = 0, output_path = ?, error = NULL, updated_at = ? WHERE id = ?").run(
        outputPath,
        stamp(),
        item.id
      )
      return changed(item.id)
    },

    progress(id, framesDone) {
      const r = db.prepare("UPDATE export_queue SET frames_done = ?, updated_at = ? WHERE id = ? AND status = 'running'").run(framesDone, stamp(), id)
      if (r.changes) changed(id)
    },

    complete(id, { outputPath, bytes }) {
      const r = db
        .prepare(
          "UPDATE export_queue SET status = 'done', frames_done = json_extract(plan, '$.frames'), output_path = ?, bytes = ?, updated_at = ? WHERE id = ? AND status = 'running'"
        )
        .run(outputPath, bytes, stamp(), id)
      if (r.changes) changed(id)
    },

    fail(id, message) {
      const r = db.prepare("UPDATE export_queue SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'running'").run(message, stamp(), id)
      if (r.changes) changed(id)
    }
  }
}

/** Only the fields a render spec has, so nothing else from an IPC caller is stored. */
function cleanSpec(spec: RenderSpec): RenderSpec {
  return {
    preset: spec.preset,
    length: spec.length,
    variant: spec.variant,
    ...(spec.moment ? { moment: spec.moment } : {}),
    ...(spec.look !== undefined ? { look: spec.look } : {})
  }
}

function toQueued(row: Row): QueuedExport {
  return {
    id: row.id,
    batch: row.batch,
    trackId: row.track_id,
    requestedBy: row.requested_by as QueuedExport['requestedBy'],
    preset: row.preset as QueuedExport['preset'],
    spec: JSON.parse(row.spec) as RenderSpec,
    plan: JSON.parse(row.plan) as RenderPlan,
    status: row.status,
    framesDone: row.frames_done,
    outputPath: row.output_path,
    bytes: row.bytes,
    error: row.error,
    queuedAt: row.queued_at,
    updatedAt: row.updated_at
  }
}

/** Characters Windows doesn't allow in a file name become underscores. */
function safeName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim() || 'Untitled'
}

/** "Neon Drive - Vertical 30 s titled at 1m01s #7.mp4": unique by its queue id. */
export function exportFileName(title: string, presetLabel: string, spec: RenderSpec, startSeconds: number, id: number): string {
  const s = Math.floor(startSeconds)
  const at = s > 0 ? ` at ${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : ''
  return `${safeName(title)} - ${presetLabel} ${describeLength(spec.length)} ${spec.variant}${at} #${id}.mp4`
}
