import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import {
  EXPORT_FORMATS,
  frameCount,
  isExportFormatId,
  type ExportJob,
  type ExportRequest,
  type ExportResult
} from '../../shared/export'
import type { TrackLibrary } from '../tracks'
import { startEncode, type Encode, type EncodeOptions } from './ffmpeg'
import type { RenderPlan } from '../../shared/export-presets'

/**
 * The main-process half of a video export. The window renders the frames and
 * hands them over one by one; this side owns FFmpeg and the output file, and
 * reads the mixdown itself, so the UI never names a file to read.
 */
export interface VideoExports {
  start(request: ExportRequest): ExportJob
  writeFrame(jobId: string, frame: Uint8Array): Promise<void>
  finish(jobId: string): Promise<ExportResult>
  /** Stops the export and removes the partial file. */
  cancel(jobId: string): Promise<void>
}

interface Running {
  job: ExportJob
  encode: Encode
  outputPath: string
  written: number
}

export function createVideoExports({ ffmpegPath, tracks }: { ffmpegPath: string; tracks: TrackLibrary }): VideoExports {
  const running = new Map<string, Running>()

  const get = (jobId: string) => {
    const r = running.get(jobId)
    if (!r) throw new Error(`No export is running with id ${jobId}.`)
    return r
  }

  const drop = async (r: Running) => {
    running.delete(r.job.jobId)
    await r.encode.abort()
    await rm(r.outputPath, { force: true }).catch(() => {})
  }

  return {
    start(request) {
      if (request.encoder !== 'nvenc' && request.encoder !== 'x264') throw new Error(`Unknown encoder: ${String(request.encoder)}`)
      if (!request.outputPath.toLowerCase().endsWith('.mp4')) throw new Error('The export must be an .mp4 file.')
      if (request.plan) checkPlan(request.plan)
      else {
        if (!isExportFormatId(request.format)) throw new Error(`Unknown export format: ${String(request.format)}`)
        if (!(request.durationSeconds > 0)) throw new Error('The track has no length to export.')
      }
      const track = tracks.get(request.trackId)
      if (!track) throw new Error(`No track with id ${request.trackId}.`)

      let options: EncodeOptions
      let frames: number
      if (request.plan) {
        const p = request.plan
        frames = p.frames
        options = {
          width: p.width,
          height: p.height,
          fps: p.fps,
          encoder: request.encoder,
          videoBitrate: p.videoBitrate,
          audioBitrate: p.audioBitrate ?? 0,
          audioPath: p.audioBitrate === null ? null : track.mixdownPath,
          audioStart: p.startSeconds,
          audioSeconds: p.frames / p.fps,
          outputPath: request.outputPath
        }
      } else {
        const format = EXPORT_FORMATS[request.format]
        const seconds =
          request.limitSeconds && request.limitSeconds < request.durationSeconds ? request.limitSeconds : request.durationSeconds
        frames = frameCount(seconds, format.fps)
        options = {
          width: format.width,
          height: format.height,
          fps: format.fps,
          encoder: request.encoder,
          videoBitrate: format.videoBitrate,
          audioBitrate: format.audioBitrate,
          audioPath: track.mixdownPath,
          audioSeconds: seconds < request.durationSeconds ? seconds : undefined,
          outputPath: request.outputPath
        }
      }
      const job: ExportJob = { jobId: randomUUID(), width: options.width, height: options.height, fps: options.fps, frames }
      const encode = startEncode(ffmpegPath, options)
      running.set(job.jobId, { job, encode, outputPath: request.outputPath, written: 0 })
      return job
    },

    async writeFrame(jobId, frame) {
      const r = get(jobId)
      if (r.written >= r.job.frames) throw new Error(`The export already has all ${r.job.frames} frames.`)
      r.written++
      try {
        await r.encode.write(frame)
      } catch (error) {
        await drop(r)
        throw error
      }
    },

    async finish(jobId) {
      const r = get(jobId)
      if (r.written !== r.job.frames) {
        await drop(r)
        throw new Error(`The export got ${r.written} of ${r.job.frames} frames.`)
      }
      running.delete(jobId)
      try {
        await r.encode.finish()
      } catch (error) {
        await rm(r.outputPath, { force: true }).catch(() => {})
        throw error
      }
      return { outputPath: r.outputPath, frames: r.written, bytes: (await stat(r.outputPath)).size }
    },

    async cancel(jobId) {
      const r = running.get(jobId)
      if (r) await drop(r)
    }
  }
}

/** A plan comes over IPC, so it is checked before FFmpeg is asked to encode it. */
function checkPlan(p: RenderPlan): void {
  const whole = (n: unknown, max: number) => Number.isInteger(n) && (n as number) > 0 && (n as number) <= max
  if (!whole(p.width, 8192) || !whole(p.height, 8192) || p.width % 2 || p.height % 2) {
    throw new Error(`An export size of ${p.width}x${p.height} can't be encoded: it must be even whole pixels.`)
  }
  if (!whole(p.fps, 120)) throw new Error(`An export can't run at ${p.fps} fps.`)
  if (!whole(p.frames, 120 * 60 * 60)) throw new Error('An export needs at least one frame.')
  if (!(p.videoBitrate > 0) || (p.audioBitrate !== null && !(p.audioBitrate > 0))) throw new Error('An export needs positive bitrates.')
  if (!(p.startSeconds >= 0)) throw new Error('An export cannot start before the track.')
}
