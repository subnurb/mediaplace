// One player: position, speed and everything that makes the playhead move, as on a CDJ.
// Positions are in samples of the track. `grid.first` too.
import { beatLength, snap } from './grid.js'
import { clamp, DEFAULT_DECK } from './laws.js'

const TAPS = 16
const PHASES = 512
const FADE = 0.003 // seconds: no click on start, stop or jump
const TOUCH = 0.005 // seconds for a hand to stop the record when VINYL SPEED is at its quickest
const HAND = 150 // how tightly the record follows the hand, in 1/s: smooth between two mouse events, 7 ms behind
const NUDGE = 0.06 // seconds over which a push on the edge of the jog wheel is spread
const NO_AUDIO = new Float32Array(0)

/** Windowed-sinc coefficients per fractional position. A cutoff below 1 removes what would fold back above normal speed. */
function sincTable(cutoff) {
  const table = new Float64Array((PHASES + 1) * TAPS)
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0
    for (let k = 0; k < TAPS; k++) {
      const x = k - (TAPS / 2 - 1) - p / PHASES
      const t = Math.PI * x * cutoff
      const u = (Math.PI * x) / (TAPS / 2)
      const window = Math.abs(x) >= TAPS / 2 ? 0 : 0.42 + 0.5 * Math.cos(u) + 0.08 * Math.cos(2 * u)
      const v = (t === 0 ? 1 : Math.sin(t) / t) * window
      table[p * TAPS + k] = Math.abs(v) < 1e-12 ? 0 : v
      sum += table[p * TAPS + k]
    }
    for (let k = 0; k < TAPS; k++) table[p * TAPS + k] /= sum
  }
  return table
}
const TABLES = [1, 1 / 2, 1 / 4].map(sincTable)

export class Deck {
  constructor(sampleRate, stretcher = null) {
    this.sampleRate = sampleRate
    this.fadeStep = 1 / (FADE * sampleRate)
    this.stretcher = stretcher
    this.settings = DEFAULT_DECK
    this.read = this.read.bind(this)
    this.load({ left: NO_AUDIO, right: NO_AUDIO, cue: 0 })
  }

  load({ left, right, cue, grid = null }) {
    this.left = left
    this.right = right
    this.cue = cue
    this.grid = grid
    this.pos = cue
    this.playing = false
    this.sampling = false // CUE held: plays from the cue point until released
    this.gate = null // GATE CUE held: where to go back
    this.level = 0 // fade of the current sound, 0 to 1
    this.speed = 0 // samples of track per sample of output, at the end of the last block
    this.motor = 0 // 0: stopped, 1: at full speed
    this.base = this.settings.tempo // speed without the jog wheel; a synced deck gets it from the mixer
    this.nudge = 0 // samples still owed to the edge of the jog wheel
    this.hold = 0 // pitch bend key held, as a fraction of the speed
    this.correction = 0 // what the mixer adds to keep the beats together
    this.hand = null // { target, done, speed } while the top of the jog wheel is held
    this.reverse = false
    this.loop = null // { in, out, active }
    this.wrapped = false // the active loop has gone round at least once
    this.ghost = null // SLIP: where normal playback would be
    this.holding = null // hot cue held down in SLIP
    this.stretching = false
    this.primed = false
    this.relock = true // the beats have to be lined up again after a start or a jump
    this.locked = true // false once the user has moved a synced deck by hand
    this.tails = [] // what was playing before a stop or a jump, fading out
    this.started = null // where the current uninterrupted playback began, for the display
    this.heads = [] // TOUCH CUE: other places of the track, for the headphones
  }

  // ── Transport ──

  play() {
    if (this.sampling || this.gate !== null) { // PLAY while CUE or a gate cue is held: playback goes on
      this.sampling = false
      this.gate = null
    } else if (this.playing) this._pause()
    else this._start()
  }

  pause() {
    this.sampling = false
    this.gate = null
    this.ghost = null
    if (this.playing) this._stop()
  }

  cueDown() {
    if (!this.left.length || this.sampling) return
    if (this.playing || this.ghost !== null) this._backTo(this.cue)
    else if (this.pos >= this.left.length) this._jump(this.cue)
    else if (Math.abs(this.pos - this.cue) < 1) {
      this._start()
      this.sampling = this.playing
    } else {
      this.cue = this.quantized(this.pos)
      this._backTo(this.cue)
    }
  }

