import type { ExportPresetId, RenderPlan, RenderSpec } from './export-presets'

/**
 * The export queue (V17, GLOSSARY: Export queue): videos waiting to be rendered, in the order
 * they were asked for, rendered one at a time in the background. Any tool can add to it through
 * one request type; the Release Assistant asks for promo clips this way (R11).
 */
export type ExportRequester = 'visualizer' | 'release-assistant'

/** Renders asked for together: one track, in its existing vision, one render per spec. */
export interface ExportQueueRequest {
  trackId: number
  requestedBy: ExportRequester
  renders: RenderSpec[]
}

export type QueuedExportStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface QueuedExport {
  id: number
  /** Shared by every render from one request, so the tool that asked can find them again. */
  batch: string
  trackId: number
  requestedBy: ExportRequester
  preset: ExportPresetId
  spec: RenderSpec
  /** What the render makes, fixed when it was queued. */
  plan: RenderPlan
  status: QueuedExportStatus
  framesDone: number
  /** Where the video goes: set when it starts rendering. A done render is a file attached to the track. */
  outputPath: string | null
  bytes: number | null
  error: string | null
  queuedAt: string
  updatedAt: string
}

export const EXPORT_REQUESTERS: readonly ExportRequester[] = ['visualizer', 'release-assistant']
