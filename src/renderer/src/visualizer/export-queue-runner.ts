import { useEffect } from 'react'
import type { QueuedExport } from '../../../shared/export-queue'
import { visionForVariant, visionWithLook } from './clip-render'
import { exportClip } from './export-video'
import { decodeTrackAudio, loadTrackSignals } from './track-audio'
import type { Vision } from './vision'

/** How often the runner looks for work when nothing told it a render was queued. */
const IDLE_CHECK_MS = 5000

/**
 * Runs the export queue (V17) in the background, one render at a time, for as long as the suite
 * is open: claims the oldest waiting render, draws it in the track's saved vision, reports
 * progress, and hands the file back so it is attached to the track. A cancel stops the render
 * that is drawing. The app stays usable: frames are drawn offscreen, never on the preview.
 */
export function useExportQueueRunner(): void {
  useEffect(() => {
    let stopped = false
    let running = false
    let current: { id: number; abort: AbortController } | null = null

    const runNext = async () => {
      if (running || stopped) return
      running = true
      try {
        for (let item = await window.elynt.exportQueue.claimNext(); item && !stopped; item = await window.elynt.exportQueue.claimNext()) {
          const abort = new AbortController()
          current = { id: item.id, abort }
          try {
            await render(item, abort.signal)
            await window.elynt.exportQueue.complete(item.id)
          } catch (e) {
            if (!abort.signal.aborted) await window.elynt.exportQueue.fail(item.id, e instanceof Error ? e.message : String(e))
          } finally {
            current = null
          }
        }
      } catch (e) {
        console.error('The export queue stopped:', e)
      } finally {
        running = false
      }
    }

    const off = window.elynt.exportQueue.onChange((item) => {
      if (item.status === 'queued') void runNext()
      if (item.status === 'cancelled' && current?.id === item.id) current.abort.abort()
    })
    const timer = setInterval(() => void runNext(), IDLE_CHECK_MS)
    void runNext()
    return () => {
      stopped = true
      off()
      clearInterval(timer)
      current?.abort.abort()
    }
  }, [])
}

async function render(item: QueuedExport, signal: AbortSignal): Promise<void> {
  const [tracks, state, working, profile] = await Promise.all([
    window.elynt.tracks.list(),
    window.elynt.analysis.get(item.trackId),
    window.elynt.visions.getWorking(item.trackId),
    window.elynt.profile.get()
  ])
  const track = tracks.find((t) => t.id === item.trackId)
  if (!track) throw new Error('The track is gone.')
  if (!working) throw new Error('The track has no vision yet: open it in the Visualizer and pick or build one first.')
  const analysis = state?.analysis ?? null
  const context = new AudioContext()
  try {
    const { buffer, mono } = await decodeTrackAudio(track.id, context)
    const signals = await loadTrackSignals(track.id, analysis, mono, context)
    signal.throwIfAborted()
    const credits = { title: track.title, artist: profile.artistName ?? '' }
    const vision = visionForVariant(visionWithLook({ ...(working.vision as Vision), credits }, item.spec.look), item.plan.variant)
    let reported = 0
    await exportClip({
      track,
      vision,
      signals,
      plan: item.plan,
      encoder: 'nvenc',
      outputPath: item.outputPath!,
      audio: { ...mono, duration: buffer.duration },
      signal,
      onProgress: ({ framesWritten, frames }) => {
        // About a hundred updates a render is plenty for a progress bar.
        if (framesWritten === frames || framesWritten - reported >= Math.max(1, Math.floor(frames / 100))) {
          reported = framesWritten
          void window.elynt.exportQueue.progress(item.id, framesWritten)
        }
      }
    })
  } finally {
    void context.close()
  }
}
