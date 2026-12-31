// Filters shared by the mixer and the effects.

const LOW_MID = 250
const MID_HIGH = 2500

class Biquad {
  constructor(type, frequency, sampleRate) {
    const w = (2 * Math.PI * frequency) / sampleRate
    const cos = Math.cos(w)
    const alpha = Math.sin(w) / Math.SQRT2
    const b = {
      low: [(1 - cos) / 2, 1 - cos, (1 - cos) / 2],
      high: [(1 + cos) / 2, -1 - cos, (1 + cos) / 2],
      all: [1 - alpha, -2 * cos, 1 + alpha],
    }[type]
    const a0 = 1 + alpha
    this.b0 = b[0] / a0
    this.b1 = b[1] / a0
    this.b2 = b[2] / a0
    this.a1 = (-2 * cos) / a0
    this.a2 = (1 - alpha) / a0
    this.z1 = 0
    this.z2 = 0
  }

  run(x) {
    const y = this.b0 * x + this.z1
    this.z1 = this.b1 * x - this.a1 * y + this.z2
    this.z2 = this.b2 * x - this.a2 * y
    return y
  }

  /** Silence would otherwise decay into denormal numbers, which are very slow to compute. */
  settle() {
    if (Math.abs(this.z1) < 1e-20) this.z1 = 0
    if (Math.abs(this.z2) < 1e-20) this.z2 = 0
  }
}

/** One audio channel split in three (24 dB per octave). With equal gains, the bands add up to a flat response. */
export class Bands {
  constructor(sampleRate) {
    const make = (type, frequency) => new Biquad(type, frequency, sampleRate)
    this.low1 = make('low', LOW_MID)
    this.low2 = make('low', LOW_MID)
    this.lowAlign = make('all', MID_HIGH) // same phase as the two other bands
    this.rest1 = make('high', LOW_MID)
    this.rest2 = make('high', LOW_MID)
    this.mid1 = make('low', MID_HIGH)
    this.mid2 = make('low', MID_HIGH)
    this.high1 = make('high', MID_HIGH)
    this.high2 = make('high', MID_HIGH)
    this.filters = Object.values(this)
    this.low = this.mid = this.high = 0
  }

  /** Leaves the three bands of `x` in `low`, `mid` and `high`. */
  split(x) {
    const rest = this.rest2.run(this.rest1.run(x))
    this.low = this.lowAlign.run(this.low2.run(this.low1.run(x)))
    this.mid = this.mid2.run(this.mid1.run(rest))
    this.high = this.high2.run(this.high1.run(rest))
  }

  run(x, low, mid, high) {
    this.split(x)
    return low * this.low + mid * this.mid + high * this.high
  }

  settle() {
    for (const filter of this.filters) filter.settle()
  }
}

/** Resonant filter whose frequency can move at any time. After `run`, the result is in `low`, `band` and `high`. */
export class Sweepable {
  constructor(sampleRate) {
    this.sampleRate = sampleRate
    this.s1 = [0, 0] // one state per audio channel
    this.s2 = [0, 0]
    this.set(1000, 0.7)
  }

  set(frequency, q) {
    const g = Math.tan((Math.PI * Math.min(frequency, 0.45 * this.sampleRate)) / this.sampleRate)
    this.k = 1 / q
    this.a1 = 1 / (1 + g * (g + this.k))
    this.a2 = g * this.a1
    this.a3 = g * this.a2
  }

  run(channel, x) {
    const s1 = this.s1[channel]
    const s2 = this.s2[channel]
    const rest = x - s2
    const band = this.a1 * s1 + this.a2 * rest
    const low = s2 + this.a2 * s1 + this.a3 * rest
    this.s1[channel] = 2 * band - s1
    this.s2[channel] = 2 * low - s2
    this.low = low
    this.band = this.k * band
    this.high = x - this.band - low
  }

  settle() {
    for (const state of [this.s1, this.s2]) for (const c of [0, 1]) if (Math.abs(state[c]) < 1e-20) state[c] = 0
  }
}
