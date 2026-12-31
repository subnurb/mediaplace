// Sound engine of the DJ decks: two decks, a mixer and a limiter, on one clock.
// No Web Audio here: the worklet, the offline renders and the tests all run this same code.
import { Deck } from './deck.js'
import { BeatFx, ColorFx } from './effects.js'
import { Bands } from './filters.js'
import { beatAt, beatLength, beatRatio, wrapPhase } from './grid.js'
import { clamp, crossfaderGain, dbToGain, DEFAULT_MIXER, EQ_BOOST, EQ_CUT, FADER_CURVES, knobGain, TRIM_BOOST } from './laws.js'

// ── Master limiter ────────────────────────────────────────────────────────────

const CEILING = dbToGain(-1)
const LOOKAHEAD = 128

/** Looks 128 samples ahead and lowers the gain before each peak, so the output never exceeds the ceiling. */
export class Limiter {
  constructor(sampleRate) {
    this.release = 1 - Math.exp(-1 / (0.1 * sampleRate))
    this.left = new Float64Array(LOOKAHEAD)
    this.right = new Float64Array(LOOKAHEAD)
    this.needed = new Float64Array(LOOKAHEAD).fill(1)
    this.held = new Float64Array(LOOKAHEAD).fill(1)
    this.sum = LOOKAHEAD
    this.min = 1
    this.minAge = 0
    this.envelope = 1
    this.at = 0
    this.gain = 1
  }

  run(outL, outR, n) {
    for (let i = 0; i < n; i++) {
      const at = this.at
      const next = (at + 1) % LOOKAHEAD
      const peak = Math.max(Math.abs(outL[i]), Math.abs(outR[i]))
      const needed = peak > CEILING ? CEILING / peak : 1

      this.needed[at] = needed
      if (needed <= this.min) {
        this.min = needed
        this.minAge = 0
      } else if (++this.minAge >= LOOKAHEAD) {
        this.min = 1
        for (let k = 0; k < LOOKAHEAD; k++) {
          const older = this.needed[(next + k) % LOOKAHEAD] // oldest first, so the last minimum wins
          if (older <= this.min) {
            this.min = older
            this.minAge = LOOKAHEAD - 1 - k
          }
        }
      }

      this.envelope = Math.min(this.min, this.envelope + (1 - this.envelope) * this.release)
      this.sum += this.envelope - this.held[at]
      this.held[at] = this.envelope
      this.gain = Math.min(1, this.sum / LOOKAHEAD)

      this.left[at] = outL[i]
      this.right[at] = outR[i]
      outL[i] = this.left[next] * this.gain
      outR[i] = this.right[next] * this.gain
      this.at = next
    }
  }
}

/** Holds an output back while the other device catches up. */
class Delay {
  constructor(size) {
    this.buffers = [new Float32Array(size), new Float32Array(size)]
    this.at = 0
    this.samples = 0
  }

  run(outputs, n) {
    const size = this.buffers[0].length
    outputs.forEach((out, c) => {
      const buffer = this.buffers[c]
      for (let i = 0; i < n; i++) {
        const at = (this.at + i) % size
        buffer[at] = out[i]
        out[i] = buffer[(at - this.samples + size) % size]
      }
    })
    this.at = (this.at + n) % size
  }
}

/** 16-bit stereo sound, handed over to the page one second at a time. */
class Recorder {
  constructor(sampleRate) {
    this.size = 2 * sampleRate
    this.full = []
    this._open()
  }

  _open() {
    this.samples = new Int16Array(this.size)
    this.at = 0
  }

  write(l, r, n) {
    for (let i = 0; i < n; i++) {
      this.samples[this.at++] = Math.round(clamp(l[i], -1, 1) * 32767)
      this.samples[this.at++] = Math.round(clamp(r[i], -1, 1) * 32767)
      if (this.at < this.size) continue
      this.full.push(this.samples.buffer)
      this._open()
    }
  }

  /** Whatever is waiting, even an incomplete second. */
  cut() {
    return [...this.full.splice(0), this.samples.slice(0, this.at).buffer]
  }
}

// ── Mixer ─────────────────────────────────────────────────────────────────────

const BLOCK = 128
const NO_AUDIO = new Float32Array(0)
const peakOf = (buffer, n, peak) => {
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(buffer[i]))
  return peak
}

