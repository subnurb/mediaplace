// SOUND COLOR FX, one per channel, and BEAT FX. They change a block of stereo sound in place.
import { BEAT_FX } from './laws.js'
import { Bands, Sweepable } from './filters.js'

const TURN = 2 * Math.PI
const STEP = 32 // samples between two moves of a filter
const between = (from, to, x) => from * (to / from) ** x // frequencies are heard in octaves
const fraction = v => v - Math.floor(v)
const wave = phase => 0.5 - 0.5 * Math.cos(TURN * phase) // 0 on the beat, 1 half-way

/** Freeverb: eight echoes in parallel, then four diffusers, slightly different on each side. */
class Reverb {
  constructor(sampleRate) {
    const line = samples => ({ buffer: new Float32Array(Math.round((samples * sampleRate) / 44100)), at: 0, dull: 0 })
    this.sides = [0, 23].map(spread => ({
      combs: [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map(v => line(v + spread)),
      diffusers: [556, 441, 341, 225].map(v => line(v + spread)),
    }))
    this.out = [0, 0]
  }

  /** `size` from 0 to 1: from a small room to a cathedral. */
  run(x, size) {
    const feedback = 0.7 + 0.28 * size
    for (let side = 0; side < 2; side++) {
      const { combs, diffusers } = this.sides[side]
      let sum = 0
      for (const comb of combs) {
        const y = comb.buffer[comb.at]
        comb.dull += (y - comb.dull) * 0.7
        comb.buffer[comb.at] = x * 0.03 + comb.dull * feedback
        if (++comb.at === comb.buffer.length) comb.at = 0
        sum += y
      }
      for (const diffuser of diffusers) {
        const y = diffuser.buffer[diffuser.at]
        diffuser.buffer[diffuser.at] = sum + y * 0.5
        if (++diffuser.at === diffuser.buffer.length) diffuser.at = 0
        sum = y - sum
      }
      this.out[side] = sum
    }
  }

  clear() {
    for (const { combs, diffusers } of this.sides) for (const line of [...combs, ...diffusers]) { line.buffer.fill(0); line.dull = 0 }
  }

  settle() {
    for (const { combs } of this.sides) for (const comb of combs) if (Math.abs(comb.dull) < 1e-20) comb.dull = 0
  }
}

/** Circular recording of the sound, read back later. */
class Tape {
  constructor(size) {
    this.size = size
    this.sides = [new Float32Array(size), new Float32Array(size)]
    this.at = 0
  }

  write(l, r) {
    this.sides[0][this.at] = l
    this.sides[1][this.at] = r
    if (++this.at === this.size) this.at = 0
  }

  /** The sample written `delay` samples ago, between two of them if needed. */
  read(side, delay) {
    const buffer = this.sides[side]
    const whole = Math.floor(delay)
    let at = this.at - whole
    if (at < 0) at += this.size
    const part = delay - whole
    if (!part) return buffer[at]
    return buffer[at] * (1 - part) + buffer[at ? at - 1 : this.size - 1] * part
  }

  clear() {
    this.sides.forEach(side => side.fill(0))
  }
}

/** Moves between two delay times: by a short cross-fade, or by gliding, which bends the pitch like a tape. */
class DelayTime {
  constructor(sampleRate) {
    this.fadeStep = 1 / (0.02 * sampleRate)
    this.glideStep = 1 / (0.12 * sampleRate)
    this.jump(1)
  }

  jump(samples) {
    this.from = this.to = this.now = samples
    this.fade = 1
  }

  aim(samples, glide) {
    this.glide = glide
    this.target = samples
    if (!glide && this.fade >= 1 && Math.abs(samples - this.to) >= 1) {
      this.from = this.to
      this.to = samples
      this.fade = 0
    }
  }

