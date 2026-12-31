// MASTER TEMPO and KEY SHIFT: speed and pitch set apart. Each block of sound is computed from the part of the track
// around it, so playback can start, jump or loop anywhere without the usual 0.12 s of latency.
import createModule from './vendor/signalsmith-stretch.js'

const BLOCK = 0.12 // seconds of sound analysed at a time
const TONALITY = 8000 // above, pitch changes keep the timbre rather than the exact notes
const PRIME_STEP = 480
const EARLY = 0.00125 // attacks come out 0 to 2.5 ms late: half of that is taken back

export class Stretcher {
  static create = async sampleRate => new Stretcher(await createModule(), sampleRate)

  constructor(module, sampleRate) {
    this.module = module
    this.sampleRate = sampleRate
    module._main()
    // The last argument spreads the work evenly over time: no peak that the audio thread could miss
    this.block = Math.round(BLOCK * sampleRate)
    module._configure(2, this.block, this.block / 4, 1)
    module._reset()
    this.ahead = module._outputLatency()
    this.reach = module._inputLatency()
    this.length = this.ahead + this.reach
    this.pointer = module._setBuffers(2, this.length)
  }

  _views() {
    const { buffer } = this.module.HEAP8 // replaced when the module's memory grows
    if (buffer !== this.buffer) {
      this.buffer = buffer
      this.views = [0, 1, 2, 3].map(i => new Float32Array(buffer, this.pointer + 4 * this.length * i, this.length))
    }
    return this.views
  }

  /** Writes `n` samples of the track from `pos`, at `speed` (negative: backwards) and `pitch`. `read` copies track samples. */
  render(read, pos, speed, pitch, outL, outR, n) {
    const direction = speed < 0 ? -1 : 1
    const end = Math.round(pos + speed * (this.ahead + EARLY * this.sampleRate) + direction * this.reach)
    const [inL, inR] = this._views()
    read(inL, inR, end - direction * this.length, direction)
    const { module } = this
    module._setTransposeFactor(pitch, TONALITY / this.sampleRate)
    module._seek(this.length, Math.abs(speed))
    module._process(0, n)
    if (!outL) return
    const [, , fromL, fromR] = this._views()
    for (let i = 0; i < n; i++) {
      outL[i] = fromL[i]
      outR[i] = fromR[i]
    }
  }

  /** Forgets the past and fills up on what comes before `pos`, so that the next render starts at full quality. */
  prime(read, pos, speed, pitch) {
    this.module._reset()
    for (let left = Math.ceil(this.block / PRIME_STEP); left > 0; left--) {
      this.render(read, pos - left * PRIME_STEP * speed, speed, pitch, null, null, PRIME_STEP)
    }
  }
}