  cueUp() {
    if (!this.sampling) return
    this.sampling = false
    this._backTo(this.cue)
  }

  seek(pos) {
    this._jump(clamp(pos, 0, this.left.length))
  }

  /** Jumps by a number of beats; a playing loop moves instead. */
  beatJump(beats) {
    const by = beats * this._beat()
    if (this.loop?.active) return this.loopMove(by)
    const target = this.pos + by
    if (target < this.left.length) this._jump(Math.max(0, target), true)
  }

  _start() {
    if (this.speed) this._leaveTail()
    if (this.ghost !== null && this._free()) { // the end of a slip pause
      this.pos = this.ghost
      this.ghost = null
    }
    if (this.pos >= this.left.length) return
    this.playing = true
    this.motor = 1
    this.speed = this._playSpeed()
    this.level = 0
    this.started = null
    this.primed = false
    this.relock = true
  }

  _pause() {
    if (this.settings.vinyl) this._slipStart()
    this._stop(this.settings.vinyl ? this.settings.stopTime : 0)
  }

  /** Stops at once with a short fade, or slows down like a record over `seconds`. */
  _stop(seconds = 0) {
    this.playing = false
    this.started = null
    if (seconds) return
    this._leaveTail()
    this.motor = 0
    this.speed = 0
  }

  _backTo(pos) {
    this.ghost = null
    this.reverse = false
    if (this.loop?.active) this.loop = { ...this.loop, active: false }
    this._stop()
    this.pos = pos
  }

  _jump(pos, keepLoop = false) {
    if (this.speed) this._leaveTail()
    if (!keepLoop && this.loop?.active && (pos < this.loop.in || pos >= this.loop.out)) this._endLoop()
    this.pos = pos
    this.primed = false
    this.wrapped = false
    this.started = null
    this.relock = true
  }

  // ── Beats ──

  _beat() {
    return this.grid ? beatLength(this.grid, this.sampleRate) : this.sampleRate / 2
  }

  /** QUANTIZE: the closest beat, or the same position when it is off. */
  quantized(pos) {
    const { quantum } = this.settings
    return quantum && this.grid ? clamp(snap(this.grid, pos, quantum, this.sampleRate), 0, this.left.length) : pos
  }

  /** Where to land so that a jump to `target` keeps the rhythm: as far from it as the playhead is from its closest beat. */
  _inTime(target) {
    return this.playing ? target + this.pos - this.quantized(this.pos) : target
  }

  /** CUE/LOOP CALL. A paused deck waits there; on air the track goes on, and CUE or RELOOP will jump there. */
  call({ pos, loop = null }) {
    this.cue = pos
    if (!this.playing) this._backTo(pos)
    if (!this.loop?.active) this.loop = loop && { ...loop, active: !this.playing }
  }

  // ── Hot cues ──

  hotDown({ pos, loop = null, gate = false }) {
    if (!this.left.length) return
    const { playing } = this
    if (playing) {
      this._slipStart()
      if (this.ghost !== null) this.holding = pos
    } else if (gate) this.gate = pos
    const target = this._inTime(pos)
    this.loop = loop ? { ...loop, active: true } : this.loop && { ...this.loop, active: false }
    this._jump(target, true)
    if (!playing) this._start()
  }

  hotUp() {
    if (this.gate !== null) this._backTo(this.gate)
    this.gate = null
    if (this.holding === null) return
    this.holding = null
    if (this.loop?.active) this._endLoop()
    this._slipEnd()
  }

  // ── Loops ──

  loopIn(pos) {
    const point = this.quantized(pos)
    this.cue = point
    this.loop = { in: point, out: null, active: false }
  }

  loopOut(pos) {
    const point = this.quantized(pos)
    if (this.loop && point - this.loop.in >= this._shortest()) this._setLoop(this.loop.in, point)
  }

  /** 4 BEAT, 8 BEAT… from `pos`, where the user hears the track: slightly behind the playhead of the engine. */
  beatLoop({ beats, pos }) {
    const start = this.quantized(pos)
    this._setLoop(start, start + beats * this._beat())
  }