  /** Reads both sides of the tape into `out`, and moves on by one sample. */
  read(tape, out) {
    if (this.glide) {
      this.now += (this.target - this.now) * this.glideStep
      if (Math.abs(this.target - this.now) < 0.01) this.now = this.target // whole samples: nothing is lost at each turn
      this.to = Math.round(this.now)
      out[0] = tape.read(0, this.now)
      out[1] = tape.read(1, this.now)
      return
    }
    out[0] = tape.read(0, this.to)
    out[1] = tape.read(1, this.to)
    if (this.fade < 1) {
      out[0] += (tape.read(0, this.from) - out[0]) * (1 - this.fade)
      out[1] += (tape.read(1, this.from) - out[1]) * (1 - this.fade)
      this.fade += this.fadeStep
    }
    this.now = this.to
  }
}

// ── SOUND COLOR FX ────────────────────────────────────────────────────────────

const CENTRE = 0.02 // the knob does nothing around its centre

export class ColorFx {
  constructor(sampleRate) {
    this.sampleRate = sampleRate
    this.smooth = 1 - Math.exp(-1 / (0.005 * sampleRate))
    this.filters = [new Sweepable(sampleRate), new Sweepable(sampleRate)]
    this.reverb = new Reverb(sampleRate)
    this.tape = new Tape(2 * sampleRate)
    this.delay = new DelayTime(sampleRate)
    this.heard = [0, 0]
    this.sent = [0, 0]
    this.held = [0, 0] // CRUSH: the sample being repeated
    this.count = 0
    this.amount = 0
    this.active = 0 // 0 to 1: what enters the effect
    this.out = 1 // 0 to 1: what comes out of it, echoes included
    this.volume = 0 // follows `out` and the knob at every sample, so that nothing clicks
    this.type = 'filter'
    this.quiet = Infinity // samples of silence: past the longest echo, there is nothing left to compute
  }

  /** `amount`: position of the COLOR knob, -1 to 1. Another `type` starts once the current effect has faded out. */
  process(type, amount, bpm, l, r, n) {
    const same = type === this.type
    const on = same && Math.abs(amount) > CENTRE
    if (on) this.quiet = 0
    else if (this.active < 0.001 && (same ? this.quiet > 3 * this.sampleRate : this.out < 1e-4)) {
      if (this.quiet !== Infinity) {
        this.tape.clear()
        this.reverb.clear()
      }
      this.quiet = Infinity
      this.type = type
      this.amount = 0
      this.out = 1
      this.volume = 0
      return
    } else this.quiet += n
    this.delay.aim(Math.round((30 / bpm) * this.sampleRate), false)
    for (let from = 0; from < n; from += STEP) {
      if (on) this.amount += (amount - this.amount) * STEP * this.smooth // an effect that fades out keeps its side
      this[this.type](l, r, from, Math.min(n, from + STEP), Math.abs(this.amount), this.amount < 0, on ? 1 : 0)
      this.out += ((same ? 1 : 0) - this.out) * STEP * this.smooth
    }
    this.filters.forEach(filter => filter.settle())
    this.reverb.settle()
  }

  /** Low-pass on the left, high-pass on the right. */
  filter(l, r, from, to, x, left, target) {
    const [first, second] = this.filters
    const frequency = left ? between(20000, 80, x) : between(20, 9000, x)
    first.set(frequency, 1.1)
    second.set(frequency, 0.8)
    const side = left ? 'low' : 'high'
    this._replace(l, r, from, to, target, (c, v) => {
      first.run(c, v)
      second.run(c, first[side])
      return second[side]
    })
  }

  /** Notch getting wider on the left, band-pass getting narrower on the right. */
  sweep(l, r, from, to, x, left, target) {
    const [filter] = this.filters
    filter.set(1000, left ? between(4, 0.12, x) : between(0.12, 4, x))
    this._replace(l, r, from, to, target, (c, v) => {
      filter.run(c, v)
      return left ? v - filter.band : filter.band
    })
  }

  /** Fewer levels and fewer samples. On the right, the crushed sound goes through a high-pass. */
  crush(l, r, from, to, x, left, target) {
    const [filter] = this.filters
    filter.set(between(20, 4000, x), 0.7)
    const levels = 2 ** (10 - 6.5 * x)
    const repeat = 1 + Math.round(15 * x)
    this._replace(l, r, from, to, target, (c, v) => {
      if (c === 0) this.count = (this.count + 1) % repeat
      if (this.count === 0) this.held[c] = Math.round(v * levels) / levels
      if (left) return this.held[c]
      filter.run(c, this.held[c])
      return filter.high
    })
  }