export class Mixer {
  /** `stretchers`: one per deck, for MASTER TEMPO and KEY SHIFT. */
  constructor(sampleRate, stretchers = []) {
    this.sampleRate = sampleRate
    this.decks = [0, 1].map(i => new Deck(sampleRate, stretchers[i]))
    this.leader = null // index of the MASTER deck
    this.strips = this.decks.map(() => ({
      color: new ColorFx(sampleRate),
      left: new Bands(sampleRate), right: new Bands(sampleRate),
      trim: 1, low: 1, mid: 1, hi: 1, out: 1, pfl: 0,
    }))
    this.beatFx = new BeatFx(sampleRate)
    this.fxTarget = 'master' // 0, 1 or 'master'
    this.fxBeat = 0 // clock of the BEAT FX when no deck gives one
    this.limiter = new Limiter(sampleRate)
    this.phonesLimiter = new Limiter(sampleRate)
    this.outputs = { mode: 'single' }
    this.speakerDelay = new Delay(sampleRate)
    this.headphoneDelay = new Delay(sampleRate)
    this.phones = { cue: 1, master: 0, level: 0 }
    this.smooth = 1 - Math.exp(-1 / (0.004 * sampleRate)) // no zipper noise when a control moves
    this.master = 1
    this.bufferL = new Float32Array(BLOCK)
    this.bufferR = new Float32Array(BLOCK)
    this.cueL = new Float32Array(BLOCK)
    this.cueR = new Float32Array(BLOCK)
    this.settings = DEFAULT_MIXER
    this.crossfader = DEFAULT_MIXER.crossfader
    this._resetMeters()
  }

  /** Commands come from the page. May return buffers for it: { freed } or { recorded, done }. */
  command({ type, deck, ...data }) {
    const target = this.decks[deck]
    switch (type) {
      case 'mixer':
        this.settings = data.mixer
        if (!data.mixer.autofade) this.crossfader = data.mixer.crossfader
        return
      case 'deck':
        if (data.settings.sync && !target.settings.sync) target.locked = target.relock = true
        target.settings = data.settings
        return
      case 'outputs':
        this.outputs = data.outputs
        this.speakerDelay.samples = data.outputs.speakerDelay
        this.headphoneDelay.samples = data.outputs.headphoneDelay
        return
      case 'record': return this._record(data.value)
      case 'leader': this.leader = data.leader; return
      case 'grid': target.grid = data.grid; target.relock = true; return
      case 'lock': target.locked = target.relock = true; return
      case 'load': return target.load(data)
      case 'double': return this._double(this.decks[1 - deck], target)
      case 'unload': return this._unload(target)
      default: target[type](data.value) // play, pause, cueDown…: the methods of Deck
    }
  }

  /** REC: what leaves the limiter, before the routing to the speakers and headphones. Returns the last samples on stop. */
  _record(on) {
    if (on) this.recorder ??= new Recorder(this.sampleRate)
    else if (this.recorder) {
      const last = this.recorder.cut()
      this.recorder = null
      return { recorded: last, done: true }
    }
  }

  _unload(deck) {
    const { left, right } = deck
    deck.load({ left: NO_AUDIO, right: NO_AUDIO, cue: 0 })
    if (!left.length || this.decks.some(other => other.left === left)) return // the other deck may share it (INSTANT DOUBLES)
    return { freed: left === right ? [left.buffer] : [left.buffer, right.buffer] }
  }

  /** INSTANT DOUBLES: the same track, at the same point. The samples are shared, not copied. */
  _double(from, to) {
    to.load(from)
    to.pos = from.pos
    to.loop = from.loop
    if (from.playing) to.play()
    to.base = from.base
    to.relock = false
  }

  /** BEAT SYNC: gives each synced deck the tempo of the MASTER, and keeps their beats together. */
  _sync() {
    const leader = this.decks[this.leader]
    for (const deck of this.decks) {
      deck.correction = 0
      if (!deck.settings.sync || deck === leader) deck.base = deck.settings.tempo
      if (!deck.settings.sync || deck === leader || !leader?.playing || !leader.grid || !deck.grid) continue
      const ratio = beatRatio(leader.grid.bpm, deck.grid.bpm)
      deck.base = (leader.base * leader.grid.bpm * ratio) / deck.grid.bpm
      const free = d => d.playing && !d.hand && !d.reverse && d.motor === 1
      if (deck.locked && free(deck) && free(leader)) this._lineUp(deck, leader, ratio)
    }
  }