  loopScale(factor) {
    if (!this.loop?.out) return
    const length = (this.loop.out - this.loop.in) * factor
    if (length < this._shortest() || this.loop.in + length > this.left.length) return
    if (this.loop.active) this._setLoop(this.loop.in, this.loop.in + length)
    else this.loop = { ...this.loop, out: this.loop.in + length }
  }

  /** RELOOP/EXIT */
  loopToggle() {
    if (!this.loop?.out) return
    if (this.loop.active) {
      this._endLoop()
      this._slipEnd()
    } else {
      const { in: start, out } = this.loop
      const inside = this.pos >= start && this.pos < out
      if (!inside) this._jump(this._inTime(start), true)
      this._setLoop(start, out)
    }
  }

  /** Moves the whole loop, and the playhead with it, by a number of samples. */
  loopMove(by) {
    const { loop } = this
    if (!loop?.out || loop.in + by < 0 || loop.out + by > this.left.length) return
    this.loop = { ...loop, in: loop.in + by, out: loop.out + by }
    if (loop.active) this._jump(this.pos + by, true)
  }

  /** IN ADJUST and OUT ADJUST. */
  loopAdjust({ point, by }) {
    if (!this.loop?.out) return
    const loop = { ...this.loop, [point]: clamp(this.loop[point] + by, 0, this.left.length) }
    if (loop.out - loop.in < this._shortest()) return
    if (loop.active) this._setLoop(loop.in, loop.out)
    else this.loop = loop
  }

  _shortest() {
    return 0.01 * this.sampleRate * Math.max(1, this.base)
  }

  /** A loop saved with the track: RELOOP will play it. */
  setLoop(loop) {
    this.loop = { ...loop, active: false }
  }

  _setLoop(start, out) {
    if (!(out > start)) return
    if (this.playing) this._slipStart()
    this._refresh()
    this.loop = { in: start, out, active: true }
    if (this.pos >= out) this._jump(start + ((this.pos - start) % (out - start)), true)
  }

  _endLoop() {
    this._refresh()
    this.loop = { ...this.loop, active: false }
    this.wrapped = false
  }

  // ── SLIP and REVERSE ──

  _slipStart(always = false) {
    if ((this.settings.slip || always) && this.playing) this.ghost ??= this.pos
  }

  /** Nothing keeps the playhead away from normal playback. */
  _free() {
    return this.holding === null && !this.hand && !this.reverse && !this.loop?.active
  }

  /** Back to where normal playback would be. */
  _slipEnd() {
    if (this.ghost === null || !this.playing || !this._free()) return
    this._jump(this.ghost)
    this._start()
  }

  setReverse({ on, slip = false }) {
    if (on === this.reverse) return
    if (on) this._slipStart(slip)
    if (this.playing) this._leaveTail()
    this.reverse = on
    this.primed = false
    if (this.playing) this.speed = this._playSpeed()
    if (!on) this._slipEnd()
  }

  // ── Jog wheel ──

  touch() {
    if (this.hand || !this.left.length) return
    this._slipStart()
    if (this.stretching) this._leaveTail()
    this.hand = { target: 0, done: 0, speed: 0 }
    this.started = null
  }

  /** `by`: samples of track the hand has moved the record by. */
  turn(by) {
    if (this.hand) this.hand.target += by
  }

  release() {
    if (!this.hand) return
    this.hand = null
    this.relock = true
    this._slipEnd()
  }

  /** Pitch bend by the edge of the jog wheel. */
  push(by) {
    if (!this.playing) return
    this.nudge += by
    this.locked = false
  }

  bend(amount) {
    this.hold = amount
    if (amount) this.locked = false
  }

  // ── TOUCH CUE ──

  /** Plays the track from another place for the headphones only, until `null`. */
  listen(pos) {
    for (const head of this.heads) head.slope = -this.fadeStep
    if (pos !== null) this.heads.push({ pos, level: 0, slope: this.fadeStep })
  }

  // shortcut: TOUCH CUE follows the tempo but not MASTER TEMPO, give it its own stretcher if the change of pitch disturbs
  renderHeads(outL, outR, n) {
    outL.fill(0)
    outR.fill(0)
    for (const head of this.heads) this._sample(head, outL, outR, n, this.base, this.base, head.slope)
    this.heads = this.heads.filter(({ level, slope }) => level > 0 || slope > 0)
  }