  /** White noise mixed with the channel: low-pass on the left, high-pass on the right. */
  noise(l, r, from, to, x, left, target) {
    const [filter] = this.filters
    filter.set(left ? between(20000, 150, x) : between(20, 12000, x), 1.2)
    const volume = 0.2 * Math.min(1, 3 * x)
    for (let i = from; i < to; i++) {
      this.active += (target - this.active) * this.smooth
      filter.run(0, (Math.random() * 2 - 1) * volume * this.active)
      const hiss = left ? filter.low : filter.high
      l[i] += hiss
      r[i] += hiss
    }
  }

  /** Reverb of the lows and mids on the left, of the mids and highs on the right. */
  space(l, r, from, to, x, left, target) {
    const [filter] = this.filters
    filter.set(left ? 2500 : 250, 0.7)
    for (let i = from; i < to; i++) {
      this.active += (target - this.active) * this.smooth
      filter.run(0, (l[i] + r[i]) * this.active)
      this.reverb.run(left ? filter.low : filter.high, 0.35 + 0.55 * x)
      this._add(l, r, i, this.reverb.out, x)
    }
  }

  /** Echoes of the mids on the left, of the highs on the right, every half beat. */
  dubEcho(l, r, from, to, x, left, target) {
    const [filter, second] = this.filters
    filter.set(left ? 250 : 2500, 0.7)
    second.set(2500, 0.7)
    const { heard, sent } = this
    const again = 0.4 + 0.4 * x
    for (let i = from; i < to; i++) {
      this.active += (target - this.active) * this.smooth
      this.delay.read(this.tape, heard)
      for (let c = 0; c < 2; c++) {
        filter.run(c, (c ? r : l)[i] * this.active)
        if (left) second.run(c, filter.high)
        sent[c] = left ? second.low : filter.high
      }
      this.tape.write(sent[0] + heard[0] * again, sent[1] + heard[1] * again)
      this._add(l, r, i, heard, x)
    }
  }

  _add(l, r, i, wet, volume) {
    this.volume += (volume * this.out - this.volume) * this.smooth
    l[i] += wet[0] * this.volume
    r[i] += wet[1] * this.volume
    if (Math.abs(wet[0]) + Math.abs(wet[1]) > 1e-5) this.quiet = 0
  }

  /** Cross-fades between the sound and what `effect(channel, sample)` makes of it. */
  _replace(l, r, from, to, target, effect) {
    for (let i = from; i < to; i++) {
      this.active += (target - this.active) * this.smooth
      l[i] += (effect(0, l[i]) - l[i]) * this.active
      r[i] += (effect(1, r[i]) - r[i]) * this.active
    }
  }
}

// ── BEAT FX ───────────────────────────────────────────────────────────────────

const TAPE_SECONDS = 16

/** One effect in time with the music, on a channel (after its fader) or on the master. */
export class BeatFx {
  constructor(sampleRate) {
    this.sampleRate = sampleRate
    this.smooth = 1 - Math.exp(-1 / (0.004 * sampleRate))
    this.tape = new Tape(TAPE_SECONDS * sampleRate)
    this.time = new DelayTime(sampleRate)
    this.room = new Reverb(sampleRate)
    this.filters = [new Sweepable(sampleRate)]
    this.bands = [new Bands(sampleRate), new Bands(sampleRate)]
    this.levels = { low: 1, mid: 1, hi: 1 } // LOW, MID, HI: what the effect works on
    this.stages = [0, 1].map(() => new Float64Array(6)) // PHASER
    this.last = [0, 0]
    this.diffusers = [[0.021, 0.034], [0.024, 0.031]].map(side =>
      side.map(seconds => ({ buffer: new Float32Array(Math.round(seconds * sampleRate)), at: 0 }))) // SPIRAL
    this.voices = new Float64Array(8) // MOBIUS
    this.wet = [0, 0]
    this.chosen = [0, 0]
    this.rest = [0, 0] // the bands the effect leaves alone
    this.active = 0 // 0 to 1: what enters the effect
    this.out = 1 // 0 to 1: what comes out of it, echoes included
    this.volume = 0 // follows `out` and the knob at every sample, so that nothing clicks
    this.depth = 0
    this.gate = 1 // TRANS
    this.loop = null // ROLL: { start, length, age }
    this.type = 'echo'
    this.quiet = Infinity
  }

