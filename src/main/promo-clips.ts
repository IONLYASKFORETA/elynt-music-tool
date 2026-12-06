import { extname } from 'node:path'
import type { TrackAnalysis } from '../shared/analysis'
import {
  clipRenders,
  isVideoFile,
  stepVideos,
  suggestMoments,
  type ClipMoment,
  type ClipRequestInput,
  type PromoClipsState
} from '../shared/promo-clips'
import type { SuiteDatabase } from './db/database'
import type { ExportQueue } from './export/queue'
import type { ReleaseStore } from './releases'

/**
 * Promo clips (R11): a release's clip requests to the Visualizer's export queue, and the videos
 * its posting and Canvas steps use. The queue owns the renders and attaches finished ones to the
 * track; this store remembers which batch belongs to the release and any video of the owner's own.
 */
export interface PromoClipStore {
  /** Suggested moments, the latest request with its renders, and the video on every posting step. */
  state(releaseId: number): PromoClipsState
  /** Sends a clip request to the export queue. Throws, queuing nothing, if the track can't be clipped yet. */
  request(releaseId: number, input: ClipRequestInput): PromoClipsState
  /** Puts a video file of the owner's own on a step instead of a clip. */
  attachOwn(releaseId: number, stepId: string, path: string): PromoClipsState
  detachOwn(releaseId: number, stepId: string): PromoClipsState
}

export interface PromoClipDeps {
  releases: Pick<ReleaseStore, 'get'>
  exportQueue: Pick<ExportQueue, 'add' | 'list'>
  analysisFor(trackId: number): TrackAnalysis | null
  hasVision(trackId: number): boolean
  now?: () => Date
}

interface RequestRow {
  id: number
  batch: string
  moments: string
  snippet: number
  titled: number
  requested_at: string
}

export function createPromoClipStore(db: SuiteDatabase, { releases, exportQueue, analysisFor, hasVision, now = () => new Date() }: PromoClipDeps): PromoClipStore {
  const latest = db.prepare('SELECT * FROM clip_requests WHERE release_id = ? ORDER BY id DESC LIMIT 1')
  const insert = db.prepare('INSERT INTO clip_requests (release_id, batch, moments, snippet, titled, requested_at) VALUES (?, ?, ?, ?, ?, ?)')
  const ownRows = db.prepare('SELECT step_id, path FROM step_videos WHERE release_id = ?')
  const attach = db.prepare(
    'INSERT INTO step_videos (release_id, step_id, path, attached_at) VALUES (?, ?, ?, ?) ON CONFLICT (release_id, step_id) DO UPDATE SET path = excluded.path, attached_at = excluded.attached_at'
  )
  const detach = db.prepare('DELETE FROM step_videos WHERE release_id = ? AND step_id = ?')

  const release = (releaseId: number) => {
    const found = releases.get(releaseId)
    if (!found) throw new Error(`No release with id ${releaseId}`)
    return found
  }

  /** Why the track can't be clipped yet, in the owner's words; null when it can. */
  const blockedFor = (trackId: number, title: string): string | null => {
    if (!analysisFor(trackId)) return `"${title}" needs its track analysis before clips can be cut: open it in the Visualizer first.`
    if (!hasVision(trackId)) {
      return `"${title}" needs a vision before clips can be rendered: open it in the Visualizer and pick or build one first. The clips are rendered in that vision.`
    }
    return null
  }

  const state = (releaseId: number): PromoClipsState => {
    const { release: r, plan } = release(releaseId)
    const analysis = analysisFor(r.trackId)
    const row = latest.get(releaseId) as unknown as RequestRow | undefined
    const request = row
      ? { id: row.id, batch: row.batch, moments: JSON.parse(row.moments) as ClipMoment[], snippet: row.snippet, titled: row.titled === 1, requestedAt: row.requested_at }
      : null
    const renders = request ? exportQueue.list({ batch: request.batch }) : []
    const own = Object.fromEntries((ownRows.all(releaseId) as unknown as { step_id: string; path: string }[]).map((o) => [o.step_id, o.path]))
    return {
      blocked: blockedFor(r.trackId, r.trackTitle),
      sections: analysis?.sections ?? [],
      suggested: request
        ? { moments: request.moments, snippet: request.snippet, titled: request.titled }
        : { moments: analysis ? suggestMoments(analysis) : [], snippet: 0, titled: false },
      request,
      renders,
      videos: stepVideos(plan.steps, renders, own)
    }
  }

  return {
    state,

    request(releaseId, input) {
      const { release: r } = release(releaseId)
      const blocked = blockedFor(r.trackId, r.trackTitle)
      if (blocked) throw new Error(blocked)
      const moments = input.moments.map((m) => ({ name: String(m.name).trim() || 'Moment', sectionIndex: Number(m.sectionIndex), leadInSeconds: Number(m.leadInSeconds) }))
      const clean: ClipRequestInput = { moments, snippet: Number(input.snippet), titled: input.titled === true }
      const renders = clipRenders(analysisFor(r.trackId)!, clean)
      const queued = exportQueue.add({ trackId: r.trackId, requestedBy: 'release-assistant', renders })
      insert.run(releaseId, queued[0]!.batch, JSON.stringify(moments), clean.snippet, clean.titled ? 1 : 0, now().toISOString())
      return state(releaseId)
    },

    attachOwn(releaseId, stepId, path) {
      const { plan } = release(releaseId)
      if (!plan.steps.some((s) => s.stepId === stepId)) throw new Error(`This release has no step "${stepId}".`)
      if (!isVideoFile(path)) throw new Error(`"${extname(path) || path}" isn't a video file: pick an MP4, MOV, M4V or WEBM.`)
      attach.run(releaseId, stepId, path, now().toISOString())
      return state(releaseId)
    },

    detachOwn(releaseId, stepId) {
      detach.run(releaseId, stepId)
      return state(releaseId)
    }
  }
}