  // ── Sound ──

  _playSpeed() {
    return (this.reverse ? -1 : 1) * (this.base * (1 + this.hold + this.correction))
  }

  /** Speed at the end of this block. */
  _nextSpeed(n) {
    const { sampleRate, settings } = this
    const target = this.playing && !this.hand ? 1 : 0
    if (this.motor !== target) {
      const seconds = Math.max(TOUCH, target ? settings.startTime : settings.stopTime)
      const step = n / (seconds * sampleRate)
      this.motor += clamp(target - this.motor, -step, step)
    }
    let speed = this.motor * this._playSpeed()
    if (this.nudge && this.playing) {
      const pushed = Math.abs(this.nudge) < 0.5 ? this.nudge : this.nudge * Math.min(1, n / (NUDGE * sampleRate))
      this.nudge -= pushed
      speed += pushed / n
    }
    const { hand } = this
    if (hand) { // a critically damped spring pulls the record after the hand
      const t = n / sampleRate
      const decay = Math.exp(-HAND * t)
      const behind = hand.done - hand.target
      const c = hand.speed + HAND * behind
      hand.done = hand.target + (behind + c * t) * decay
      hand.speed = (hand.speed - HAND * c * t) * decay
      speed += hand.speed / sampleRate
      if (Math.abs(speed) < 1e-4) speed = 0
    }
    return speed
  }

  _wantsStretch() {
    const { masterTempo, keyShift } = this.settings
    if (!this.stretcher || !this.playing || this.hand || this.motor < 1) return false
    return (keyShift !== 0 || (masterTempo && Math.abs(this.base - 1) > 1e-6)) && this.base > 0.25 && this.base < 4
  }

  _pitch(speed) {
    const shift = 2 ** (this.settings.keyShift / 12)
    return this.settings.masterTempo ? shift : shift * Math.abs(speed)
  }

  render(outL, outR, n, time) {
    outL.fill(0)
    outR.fill(0)
    const from = this.speed
    const to = this._nextSpeed(n)
    if ((from || to) && this.left.length) {
      const stretching = this._wantsStretch()
      if (stretching !== this.stretching) {
        this._leaveTail()
        this.stretching = stretching
        this.primed = false
      }
      this._goRound(n, Math.max(Math.abs(from), Math.abs(to)))
      this.started ??= { time, pos: this.pos }
      if (stretching) this._stretch(outL, outR, n, from, to)
      else this._sample(this, outL, outR, n, from, to, this.fadeStep)
      this._stayInside()
    }
    this.speed = this.motor || this.hand ? to : 0
    if (this.ghost !== null) this.ghost = Math.min(this.left.length, this.ghost + this.base * n)
    if (this.tails.length) this._fadeTails(outL, outR, n)
  }

  /** Active loop: goes back just before the end, so that the cross-fade is over when the loop point is heard. */
  _goRound(n, speed) {
    const { loop, reverse, pos, stretching } = this
    if (!loop?.active || this.hand) return
    const length = loop.out - loop.in
    const reach = speed * (n + (stretching ? 0 : FADE * this.sampleRate))
    if (reverse ? pos < loop.in || pos - reach >= loop.in : pos + reach < loop.out) return
    if (!stretching) this._leaveTail()
    this.pos += reverse ? length : -length * Math.max(1, Math.ceil((pos - loop.out) / length))
    this.wrapped = true
  }

  _stayInside() {
    const end = this.left.length
    if (this.pos >= end) this.pos = end
    else if (this.pos <= 0 && (this.reverse || this.hand)) this.pos = 0
    else return
    if (this.hand) return
    this._stop()
    this.level = 0
    this.tails = []
  }