  /** How often the beats of a deck come back: every beat, more often in a shorter loop, never (0) in an odd-sized one. */
  _period({ loop, grid }) {
    if (!loop?.active) return 1
    const beats = (loop.out - loop.in) / beatLength(grid, this.sampleRate)
    const whole = v => Math.abs(v - Math.round(v)) < 1e-3
    return beats > 0.999 ? Number(whole(beats)) : whole(1 / beats) ? beats : 0
  }

  _lineUp(deck, leader, ratio) {
    const { sampleRate } = this
    const period = Math.min(1, ratio, this._period(deck), this._period(leader) * ratio)
    if (!period) return
    const late = wrapPhase(beatAt(leader.grid, leader.pos, sampleRate) * ratio - beatAt(deck.grid, deck.pos, sampleRate), period)
      * beatLength(deck.grid, sampleRate)
    if (deck.relock || Math.abs(late) > 0.02 * sampleRate) {
      if (Math.abs(late) > 0.5) deck._jump(deck.pos + late, true)
      deck.relock = false
    } else deck.correction = clamp(late / (0.3 * sampleRate), -0.05, 0.05) + leader.hold + leader.nudge / (0.06 * sampleRate)
  }

  /**
   * outL, outR: the speakers. phonesL, phonesR: the headphones.
   * previewL, previewR: a track of the library being listened to, for the headphones only.
   */
  process(outL, outR, n, time, phonesL, phonesR, previewL, previewR) {
    const { settings, smooth, cueL, cueR } = this
    outL.fill(0)
    outR.fill(0)
    if (previewL) {
      cueL.set(previewL)
      cueR.set(previewR)
    } else {
      cueL.fill(0)
      cueR.fill(0)
    }
    this._sync()

    const fade = settings.autofade
    if (fade) {
      const step = (Math.abs(fade.to - fade.from) / (fade.seconds * this.sampleRate)) * n
      this.crossfader += clamp(fade.to - this.crossfader, -step, step)
    }

    this.decks.forEach((deck, c) => {
      const channel = settings.channels[c]
      const strip = this.strips[c]
      const cut = settings.isolator ? -Infinity : EQ_CUT
      const trim = channel.autoGain * knobGain(channel.trim, TRIM_BOOST)
      const low = channel.killLow ? 0 : knobGain(channel.low, EQ_BOOST, cut)
      const mid = channel.killMid ? 0 : knobGain(channel.mid, EQ_BOOST, cut)
      const hi = channel.killHi ? 0 : knobGain(channel.hi, EQ_BOOST, cut)
      const out = channel.fader ** FADER_CURVES[settings.faderCurve]
        * crossfaderGain(channel.assign, this.crossfader, settings.crossfaderCurve)

      const { bufferL, bufferR } = this
      strip.beat = deck.grid && deck.playing ? beatAt(deck.grid, deck.pos, this.sampleRate) : null // at the start of the block
      deck.render(bufferL, bufferR, n, time)
      let peak = this.channelPeaks[c]
      for (let i = 0; i < n; i++) {
        strip.trim += (trim - strip.trim) * smooth
        strip.low += (low - strip.low) * smooth
        strip.mid += (mid - strip.mid) * smooth
        strip.hi += (hi - strip.hi) * smooth
        strip.out += (out - strip.out) * smooth
        bufferL[i] = strip.left.run(bufferL[i] * strip.trim, strip.low, strip.mid, strip.hi)
        bufferR[i] = strip.right.run(bufferR[i] * strip.trim, strip.low, strip.mid, strip.hi)
      }
      strip.color.process(settings.colorFx, channel.color, this._tempo(deck), bufferL, bufferR, n)
      for (let i = 0; i < n; i++) {
        const l = bufferL[i]
        const r = bufferR[i]
        peak = Math.max(peak, Math.abs(l), Math.abs(r))
        strip.pfl += (channel.pfl - strip.pfl) * smooth
        cueL[i] += l * strip.pfl
        cueR[i] += r * strip.pfl
        bufferL[i] = l * strip.out
        bufferR[i] = r * strip.out
      }
      if (this.fxTarget === c) this._beatFx(c, bufferL, bufferR, n)
      for (let i = 0; i < n; i++) {
        outL[i] += bufferL[i]
        outR[i] += bufferR[i]
      }
      this.channelPeaks[c] = peak
      if (deck.heads.length) {
        deck.renderHeads(bufferL, bufferR, n)
        for (let i = 0; i < n; i++) {
          cueL[i] += bufferL[i] * strip.trim
          cueR[i] += bufferR[i] * strip.trim
        }
      }
      strip.left.settle()
      strip.right.settle()
    })

    if (this.fxTarget === 'master') this._beatFx(this.leader ?? 0, outL, outR, n)
    const master = settings.master ** 2
    for (let i = 0; i < n; i++) {
      this.master += (master - this.master) * smooth
      outL[i] *= this.master
      outR[i] *= this.master
    }
    this._mixPhones(outL, outR, n)
    this.clip ||= Math.max(peakOf(outL, n, 0), peakOf(outR, n, 0)) > 1
    this.limiter.run(outL, outR, n)
    this.recorder?.write(outL, outR, n)
    this.reduction = Math.min(this.reduction, this.limiter.gain)
    this.masterPeaks[0] = peakOf(outL, n, this.masterPeaks[0])
    this.masterPeaks[1] = peakOf(outR, n, this.masterPeaks[1])
    this.phonesLimiter.run(cueL, cueR, n)
    this._route(outL, outR, n, phonesL, phonesR)
  }

