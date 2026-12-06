/**
 * The A/B player's audio (M11): one AudioContext, one side playing at a time through its own gain.
 * A switch starts the other side a few milliseconds ahead and crossfades over 10 ms, so there is no
 * gap and no click. Where the other side picks up is decided by the caller (shared/ab-player).
 */

export type Side = 'mix' | 'reference'

const LEAD = 0.005
const FADE = 0.01

interface Playing {
  source: AudioBufferSourceNode
  gain: GainNode
}

export class AbEngine {
  readonly context = new AudioContext({ latencyHint: 'interactive' })
  private buffers: Record<Side, AudioBuffer | null> = { mix: null, reference: null }
  private gainsDb: Record<Side, number> = { mix: 0, reference: 0 }
  private playing: Playing | null = null
  private side: Side = 'mix'
  /** Position at `anchorAt` (context time); while playing, time moves on from there. */
  private anchor = 0
  private anchorAt = 0

  setBuffer(side: Side, buffer: AudioBuffer | null): void {
    this.buffers[side] = buffer
    if (side === this.side && !buffer) this.pause()
  }

  /** Loudness-matching gains in dB, applied at once to whatever is playing. */
  setGains(gains: Record<Side, number>): void {
    this.gainsDb = gains
    this.playing?.gain.gain.setTargetAtTime(linear(gains[this.side]), this.context.currentTime, FADE)
  }

  get active(): Side {
    return this.side
  }

  get isPlaying(): boolean {
    return this.playing !== null
  }

  duration(side: Side = this.side): number {
    return this.buffers[side]?.duration ?? 0
  }

  /** Seconds into the active side now. */
  time(): number {
    const t = this.playing ? this.anchor + this.context.currentTime - this.anchorAt : this.anchor
    return Math.min(Math.max(t, 0), this.duration())
  }

  get ended(): boolean {
    return this.playing !== null && this.time() >= this.duration()
  }

  async play(): Promise<void> {
    if (this.playing || !this.buffers[this.side]) return
    await this.context.resume()
    if (this.anchor >= this.duration()) this.anchor = 0
    this.start(this.side, this.anchor, this.context.currentTime + LEAD, false)
  }

  pause(): void {
    if (!this.playing) return
    this.anchor = this.time()
    this.fadeOut(this.playing, this.context.currentTime)
    this.playing = null
  }

  /** Moves to `time` on `side`, carrying on playing (with a crossfade) if it was. */
  go(side: Side, time: number): void {
    const buffer = this.buffers[side]
    if (!buffer) return
    const at = Math.min(Math.max(time, 0), buffer.duration)
    if (!this.playing) {
      this.side = side
      this.anchor = at
      return
    }
    const when = this.context.currentTime + LEAD
    this.fadeOut(this.playing, when)
    this.start(side, at, when, true)
  }

  close(): void {
    this.playing?.source.stop()
    this.playing = null
    void this.context.close()
  }

  private start(side: Side, offset: number, when: number, fadeIn: boolean): void {
    const buffer = this.buffers[side]!
    const gain = this.context.createGain()
    const level = linear(this.gainsDb[side])
    if (fadeIn) {
      gain.gain.setValueAtTime(0, when)
      gain.gain.linearRampToValueAtTime(level, when + FADE)
    } else {
      gain.gain.value = level
    }
    gain.connect(this.context.destination)
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    source.start(when, offset)
    this.side = side
    this.playing = { source, gain }
    this.anchor = offset
    this.anchorAt = when
  }

  private fadeOut({ source, gain }: Playing, when: number): void {
    gain.gain.cancelScheduledValues(when)
    gain.gain.setValueAtTime(gain.gain.value, when)
    gain.gain.linearRampToValueAtTime(0, when + FADE)
    source.stop(when + FADE + 0.005)
    source.onended = () => gain.disconnect()
  }
}

function linear(db: number): number {
  return 10 ** (db / 20)
}
