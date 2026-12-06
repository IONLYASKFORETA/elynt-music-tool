import type { ExportVariant, RenderPlan } from '../../../shared/export-presets'
import { addLayer, countsTowardLimit, MAX_ACTIVE_LAYERS, newLayer, type Layer, type PosterTypeLayer, type Scene } from './scene'
import type { Vision } from './vision'

/**
 * What one frame of a planned render (V17) draws: the vision at track time t, and for a loop's
 * last frames, a second time to fade toward, so the loop's end runs into its start.
 */
export interface ClipFrame {
  t: number
  blend?: { t: number; weight: number }
}

/** Frame n of a render: from its start in the track, so its picture matches its sound. */
export function clipFrame(plan: RenderPlan, n: number): ClipFrame {
  const t = plan.startSeconds + n / plan.fps
  const fade = plan.loop?.crossfadeFrames ?? 0
  const k = n - (plan.frames - fade)
  if (!plan.loop || k < 0) return { t }
  // Fade toward the frames just before the start: the last frame is nearly the one before frame 0.
  return { t, blend: { t: t - plan.frames / plan.fps, weight: (k + 1) / (fade + 1) } }
}

/** Mixes two RGBA frames, `weight` of the way from a to b. */
export function blendFrames(a: Uint8Array, b: Uint8Array, weight: number): Uint8Array {
  const out = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = Math.round(a[i]! + (b[i]! - a[i]!) * weight)
  return out
}

/**
 * The vision as a variant draws it. Clean has no burned-in text, so every Poster Type is left
 * out. Titled sets the title and the artist's name in every section, using the owner's own
 * Poster Type where the vision has one; a full section leaves out its top active layer for it.
 */
export function visionForVariant(vision: Vision, variant: ExportVariant): Vision {
  if (variant === 'clean') {
    return { ...vision, sections: vision.sections.map((s) => ({ ...s, scene: { layers: s.scene.layers.filter((l) => l.kind !== 'posterType') } })) }
  }
  const own = vision.sections.flatMap((s) => s.scene.layers).find((l): l is PosterTypeLayer => l.kind === 'posterType')
  const type: Layer = own ?? newLayer('posterType')
  return { ...vision, sections: vision.sections.map((s) => ({ ...s, scene: withType(s.scene, type) })) }
}

/**
 * The vision wearing one section's look (R11): every section takes that section's scene and
 * strength and cuts straight to the next, so the whole clip looks like that part of the track
 * while its timing, moments and reactivity still follow the sound it plays. Without a look, or
 * with a section the vision doesn't have, the vision plays as it is.
 */
export function visionWithLook(vision: Vision, look: number | undefined): Vision {
  const source = look === undefined ? undefined : vision.sections[look]
  if (!source) return vision
  return {
    ...vision,
    sections: vision.sections.map(({ transition: _cut, ...s }) => ({ ...s, scene: source.scene, intensity: source.intensity }))
  }
}

function withType(scene: Scene, type: Layer): Scene {
  if (scene.layers.some((l) => l.kind === 'posterType')) return scene
  let layers = scene.layers
  if (layers.filter((l) => countsTowardLimit(l.kind)).length >= MAX_ACTIVE_LAYERS) {
    const top = layers.map((l) => countsTowardLimit(l.kind)).lastIndexOf(true)
    layers = layers.filter((_, i) => i !== top)
  }
  return addLayer({ layers }, type)
}