  _clear() {
    this.tape.clear()
    this.room.clear()
    this.stages.forEach(side => side.fill(0))
    this.diffusers.flat().forEach(({ buffer }) => buffer.fill(0))
    this.last.fill(0)
    this.gate = 1
  }

  /** True while there is nothing to hear: before ON, and once the last echo is gone. Gets ready for the next effect. */
  _idle(settings, same, on, l, r, n) {
    if (on) return false
    const { kind } = BEAT_FX[this.type]
    const patience = { echo: this.tape.size, add: 3 * this.sampleRate }[kind] ?? 0
    if (this.quiet !== Infinity) {
      if (this.active > 0.001 || (same ? this.quiet <= patience : this.out > 1e-4)) return false
      if (!same || kind !== 'roll') this._clear()
      this.quiet = Infinity
    }
    this.type = settings.type ?? this.type // null: the effect is only asked to leave this channel
    this.active = 0
    this.out = 1
    this.volume = 0
    this.loop = null
    if (BEAT_FX[this.type].kind === 'roll') { // a roll may start on the beat that has just gone by
      for (let i = 0; i < n; i++) {
        this._split(l[i], r[i])
        this.tape.write(this.chosen[0], this.chosen[1])
      }
    }
    return true
  }

  _split(l, r) {
    const { bands, levels, chosen, rest } = this
    for (let c = 0; c < 2; c++) {
      const b = bands[c]
      b.split(c ? r : l)
      chosen[c] = b.low * levels.low + b.mid * levels.mid + b.high * levels.hi
      rest[c] = b.low + b.mid + b.high - chosen[c]
    }
  }

  /**
   * settings: { type, on, depth, value, low, mid, hi }. `value` is in beats, or the size (0 to 1) for REVERB.
   * beat: position in the music at the start of the block. Another type starts once the current one has faded out.
   */
  process(settings, beat, bpm, l, r, n) {
    const { sampleRate } = this
    const same = settings.type === this.type
    const on = same && settings.on
    if (this._idle(settings, same, on, l, r, n)) return
    const { kind } = BEAT_FX[this.type]
    const starting = this.quiet === Infinity
    this.quiet = on ? 0 : this.quiet + n
    if (same) this.value = settings.value
    if (starting) this.depth = settings.depth

    const perBeat = (60 / bpm) * sampleRate
    const samples = Math.min(this.tape.size - 1, Math.max(1, Math.round(Math.abs(this.value) * perBeat)))
    if (kind === 'echo') {
      if (starting) this.time.jump(samples)
      this.time.aim(samples, this.type === 'spiral' || this.type === 'helix')
    }
    if (kind === 'roll' && on) this._aimRoll(beat, perBeat, samples)
    if (starting || this.type !== 'mobius') this.phase = beat / this.value // MOBIUS must not jump with the track
    const phaseStep = 1 / (this.value * perBeat)
    const target = on ? 1 : 0
    for (let from = 0; from < n; from += STEP) {
      const to = Math.min(n, from + STEP)
      if (same) this.depth += (settings.depth - this.depth) * STEP * this.smooth
      this.out += ((same ? 1 : 0) - this.out) * STEP * this.smooth
      this._prepare()
      for (let i = from; i < to; i++) {
        this.active += (target - this.active) * this.smooth
        if (same) {
          this.levels.low += (settings.low - this.levels.low) * this.smooth
          this.levels.mid += (settings.mid - this.levels.mid) * this.smooth
          this.levels.hi += (settings.hi - this.levels.hi) * this.smooth
        }
        this._one(kind, l, r, i)
        this.phase += phaseStep
      }
    }
    this.filters[0].settle()
    this.room.settle()
    this.bands.forEach(bands => bands.settle())
  }