  /** Headphones: from the CUE channels in cueL and cueR, adds the master with MIX, then LEVEL. */
  _mixPhones(masterL, masterR, n) {
    const { settings, phones, smooth, cueL, cueR } = this
    const cue = Math.cos((settings.cueMix * Math.PI) / 2)
    const master = Math.sin((settings.cueMix * Math.PI) / 2)
    const split = settings.monoSplit && this.outputs.mode === 'two'
    for (let i = 0; i < n; i++) {
      phones.cue += (cue - phones.cue) * smooth
      phones.master += (master - phones.master) * smooth
      phones.level += (settings.cueLevel ** 2 - phones.level) * smooth
      if (split) { // MONO SPLIT: MIX sets the balance between the two ears
        cueL[i] = (cueL[i] + cueR[i]) * 0.5 * Math.min(1, phones.cue * Math.SQRT2) * phones.level
        cueR[i] = (masterL[i] + masterR[i]) * 0.5 * phones.level
      } else {
        cueL[i] = (cueL[i] * phones.cue + masterL[i] * phones.master) * phones.level
        cueR[i] = (cueR[i] * phones.cue + masterR[i] * phones.master) * phones.level
      }
    }
  }

  /** The two outputs. Without a second one the headphones share the first through a splitter cable, or stay silent. */
  _route(outL, outR, n, phonesL, phonesR) {
    const { mode } = this.outputs
    const { cueL, cueR } = this
    if (mode === 'split') {
      for (let i = 0; i < n; i++) {
        outR[i] = (outL[i] + outR[i]) * 0.5
        outL[i] = (cueL[i] + cueR[i]) * 0.5
      }
    } else if (mode === 'two') this.speakerDelay.run([outL, outR], n)
    if (!phonesL) return
    if (mode !== 'two') {
      phonesL.fill(0)
      phonesR.fill(0)
      return
    }
    phonesL.set(cueL)
    phonesR.set(cueR)
    this.headphoneDelay.run([phonesL, phonesR], n)
  }

  /** Beats per minute a deck is playing at. */
  _tempo(deck) {
    return deck.grid ? Math.max(20, deck.grid.bpm * Math.abs(deck.base)) : 120
  }

  /** The effect stays in place, fading out, before it moves to another channel. */
  _beatFx(c, l, r, n) {
    const { fx } = this.settings
    const moving = fx.target !== this.fxTarget
    const bpm = fx.bpm ?? this._tempo(this.decks[c])
    if (fx.bpm === null) this.fxBeat = this.strips[c].beat ?? this.fxBeat
    this.beatFx.process(moving ? { ...fx, type: null } : fx, this.fxBeat, bpm, l, r, n)
    this.fxBeat += (n * bpm) / 60 / this.sampleRate
    if (moving && this.beatFx.quiet === Infinity) this.fxTarget = fx.target
  }

  _resetMeters() {
    this.channelPeaks = [0, 0]
    this.masterPeaks = [0, 0]
    this.reduction = 1
    this.clip = false
  }

  /** What the page displays. `time` is the clock at the end of the last block. */
  snapshot(time) {
    const state = {
      time,
      crossfader: this.crossfader,
      channelPeaks: this.channelPeaks,
      masterPeaks: this.masterPeaks,
      reduction: this.reduction,
      clip: this.clip,
      decks: this.decks.map(({ pos, speed, base, playing, sampling, cue, started, locked, loop, wrapped, ghost, reverse }) =>
        ({ pos, speed, base, playing, sampling, cue, started, locked, loop, wrapped, ghost, reverse })),
    }
    this._resetMeters()
    return state
  }
}