  /** Reads the track at any speed, from `head.pos`, with `head.level` rising or falling by `slope` per sample. */
  _sample(head, outL, outR, n, from, to, slope) {
    const { left, right } = this
    const fastest = Math.max(Math.abs(from), Math.abs(to))
    const table = TABLES[fastest <= 1.25 ? 0 : fastest <= 2.5 ? 1 : 2]
    let { pos, level } = head
    let speed = from
    const acceleration = (to - from) / n
    for (let i = 0; i < n; i++) {
      level = clamp(level + slope, 0, 1)
      speed += acceleration
      const at = Math.floor(pos)
      const phase = (pos - at) * PHASES
      const p = Math.floor(phase)
      const w = phase - p
      const first = at - TAPS / 2 + 1
      const start = Math.max(0, -first)
      const end = Math.min(TAPS, left.length - first)
      let l = 0
      let r = 0
      for (let k = start, c = p * TAPS + start; k < end; k++, c++) {
        const g = table[c] + (table[c + TAPS] - table[c]) * w
        l += left[first + k] * g
        r += right[first + k] * g
      }
      const gain = level * Math.min(1, Math.abs(speed) * 50) // a stopped track is silent, not stuck on one sample
      outL[i] += l * gain
      outR[i] += r * gain
      pos += speed
    }
    head.pos = pos
    head.level = level
  }

  _stretch(outL, outR, n, from, to) {
    const speed = (from + to) / 2
    const pitch = this._pitch(speed)
    if (!this.primed) {
      this.stretcher.prime(this.read, this.pos, speed, pitch)
      this.primed = true
    }
    this.stretcher.render(this.read, this.pos, speed, pitch, outL, outR, n)
    for (let i = 0; i < n && this.level < 1; i++) {
      this.level = Math.min(1, this.level + this.fadeStep)
      outL[i] *= this.level
      outR[i] *= this.level
    }
    this.pos += speed * n
  }

  /** Copies the track as it will be heard around the playhead: backwards in reverse, and folded into the active loop. */
  read(outL, outR, start, direction) {
    const { left, right, loop } = this
    const n = outL.length
    if (!loop?.active) {
      if (direction > 0 && start >= 0 && start + n <= left.length) {
        outL.set(left.subarray(start, start + n))
        outR.set(right.subarray(start, start + n))
        return
      }
      for (let i = 0; i < n; i++) {
        const p = start + i * direction
        outL[i] = left[p] ?? 0
        outR[i] = right[p] ?? 0
      }
      return
    }
    const loopIn = Math.round(loop.in)
    const length = Math.round(loop.out - loop.in)
    const loopOut = loopIn + length
    const fade = FADE * this.sampleRate
    const foldEnd = direction > 0 || this.wrapped
    const foldStart = direction < 0 || this.wrapped
    for (let i = 0; i < n; i++) {
      let p = start + i * direction
      if (p >= loopOut && foldEnd) p = loopIn + ((p - loopIn) % length)
      else if (p < loopIn && foldStart) p = loopOut - 1 - ((loopOut - 1 - p) % length)
      let l = left[p] ?? 0
      let r = right[p] ?? 0
      if (foldEnd && p < loopOut && p >= loopOut - fade) {
        const g = (loopOut - p) / fade
        l = l * g + (left[p - length] ?? 0) * (1 - g)
        r = r * g + (right[p - length] ?? 0) * (1 - g)
      }
      outL[i] = l
      outR[i] = r
    }
  }

  /** The loop is about to change: what was computed ahead with the old one must go. */
  _refresh() {
    if (!this.stretching || !this.primed) return
    this._leaveTail()
    this.primed = false
  }

  /** Lets the current sound fade out by itself while something else starts. */
  _leaveTail() {
    if (this.level > 0) {
      if (this.stretching && this.primed) {
        const n = Math.ceil(FADE * this.sampleRate)
        const l = new Float32Array(n)
        const r = new Float32Array(n)
        this.stretcher.render(this.read, this.pos, this.speed, this._pitch(this.speed), l, r, n)
        this.tails.push({ l, r, at: 0, level: this.level })
      } else this.tails.push({ pos: this.pos, level: this.level, speed: this.speed })
    }
    this.level = 0
  }

  _fadeTails(outL, outR, n) {
    for (const tail of this.tails) {
      if (!tail.l) this._sample(tail, outL, outR, n, tail.speed, tail.speed, -this.fadeStep)
      for (let i = 0; tail.l && i < n && tail.level > 0; i++) {
        tail.level = tail.at < tail.l.length ? Math.max(0, tail.level - this.fadeStep) : 0
        outL[i] += (tail.l[tail.at] ?? 0) * tail.level
        outR[i] += (tail.r[tail.at] ?? 0) * tail.level
        tail.at++
      }
    }
    this.tails = this.tails.filter(tail => tail.level > 0)
  }
}