  /** What moves slowly enough to be computed every few samples. */
  _prepare() {
    const { type, depth, phase, sampleRate } = this
    if (type === 'filter' || type === 'tripletFilter') this.filters[0].set(between(18000, 90, depth * wave(phase)), 0.7 + 2 * depth)
    if (type === 'phaser') {
      const g = Math.tan((Math.PI * between(200, 5000, wave(phase))) / sampleRate)
      this.allpass = (g - 1) / (g + 1)
    }
  }

  _one(kind, l, r, i) {
    const { chosen, rest, wet, depth, active } = this
    this._split(l[i], r[i])
    if (kind === 'echo' || kind === 'add') { // the sound itself is untouched, the effect comes on top
      this[this.type](chosen, wet)
      const volume = (this.type === 'helix' ? Math.min(1, 1.5 * depth) : depth) * this.out
      this.volume += (volume - this.volume) * this.smooth
      l[i] += wet[0] * this.volume
      r[i] += wet[1] * this.volume
      if (Math.abs(wet[0]) + Math.abs(wet[1]) > 1e-5) this.quiet = 0
      return
    }
    this[this.type](chosen, wet)
    l[i] += (rest[0] + wet[0] - l[i]) * active
    r[i] += (rest[1] + wet[1] - r[i]) * active
  }

  // Each effect reads the sound in `x` (left, right) and leaves its own in `y`

  // ── Echoes ──

  delay(x, y) {
    this.time.read(this.tape, y)
    this.tape.write(x[0] * this.active, x[1] * this.active)
  }

  echo(x, y) {
    const again = 0.35 + 0.45 * this.depth
    this.time.read(this.tape, y)
    this.tape.write(x[0] * this.active + y[0] * again, x[1] * this.active + y[1] * again)
  }

  /** Left, then right, then left… */
  pingPong(x, y) {
    this.time.read(this.tape, y)
    this.tape.write((x[0] + x[1]) * 0.5 * this.active + y[1] * (0.35 + 0.45 * this.depth), y[0])
  }

  /** Echo blurred a little more at each turn; its pitch bends when the time changes. */
  spiral(x, y) {
    const again = 0.4 + 0.48 * this.depth
    this.time.read(this.tape, y)
    for (let c = 0; c < 2; c++) {
      for (const line of this.diffusers[c]) {
        const older = line.buffer[line.at]
        const v = y[c] + older * 0.55
        line.buffer[line.at] = v
        if (++line.at === line.buffer.length) line.at = 0
        y[c] = older - v * 0.55
      }
    }
    this.tape.write(x[0] * this.active + y[0] * again, x[1] * this.active + y[1] * again)
  }

  /** Layers of sound over sound; with the knob at its maximum, what was recorded stays for good. */
  helix(x, y) {
    const frozen = this.depth > 0.98
    this.time.read(this.tape, y)
    const enters = this.active * (frozen ? 0 : 1)
    const again = frozen && this.active > 0.5 ? 1 : 0.9 * this.depth
    this.tape.write(x[0] * enters + y[0] * again, x[1] * enters + y[1] * again)
  }

  // ── On top of the sound ──

  reverb(x, y) {
    this.room.run((x[0] + x[1]) * this.active, this.value)
    y[0] = this.room.out[0]
    y[1] = this.room.out[1]
  }

  /** Voices one octave apart, all rising (or falling) for ever: each one is silent when it starts over. */
  mobius(x, y) {
    const { voices, phase } = this
    let sum = 0
    for (let k = 0; k < voices.length; k++) {
      const place = fraction((k + phase) / voices.length)
      voices[k] = fraction(voices[k] + (40 * 2 ** (place * voices.length)) / this.sampleRate)
      sum += Math.sin(TURN * voices[k]) * wave(place)
    }
    y[0] = y[1] = sum * 0.12 * this.active
  }

  // ── Instead of the sound ──

  flanger(x, y) {
    const { depth, tape } = this
    const delay = (0.0004 + 0.005 * wave(this.phase)) * this.sampleRate
    const l = tape.read(0, delay)
    const r = tape.read(1, delay)
    tape.write(x[0] + l * 0.6 * depth, x[1] + r * 0.6 * depth)
    y[0] = (x[0] + l * depth) * (1 - 0.35 * depth)
    y[1] = (x[1] + r * depth) * (1 - 0.35 * depth)
  }

  phaser(x, y) {
    const { allpass, depth, last } = this
    for (let c = 0; c < 2; c++) {
      const stage = this.stages[c]
      let v = x[c] + last[c] * 0.5 * depth
      for (let k = 0; k < stage.length; k++) {
        const out = allpass * v + stage[k]
        stage[k] = v - allpass * out
        v = out
      }
      last[c] = v
      y[c] = x[c] * (1 - 0.5 * depth) + v * 0.5 * depth
    }
  }

  filter(x, y) {
    const [filter] = this.filters
    filter.run(0, x[0])
    y[0] = filter.low
    filter.run(1, x[1])
    y[1] = filter.low
  }

  tripletFilter(x, y) {
    this.filter(x, y)
  }

  /** Cuts the sound in time; the knob makes the cut deeper, then the sound shorter. */
  trans(x, y) {
    const open = fraction(this.phase) < 0.75 - 0.5 * this.depth
    this.gate += ((open ? 1 : 1 - Math.min(1, 2 * this.depth)) - this.gate) * this.smooth
    y[0] = x[0] * this.gate
    y[1] = x[1] * this.gate
  }

  // ── ROLL ──

  /** The loop starts on a beat (or on a fraction of it), even when ON is pressed a little early or late. */
  _aimRoll(beat, perBeat, samples) {
    if (!this.loop) {
      const unit = Math.min(1, this.value)
      const late = fraction(beat / unit)
      this.loop = { age: Math.round((late > 0.75 ? late - 1 : late) * unit * perBeat), length: samples, before: samples, mix: 1, stopped: 0 }
    }
    const { loop } = this
    if (Math.abs(samples - loop.length) < 2 || loop.mix < 1) return
    loop.before = loop.length
    loop.length = samples
    loop.mix = 0
  }

  /** The recorded loop, as heard `age` samples after its start, for a given length. */
  _turn(side, x, length) {
    const { loop, tape } = this
    const { age, stopped } = loop
    if (age < length) return x
    const at = age % length
    const back = (stopped || age) - at
    const fade = Math.min(length / 4, 0.003 * this.sampleRate)
    const v = tape.read(side, back)
    if (length - at >= fade) return v
    const g = (length - at) / fade // cross-fade with what comes just before the loop
    return v * g + tape.read(side, back + length) * (1 - g)
  }

  roll(x, y) {
    const { loop, tape } = this
    if (!loop) { // after OFF the tape goes on, ready for the next roll
      y[0] = x[0]
      y[1] = x[1]
      return tape.write(x[0], x[1])
    }
    const dry = Math.min(1, 2 - 2 * this.depth)
    const wet = Math.min(1, 2 * this.depth)
    for (let c = 0; c < 2; c++) {
      let v = this._turn(c, x[c], loop.length)
      if (loop.mix < 1) v = v * loop.mix + this._turn(c, x[c], loop.before) * (1 - loop.mix)
      y[c] = loop.age < loop.length ? x[c] : x[c] * dry + v * wet
    }
    if (loop.mix < 1) loop.mix += 1 / (0.005 * this.sampleRate)
    loop.age++
    if (loop.stopped) return
    tape.write(x[0], x[1])
    if (loop.age > tape.size - 0.01 * this.sampleRate) loop.stopped = loop.age // or it would erase the start of the loop
  }

  tripletRoll(x, y) {
    this.roll(x, y)
  }
}
