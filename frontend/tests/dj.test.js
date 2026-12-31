import test from 'node:test'
import assert from 'node:assert/strict'
import { Mixer } from '../src/dj/core.js'
import { Deck } from '../src/dj/deck.js'
import { BEAT_FX, COLOR_FX, crossfaderGain, dbToGain, DEFAULT_DECK, DEFAULT_MIXER, gainToDb, knobGain } from '../src/dj/laws.js'
import { Stretcher } from '../src/dj/stretch.js'
import { analyse } from '../src/dj/analysis.js'
import { lastSound, pickNext, tempoGap, waveTempo } from '../src/dj/automix.js'
import { cleanSaved, nextMemory, withMemory, withoutMemory } from '../src/dj/cues.js'
import { beatRatio, normalized, snap, tappedBpm, wrapPhase } from '../src/dj/grid.js'
import { wavHeader } from '../src/dj/wav.js'
import { beatsText, camelot, compatible, formatTime, keysGoingWith, keySyncShift, nextRange, rangeFor, shiftedKey, tempoFor } from '../src/dj/music.js'

const SR = 48000
const sine = (frequency, seconds, amplitude = 0.25) =>
  Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => amplitude * Math.sin((2 * Math.PI * frequency * i) / SR))
const load = (deck, wave, cue = 0) => ({ type: 'load', deck, left: wave, right: wave.slice(), cue })
const settings = (patch = {}, ...channels) => ({
  type: 'mixer',
  mixer: { ...DEFAULT_MIXER, ...patch, channels: DEFAULT_MIXER.channels.map((c, i) => ({ ...c, ...channels[i] })) },
})

function render(mixer, seconds) {
  const out = new Float32Array(Math.ceil((seconds * SR) / 128) * 128)
  for (let i = 0; i < out.length; i += 128) mixer.process(out.subarray(i, i + 128), new Float32Array(128), 128, i / SR)
  return out
}
const level = wave => gainToDb(Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length))

/** Gain in dB of the whole chain at one frequency, once the controls have settled. */
function response(frequency, ...commands) {
  const mixer = new Mixer(SR)
  const wave = sine(frequency, 1.5)
  commands.concat(load(0, wave), { type: 'play', deck: 0 }).forEach(c => mixer.command(c))
  return level(render(mixer, 1).subarray(SR / 2)) - level(wave)
}

test('controls in the middle leave the sound unchanged', () => {
  for (const f of [30, 60, 250, 700, 2500, 8000, 16000]) assert.ok(Math.abs(response(f)) < 0.1, `${f} Hz: ${response(f)} dB`)
})

test('tempo reads between samples without dulling the highs', () => {
  for (const f of [100, 1000, 10000, 16000]) {
    const gain = response(f, { type: 'deck', deck: 0, settings: { ...DEFAULT_DECK, tempo: 1.0371 } })
    assert.ok(Math.abs(gain) < 0.5, `${f} Hz: ${gain} dB`)
  }
})

test('isolator and kill switches remove a band, EQ stops at -26 dB', () => {
  for (const [f, band, kill] of [[60, 'low', 'killLow'], [800, 'mid', 'killMid'], [8000, 'hi', 'killHi']]) {
    assert.ok(response(f, settings({ isolator: true }, { [band]: -1 })) < -30, band)
    assert.ok(response(f, settings({}, { [kill]: true })) < -30, kill)
    assert.ok(Math.abs(response(f, settings({}, { [band]: -1 })) + 26) < 3, `${band} EQ`) // the neighbouring bands leak a little
    assert.ok(Math.abs(response(f, settings({}, { [band]: 1 })) - 6) < 0.5, `${band} boost`)
  }
})

test('the master never exceeds its ceiling with everything at maximum', () => {
  const mixer = new Mixer(SR)
  const full = { trim: 1, hi: 1, mid: 1, low: 1 }
  let seed = 1
  const noise = Float32Array.from({ length: 2 * SR }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1)
  mixer.command(settings({}, full, full))
  for (const deck of [0, 1]) for (const c of [load(deck, deck ? noise : sine(55, 2, 1)), { type: 'play', deck }]) mixer.command(c)
  const peak = render(mixer, 1.9).reduce((max, v) => Math.max(max, Math.abs(v)), 0)
  assert.ok(peak <= dbToGain(-1) + 1e-6, `${peak}`)
  assert.equal(mixer.snapshot(0).clip, true)
})

test('CUE and PLAY follow the CDJ', () => {
  const deck = new Deck(SR)
  const run = blocks => { for (let i = 0; i < blocks; i++) deck.render(new Float32Array(128), new Float32Array(128), 128, 0) }
  deck.load({ left: sine(440, 1), right: sine(440, 1), cue: 1000 })
  deck.cueDown(); run(10)
  assert.equal(deck.pos, 1000 + 1280, 'held: plays from the cue point')
  deck.cueUp()
  assert.deepEqual([deck.playing, deck.pos], [false, 1000], 'released: back to the cue point')
  deck.cueDown(); deck.play(); deck.cueUp()
  assert.equal(deck.playing, true, 'PLAY while CUE is held keeps playing')
  run(5); deck.cueDown(); deck.cueUp()
  assert.deepEqual([deck.playing, deck.pos], [false, 1000], 'playing: jumps to the cue point and stops')
  deck.seek(5000); deck.cueDown(); deck.cueUp()
  assert.deepEqual([deck.playing, deck.cue], [false, 5000], 'paused elsewhere: sets the cue point')
  deck.play(); run(1000)
  assert.deepEqual([deck.playing, deck.pos], [false, SR], 'stops at the end')
  deck.play()
  assert.equal(deck.playing, false)
  deck.cueDown()
  assert.deepEqual([deck.cue, deck.pos], [5000, 5000], 'CUE at the end returns to the cue point')
})

test('starting, stopping and jumping do not click', () => {
  const mixer = new Mixer(SR)
  const slope = wave => wave.reduce((max, v, i) => (i ? Math.max(max, Math.abs(v - wave[i - 1])) : 0), 0)
  mixer.command(load(0, sine(100, 3, 0.5)))
  const parts = [{ type: 'play', deck: 0 }, { type: 'seek', deck: 0, value: 60123 }, { type: 'play', deck: 0 }]
  const out = parts.flatMap(command => { mixer.command(command); return [...render(mixer, 0.1)] })
  // A 100 Hz sine at 0.5 moves by 0.0065 per sample; a click would be a step close to 0.5
  assert.ok(slope(out) < 0.02, `${slope(out)}`)
})

test('crossfader curves', () => {
  for (const curve of ['cut', 'mid', 'smooth']) {
    assert.equal(crossfaderGain('A', -1, curve), 1)
    assert.ok(crossfaderGain('A', 1, curve) < 1e-9)
    assert.ok(Math.abs(crossfaderGain('A', 0.4, curve) - crossfaderGain('B', -0.4, curve)) < 1e-12)
    assert.equal(crossfaderGain('THRU', 1, curve), 1)
  }
  assert.equal(crossfaderGain('A', 0, 'mid'), 1)
  assert.ok(Math.abs(gainToDb(crossfaderGain('A', 0, 'smooth')) + 3.01) < 0.01)
  assert.deepEqual([knobGain(-1, 6), knobGain(0, 6), gainToDb(knobGain(1, 6)).toFixed(6)], [0, 1, '6.000000'])
})

test('automatic crossfade lasts the requested time, even if a knob moves meanwhile', () => {
  const mixer = new Mixer(SR)
  const autofade = { from: -0.5, to: 1, seconds: 1 }
  mixer.command(settings({ crossfader: -0.5 }))
  mixer.command(settings({ crossfader: -0.5, autofade }))
  render(mixer, 0.5)
  mixer.command(settings({ crossfader: 0.1, autofade }, { hi: 0.5 }))
  assert.ok(Math.abs(mixer.crossfader - 0.25) < 0.01, `${mixer.crossfader}`)
  render(mixer, 0.51)
  assert.equal(mixer.crossfader, 1)
})

test('unloading a track gives its memory back', () => {
  const mixer = new Mixer(SR)
  const track = load(1, sine(440, 1))
  mixer.command(track)
  assert.deepEqual(mixer.command({ type: 'unload', deck: 1 }), { freed: [track.left.buffer, track.right.buffer] })
  assert.equal(mixer.command({ type: 'unload', deck: 1 }), undefined)
  assert.equal(level(render(mixer, 0.1)), -Infinity)
})

test('analysis: first sound, loudness, automatic gain and bands', () => {
  const wave = new Float32Array(3 * SR)
  wave.set(sine(997, 2, 0.5), SR)
  const { cue, loudness, autoGain, bands } = analyse(wave, wave, SR)
  assert.ok(Math.abs(cue / SR - 1) < 0.003, `${cue / SR}`)
  assert.ok(Math.abs(loudness + 6.02) < 0.5, `${loudness}`) // a full-scale stereo sine is 0 LUFS, less at the edges
  assert.ok(Math.abs(gainToDb(autoGain) - (-14 - loudness)) < 0.01)
  assert.equal(bands[0].length, 900)
  assert.equal(bands[1][100], 0)
  assert.ok(bands[1][600] > 200)
  const quiet = analyse(sine(997, 2, 0.02), sine(997, 2, 0.02), SR)
  assert.ok(Math.abs(gainToDb(quiet.autoGain) - 12) < 0.01, 'boost is limited')
  assert.equal(analyse(new Float32Array(SR), new Float32Array(SR), SR).autoGain, 1, 'silence')
})

test('Camelot codes, tempo ranges and times', () => {
  assert.deepEqual([['A', 'minor'], ['C', 'major'], ['G#', 'minor'], ['F#', 'major'], ['D', 'minor'], ['', '']].map(k => camelot(...k)),
    ['8A', '8B', '1A', '2B', '7A', ''])
  assert.deepEqual([6, 10, 16, 100].map(r => nextRange(r, 0)), [10, 16, 100, 6])
  assert.equal(nextRange(100, 12), 16)
  assert.equal(tempoFor(120, 126, 6).tempo.toFixed(6), '5.000000')
  assert.equal(tempoFor(120, 135, 6).range, 16)
  assert.deepEqual(tempoFor(100, 500, 6), { tempo: 100, range: 100 })
  assert.deepEqual([0, 83.42, 60, -1].map(formatTime), ['0:00.0', '1:23.4', '1:00.0', '0:00.0'])
})

// ── Beats, loops and MASTER TEMPO ─────────────────────────────────────────────

/** Short clicks on every beat, the first one at `first` seconds. */
function clicks(bpm, seconds, first = 0) {
  const wave = new Float32Array(Math.round(seconds * SR))
  for (let b = 0; ; b++) {
    const at = (first + (b * 60) / bpm) * SR
    if (at + 300 > wave.length) return wave
    for (let i = Math.ceil(at); i < at + 300; i++) wave[i] = 0.5 * Math.exp((at - i) / 40) * Math.sin((i - at) * 0.5)
  }
}
const deckOf = (deck, patch) => ({ type: 'deck', deck, settings: { ...DEFAULT_DECK, ...patch } })
const grid = (deck, bpm, first = 0) => ({ type: 'grid', deck, grid: { bpm, first: first * SR } })
const only = deck => settings({}, { fader: deck === 0 ? 1 : 0 }, { fader: deck === 1 ? 1 : 0 })
const stretchers = await Promise.all([Stretcher.create(SR), Stretcher.create(SR)])

/** Times of the clicks, in seconds: centre of each burst of energy. */
function clickTimes(wave) {
  const times = []
  for (let i = 0; i < wave.length; i++) {
    if (Math.abs(wave[i]) < 0.02) continue
    let energy = 0
    let moment = 0
    for (let k = i; k < Math.min(wave.length, i + 1200); k++) {
      energy += wave[k] ** 2
      moment += k * wave[k] ** 2
    }
    times.push(moment / energy / SR)
    i += 4800
  }
  return times
}

/** Worst distance between the beats of the two decks after `seconds`, heard one deck at a time from the same commands. */
function syncError(commands, seconds = 20) {
  const [a, b] = [0, 1].map(heard => {
    const mixer = new Mixer(SR, stretchers)
    commands.concat(only(heard)).forEach(c => mixer.command(c))
    mixer.command({ type: 'play', deck: 0 })
    render(mixer, 1.234)
    mixer.command({ type: 'play', deck: 1 })
    return clickTimes(render(mixer, seconds)).slice(1, -1)
  })
  return Math.max(...b.map(t => Math.min(...a.map(u => Math.abs(u - t)))))
}
const pair = (bpmA, bpmB, patch = {}) => [
  load(0, clicks(bpmA, 40, 0.3)), load(1, clicks(bpmB, 40, 0.11)), grid(0, bpmA, 0.3), grid(1, bpmB, 0.11),
  { type: 'leader', leader: 0 }, deckOf(0, { tempo: 1.03, ...patch }), deckOf(1, { sync: true, ...patch }),
]

test('BEAT SYNC lines the beats up, with and without MASTER TEMPO, and at half speed', () => {
  assert.ok(syncError(pair(120, 128)) < 0.001, `${syncError(pair(120, 128))}`)
  assert.ok(syncError(pair(120, 128, { masterTempo: true })) < 0.005, `${syncError(pair(120, 128, { masterTempo: true }))}`)
  assert.ok(syncError(pair(170, 86)) < 0.001, `${syncError(pair(170, 86))}`)
})

test('a synced deck moved by hand keeps the tempo only, until SYNC is pressed again', () => {
  const mixer = new Mixer(SR, stretchers)
  pair(120, 128).forEach(c => mixer.command(c))
  for (const deck of [0, 1]) mixer.command({ type: 'play', deck })
  const gap = () => {
    const beat = d => (d.pos - d.grid.first) / ((60 * SR) / d.grid.bpm)
    const beats = beat(mixer.decks[0]) - beat(mixer.decks[1])
    return (beats - Math.round(beats)) * 0.5
  }
  render(mixer, 1)
  assert.ok(Math.abs(gap()) < 0.0005, `${gap()}`)
  mixer.command({ type: 'push', deck: 1, value: 480 })
  render(mixer, 3)
  assert.ok(Math.abs(gap() + 0.0099) < 0.001, `${gap()}`)
  mixer.command({ type: 'lock', deck: 1 })
  render(mixer, 0.1)
  assert.ok(Math.abs(gap()) < 0.0005, `${gap()}`)
})

test('MASTER TEMPO keeps 440 Hz at any speed, KEY SHIFT moves it by semitones', () => {
  const pitch = patch => {
    const mixer = new Mixer(SR, stretchers)
    ;[load(0, sine(440, 12)), deckOf(0, patch), { type: 'play', deck: 0 }].forEach(c => mixer.command(c))
    const wave = render(mixer, 8).subarray(SR)
    let first = 0
    let last = 0
    let count = -1
    for (let i = 1; i < wave.length; i++) if (wave[i - 1] < 0 && wave[i] >= 0) { first ||= i; last = i; count++ }
    return (count * SR) / (last - first)
  }
  for (const tempo of [0.92, 0.97, 1.03, 1.08]) {
    assert.ok(Math.abs(pitch({ tempo, masterTempo: true }) - 440) < 0.5, `${tempo}: ${pitch({ tempo, masterTempo: true })}`)
    assert.ok(Math.abs(pitch({ tempo }) - 440 * tempo) < 0.5)
  }
  const cents = (frequency, target) => Math.abs(1200 * Math.log2(frequency / target))
  assert.ok(cents(pitch({ keyShift: 2 }), 493.88) < 5)
  assert.ok(cents(pitch({ keyShift: -1, tempo: 1.05, masterTempo: true }), 415.3) < 5)
})

test('a 4-beat loop at 128 BPM lasts exactly 1.875 s and does not click', () => {
  const mixer = new Mixer(SR)
  const wave = sine(100, 20, 0.5)
  ;[load(0, wave), grid(0, 128), deckOf(0, { quantum: 1 }), { type: 'play', deck: 0 }].forEach(c => mixer.command(c))
  render(mixer, 3.8) // just after beat 8
  mixer.command({ type: 'beatLoop', deck: 0, value: { beats: 4, pos: mixer.decks[0].pos } })
  assert.deepEqual(mixer.decks[0].loop, { in: 8 * 22500, out: 12 * 22500, active: true })
  const [deck] = mixer.decks // heard before the mixer, whose filters shift the phase
  const start = deck.pos - 180000
  const out = new Float32Array(128 * 4875)
  for (let i = 0; i < out.length; i += 128) deck.render(out.subarray(i, i + 128), new Float32Array(128), 128, 0)
  const steps = out.reduce((max, v, i) => (i ? Math.max(max, Math.abs(v - out[i - 1])) : 0), 0)
  assert.ok(steps < 0.02, `${steps}`)
  let difference = 0 // with the track read in a circle of exactly 90000 samples, outside the 3 ms cross-fade
  for (let i = 0; i < out.length; i++) {
    const at = (start + i) % 90000
    if (at > 200 && at < 90000 - 300) difference = Math.max(difference, Math.abs(out[i] - wave[180000 + at]))
  }
  assert.ok(difference < 1e-4, `${difference}`)
})

test('beat arithmetic', () => {
  const at = { bpm: 120, first: 1000 }
  assert.equal(snap(at, 25500, 1, SR), 25000)
  assert.equal(snap(at, 12500, 0.5, SR), 13000)
  assert.equal(wrapPhase(3.75), -0.25)
  assert.deepEqual([beatRatio(174, 87), beatRatio(87, 174), beatRatio(120, 128)], [0.5, 2, 1])
  assert.deepEqual(normalized({ bpm: 120, first: 5.5 }), { bpm: 120, first: 1.5 })
  assert.deepEqual(normalized({ bpm: 120, first: -0.5 }), { bpm: 120, first: 1.5 })
  assert.equal(tappedBpm([0, 500]), null)
  assert.equal(tappedBpm([0, 500, 1000, 1500]), 120)
})

test('keys: shift, compatibility and KEY SYNC', () => {
  assert.equal(shiftedKey('B', 1), 'C')
  assert.equal(shiftedKey('C', -1), 'B')
  assert.ok(['8A', '7A', '9A', '8B'].every(k => compatible('8A', k)))
  assert.ok(!['10A', '7B', '9B', ''].some(k => compatible('8A', k)))
  assert.ok(compatible('12B', '1B'))
  const deck = (key, mode, keyShift = 0) => ({ track: { key, mode }, keyShift })
  assert.equal(keySyncShift(deck('A', 'minor'), deck('C', 'major')), 0) // relatives
  assert.equal(keySyncShift(deck('A', 'minor'), deck('A#', 'minor')), 1)
  assert.equal(keySyncShift(deck('A', 'minor'), { track: null, keyShift: 0 }), null)
  assert.equal(rangeFor(-40, 6), 100)
  assert.equal(rangeFor(3, 10), 10)
})

test('beat grid of a drum track: exact tempo and position, on the kick and not on the hi-hat', () => {
  const [bpm, first] = [127, 0.2]
  const wave = new Float32Array(60 * SR)
  const hit = (time, seconds, sound) => {
    const from = Math.round(time * SR)
    for (let i = 0; i < seconds * SR && from + i < wave.length; i++) wave[from + i] += sound(i / SR) * Math.exp((-5 * i) / (seconds * SR))
  }
  let seed = 1
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  for (let b = 0; first + (b * 60) / bpm < 60; b++) {
    hit(first + (b * 60) / bpm, 0.15, t => 0.8 * Math.sin(2 * Math.PI * 55 * t))
    hit(first + ((b + 0.5) * 60) / bpm, 0.05, () => 0.4 * noise())
  }
  const { grid: found } = analyse(wave, wave.slice(), SR, 126.8)
  assert.ok(Math.abs(found.bpm - bpm) < 0.01, `${found.bpm}`)
  const off = wrapPhase(((found.first - first) * bpm) / 60) * (60 / bpm)
  assert.ok(Math.abs(off) < 0.005, `${off}`)
})

test('jog wheel: the record follows the hand, a push on the edge moves it for a moment only', () => {
  const mixer = new Mixer(SR)
  ;[load(0, sine(300, 20)), deckOf(0), { type: 'play', deck: 0 }].forEach(c => mixer.command(c))
  render(mixer, 1)
  const deck = mixer.decks[0]
  mixer.command({ type: 'touch', deck: 0 })
  render(mixer, 0.1)
  const held = deck.pos
  mixer.command({ type: 'turn', deck: 0, value: -4800 })
  render(mixer, 0.2)
  assert.ok(Math.abs(deck.pos - (held - 4800)) < 0.02 * 4800, `${deck.pos - held}`)
  mixer.command({ type: 'release', deck: 0 })
  render(mixer, 1)
  assert.ok(Math.abs(deck.pos - (held - 4800 + SR)) < 0.02 * SR)
  const before = deck.pos
  mixer.command({ type: 'push', deck: 0, value: 960 })
  render(mixer, 1)
  assert.ok(Math.abs(deck.pos - before - 960 - SR) < 130, `${deck.pos - before - SR}`)
  assert.equal(deck.speed, 1)
})

/** Plays both outputs of the mixer for a while. */
function renderAll(mixer, seconds, preview) {
  const n = Math.ceil((seconds * SR) / 128)
  const out = [0, 1, 2, 3].map(() => new Float32Array(n * 128))
  for (let b = 0; b < n; b++) {
    const [l, r, hl, hr] = out.map(o => o.subarray(b * 128, b * 128 + 128))
    mixer.process(l, r, 128, 0, hl, hr, ...(preview ? [preview.subarray(b * 128, b * 128 + 128), preview.subarray(b * 128, b * 128 + 128)] : []))
  }
  return out
}
const outputs = (mode, patch = {}) => ({ type: 'outputs', outputs: { mode, speakerDelay: 0, headphoneDelay: 0, ...patch } })
/** Level of one frequency in a sound, in dB. */
function tone(wave, frequency) {
  let re = 0
  let im = 0
  const from = SR / 2
  for (let i = from; i < wave.length; i++) {
    re += wave[i] * Math.cos((2 * Math.PI * frequency * i) / SR)
    im += wave[i] * Math.sin((2 * Math.PI * frequency * i) / SR)
  }
  return gainToDb((2 * Math.hypot(re, im)) / (wave.length - from))
}

test('headphones: CUE channels, previews and TOUCH CUE never reach the audience', () => {
  // Deck A (500 Hz) is on air. Deck B (900 Hz) is cued with its fader down, a preview plays at 2000 Hz
  const setup = (mode, patch = {}, out) => {
    const mixer = new Mixer(SR)
    ;[load(0, sine(500, 6)), load(1, sine(900, 6)), deckOf(0), deckOf(1), outputs(mode, out),
      settings({ cueLevel: 1, ...patch }, {}, { fader: 0, pfl: true }), { type: 'play', deck: 0 }, { type: 'play', deck: 1 },
    ].forEach(c => mixer.command(c))
    return renderAll(mixer, 2, sine(2000, 2.1))
  }
  const heard = wave => [500, 900, 2000].map(f => tone(wave, f) > -40)

  const two = setup('two')
  assert.deepEqual(two.map(heard), [[true, false, false], [true, false, false], [false, true, true], [false, true, true]])
  assert.ok(tone(two[0], 900) < -90 && tone(two[0], 2000) < -90, 'nothing of the cue in the speakers')
  assert.deepEqual(heard(setup('two', { cueMix: 1 })[2]), [true, false, false], 'MIX on master')
  assert.deepEqual(heard(setup('two', { cueMix: 0.5 })[2]), [true, true, true])
  assert.deepEqual(setup('two', { monoSplit: true }).slice(2).map(heard), [[false, true, true], [true, false, false]])

  const cable = setup('split') // headphones on the left, speakers on the right
  assert.deepEqual(cable.map(heard), [[false, true, true], [true, false, false], [false, false, false], [false, false, false]])
  assert.ok(tone(cable[1], 900) < -90 && tone(cable[1], 2000) < -90)

  const single = setup('single')
  assert.deepEqual(single.map(heard), [[true, false, false], [true, false, false], [false, false, false], [false, false, false]])
})

test('TOUCH CUE plays another place of a deck on air; the delay holds one output back', () => {
  const wave = sine(500, 6)
  wave.set(sine(900, 3), 3 * SR)
  const mixer = new Mixer(SR)
  ;[load(0, wave), deckOf(0), outputs('two', { headphoneDelay: 4800 }), settings({ cueLevel: 1 }), { type: 'play', deck: 0 }].forEach(c => mixer.command(c))
  mixer.command({ type: 'listen', deck: 0, value: 3 * SR })
  const [speakers, , phones] = renderAll(mixer, 2)
  assert.ok(tone(speakers, 500) > -20 && tone(speakers, 900) < -80)
  assert.ok(tone(phones, 900) > -20 && tone(phones, 500) < -80)
  assert.ok(phones.subarray(0, 4800).every(v => v === 0) && Math.abs(phones[4800 + 400]) + Math.abs(phones[4800 + 410]) > 0)
  mixer.command({ type: 'listen', deck: 0, value: null })
  renderAll(mixer, 0.2)
  assert.ok(renderAll(mixer, 0.2)[2].every(v => Math.abs(v) < 1e-6))
})

/** A deck at 120 BPM (24 000 samples per beat), to follow its playhead. */
function player(patch = {}, seconds = 60) {
  const deck = new Deck(SR)
  deck.settings = { ...DEFAULT_DECK, ...patch }
  const wave = sine(100, seconds)
  deck.load({ left: wave, right: wave, cue: 0, grid: { bpm: 120, first: 0 } })
  const run = beats => {
    for (let i = 0; i < beats * 24000; i += 128) {
      const n = Math.min(128, beats * 24000 - i)
      deck.render(new Float32Array(n), new Float32Array(n), n, 0)
    }
    return deck.pos / 24000
  }
  return { deck, run }
}
const near = (a, b, message = '') => assert.ok(Math.abs(a - b) < 0.01, `${message} ${a} instead of ${b}`)

test('hot cues: jump and play, keep the rhythm with QUANTIZE, GATE CUE, hot loops', () => {
  let { deck, run } = player()
  deck.hotDown({ pos: 8 * 24000 })
  near(run(1), 9, 'starts a paused deck')
  deck.hotUp()
  near(run(1), 10, 'goes on after the release')

  ;({ deck, run } = player({ quantum: 1 }))
  deck.play()
  run(1.2) // 0.2 beat late
  deck.hotDown({ pos: 8 * 24000 })
  near(run(1), 9.2, 'as late as before the jump')

  ;({ deck, run } = player())
  deck.hotDown({ pos: 8 * 24000, gate: true })
  run(1)
  deck.hotUp()
  assert.equal(deck.playing, false)
  near(run(1), 8, 'GATE: back to the point')

  deck.hotDown({ pos: 4 * 24000, loop: { in: 4 * 24000, out: 6 * 24000 } })
  near(run(5), 5, 'hot loop')
})

test('BEAT JUMP, loop length, loop move, RELOOP / EXIT and fine adjustment', () => {
  const { deck, run } = player({ quantum: 1 })
  deck.play()
  run(8)
  deck.beatJump(16)
  near(run(0), 24)
  deck.beatJump(-32)
  near(run(0), 0, 'stops at the start of the track')
  run(4)
  deck.loopIn(4.1 * 24000)
  run(4)
  deck.loopOut(7.9 * 24000)
  assert.deepEqual(deck.loop, { in: 96000, out: 192000, active: true })
  assert.equal(deck.cue, 96000)
  deck.loopScale(0.5)
  near(deck.loop.out / 24000, 6)
  deck.loopScale(2)
  deck.loopAdjust({ point: 'out', by: -48 })
  assert.equal(deck.loop.out, 192000 - 48)
  deck.loopAdjust({ point: 'out', by: 48 })
  const before = run(0)
  deck.beatJump(4)
  near(run(0), before + 4, 'BEAT JUMP moves the loop')
  assert.deepEqual([deck.loop.in, deck.loop.out], [192000, 288000])
  run(9)
  assert.ok(deck.pos >= 192000 - 200 && deck.pos <= 288000)
  deck.loopToggle()
  assert.ok(run(8) > 13, 'EXIT')
  deck.loopToggle()
  assert.ok(run(0.01) < 9, 'RELOOP')
})

test('SLIP: the track goes on behind a loop, a scratch, a hot cue, REVERSE and a pause', () => {
  const acts = {
    loop: [d => d.beatLoop({ beats: 1, pos: d.pos }), d => d.loopToggle()],
    scratch: [d => d.touch(), d => d.release()],
    'hot cue': [d => d.hotDown({ pos: 24000 }), d => d.hotUp()],
    reverse: [d => d.setReverse({ on: true }), d => d.setReverse({ on: false })],
    pause: [d => d.play(), d => d.play()],
  }
  for (const [name, [start, end]] of Object.entries(acts)) {
    const { deck, run } = player({ slip: true })
    deck.play()
    run(8)
    start(deck)
    run(3)
    assert.ok(deck.pos < 9.1 * 24000, name)
    end(deck)
    near(run(1), 12, name)
    assert.equal(deck.ghost, null, name)
  }
  const { deck, run } = player() // SLIP REVERSE works with SLIP off
  deck.play()
  run(8)
  deck.setReverse({ on: true, slip: true })
  near(run(2), 6)
  deck.setReverse({ on: false })
  near(run(1), 11)
})

test('REVERSE plays backwards, and inside a loop', () => {
  const { deck, run } = player()
  deck.play()
  run(8)
  deck.setReverse({ on: true })
  near(run(2), 6)
  deck.loop = { in: 5 * 24000, out: 7 * 24000, active: true }
  near(run(2.5), 5.5, 'goes round')
  deck.setReverse({ on: false })
  near(run(1), 6.5)
})

test('CUE/LOOP CALL: a paused deck waits at the point, a deck on air goes on', () => {
  const { deck, run } = player()
  deck.call({ pos: 48000 })
  near(run(1), 2)
  deck.play()
  run(1)
  deck.call({ pos: 0, loop: { in: 0, out: 24000 } })
  near(run(1), 4)
  assert.equal(deck.cue, 0)
  deck.loopToggle()
  assert.ok(run(3) <= 1.01, 'RELOOP plays the called loop')
})

test('saved cues: order, neighbours, and nothing broken comes back from the server', () => {
  let memory = withMemory(withMemory([], { at: 30 }), { at: 10, out: 12 })
  memory = withMemory(memory, { at: 30.0005 })
  assert.deepEqual(memory, [{ at: 10, out: 12 }, { at: 30 }])
  assert.equal(nextMemory(memory, 10, 1).at, 30)
  assert.equal(nextMemory(memory, 30, -1).at, 10)
  assert.equal(nextMemory(memory, 30, 1), undefined)
  assert.deepEqual(withoutMemory(memory, { at: 30 }), [{ at: 10, out: 12 }])

  const empty = { hotCues: {}, memory: [], loop: null, grid: null, trim: 0 }
  for (const junk of [undefined, null, {}, { hotCues: 3, memory: 'x', loop: [], grid: { bpm: 0 }, trim: 'loud' }]) assert.deepEqual(cleanSaved(junk, 100), empty)
  const data = {
    hotCues: { A: { at: 1, name: 'drop', color: '#36b3ff' }, B: { at: 500 }, Z: { at: 1 }, C: { at: 5, out: 4, color: 'url(x)' } },
    memory: [{ at: 9 }, { at: 3, out: 5 }, null], loop: { at: 1, out: 2 }, grid: { bpm: 128, first: 0.1 }, trim: 0.5,
  }
  assert.deepEqual(cleanSaved(data, 100), {
    hotCues: { A: { at: 1, name: 'drop', color: '#36b3ff' }, C: { at: 5 } },
    memory: [{ at: 3, out: 5 }, { at: 9 }], loop: { at: 1, out: 2 }, grid: { bpm: 128, first: 0.1, steadiness: 1 }, trim: 0.5,
  })
})

// ── Effects, REC, MATCH ───────────────────────────────────────────────────────

const noise = seconds => {
  let seed = 7
  return Float32Array.from({ length: seconds * SR }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5)
}
/** Deck A playing at 120 BPM: a beat lasts 0.5 s. */
function playing(wave) {
  const mixer = new Mixer(SR)
  mixer.command({ ...load(0, wave), grid: { bpm: 120, first: 0 } })
  mixer.command({ type: 'play', deck: 0 })
  return mixer
}
const fx = patch => settings({ fx: { ...DEFAULT_MIXER.fx, ...patch } })
const loudest = wave => wave.reduce((max, v) => Math.max(max, Math.abs(v)), 0)
const difference = (a, b) => loudest(a.map((v, i) => v - b[i]))

test('every effect: nothing when off, heard when on, then the sound comes back untouched', () => {
  const wave = noise(16)
  const plain = render(playing(wave), 16)
  const cases = [
    ...Object.keys(COLOR_FX).flatMap(colorFx => [-0.8, 0.8].map(color => [colorFx + color, settings({ colorFx }), settings({ colorFx }, { color })])),
    ...Object.keys(BEAT_FX).map(type => {
      const value = BEAT_FX[type].initial
      return [type, fx({ type, value }), fx({ type, value, on: true, depth: 0.7 })]
    }),
  ]
  for (const [name, off, on] of cases) {
    const mixer = playing(wave)
    mixer.command(off)
    assert.equal(difference(render(mixer, 1), plain), 0, `${name} off`)
    mixer.command(on)
    const wet = render(mixer, 3)
    assert.ok(wet.every(Number.isFinite), name)
    assert.ok(difference(wet, plain.subarray(SR)) > 0.05, `${name} is not heard`)
    mixer.command(off)
    render(mixer, 11)
    assert.ok(difference(render(mixer, 0.5), plain.subarray(15 * SR)) < 1e-4, `${name} leaves something behind`)
  }
})

test('effects at maximum on a loud mix stay under the ceiling of the master', () => {
  const wave = noise(8).map(v => Math.sign(v) * 0.9)
  const loud = { trim: 1, hi: 1, mid: 1, low: 1, color: 1 }
  for (const colorFx of Object.keys(COLOR_FX)) {
    for (const type of ['echo', 'reverb', 'mobius']) {
      const mixer = playing(wave)
      mixer.command(settings({ master: 1, colorFx, fx: { ...DEFAULT_MIXER.fx, type, on: true, depth: 1, value: BEAT_FX[type].values.at(-1) } }, loud))
      assert.ok(loudest(render(mixer, 3)) <= dbToGain(-1) + 1e-4, `${colorFx} + ${type}`)
    }
  }
})

test('SOUND COLOR FX Filter: highs go to the left, lows to the right', () => {
  assert.ok(response(8000, settings({}, { color: -0.8 })) < -20)
  assert.ok(response(60, settings({}, { color: 0.8 })) < -20)
  assert.ok(response(60, settings({}, { color: -0.4 })) > -3)
  assert.ok(response(8000, settings({}, { color: 0.4 })) > -3)
})

test('Delay and Echo repeat on the beat, at any tempo, on the chosen bands only', () => {
  const click = new Float32Array(6 * SR)
  click.set(sine(3000, 0.005, 0.8), SR)
  const echoAt = (patch, deck) => {
    const mixer = playing(click)
    if (deck) mixer.command({ type: 'deck', deck: 0, settings: { ...DEFAULT_DECK, ...deck } })
    mixer.command(fx({ type: 'delay', on: true, depth: 1, value: 1, ...patch }))
    const out = render(mixer, 4)
    const start = out.findIndex(v => Math.abs(v) > 0.1)
    const next = out.subarray(start + 0.02 * SR).findIndex(v => Math.abs(v) > 0.1)
    return next < 0 ? null : next / SR + 0.02
  }
  const near = (seen, expected) => assert.ok(Math.abs(seen - expected) < 0.001, `${seen} instead of ${expected}`)
  near(echoAt({}), 0.5)
  near(echoAt({ type: 'echo', value: 3 / 4 }), 0.375)
  near(echoAt({ value: 1 / 4 }), 0.125)
  near(echoAt({}, { tempo: 1.25 }), 0.4)
  near(echoAt({ bpm: 100 }), 0.6)
  assert.equal(echoAt({ mid: false, hi: false }), null)
  assert.equal(echoAt({ target: 1 }), null)
})

test('Roll repeats the sound from the beat, Trans cuts it in time', () => {
  const wave = noise(6).map(v => v * 0.1)
  wave.set(sine(3000, 0.004, 0.8), SR) // a click on the beat, at 1 s
  const roll = playing(wave)
  roll.command(fx({ type: 'roll', value: 1 / 2, depth: 1 }))
  const direct = render(roll, 1.02).findIndex(v => Math.abs(v) > 0.15) // ON comes 20 ms after the beat
  const at = Math.ceil((1.02 * SR) / 128) * 128
  roll.command(fx({ type: 'roll', value: 1 / 2, depth: 1, on: true }))
  const out = render(roll, 2)
  const clicks = []
  out.forEach((v, i) => { if (Math.abs(v) > 0.15 && !(at + i - clicks.at(-1) < 2000)) clicks.push(at + i) })
  assert.equal(clicks.length, 8)
  clicks.forEach((click, k) => assert.ok(Math.abs(click - direct - (k + 1) * SR / 4) < 24, `click ${k + 1} at ${click / SR} s`))
  assert.ok(difference(out.slice(12000, 24000), out.subarray(24000, 36000)) < 1e-6, 'every turn is the same')

  const trans = playing(sine(1000, 6))
  trans.command(fx({ type: 'trans', value: 1, depth: 1, on: true }))
  render(trans, 1)
  const cut = render(trans, 2)
  const from = Math.ceil(SR / 128) * 128 - SR
  const slice = (beat, part) => level(cut.subarray((beat + part) * SR / 2 - from, (beat + part + 0.1) * SR / 2 - from))
  const parts = [0.1, 0.3, 0.6, 0.8].map(part => [1, 2, 3].map(beat => slice(beat, part)))
  parts.forEach(beats => beats.forEach(v => assert.ok(Math.abs(v - beats[0]) < 1 || (v < -50 && beats[0] < -50), 'every beat is cut the same way')))
  assert.ok(parts.some(([v]) => v < -40) && parts.some(([v]) => v > -20), JSON.stringify(parts))
})

test('BEAT FX moved to another channel fades out first', () => {
  const mixer = playing(sine(200, 8))
  mixer.command(fx({ type: 'echo', on: true, depth: 0.8, target: 0 }))
  render(mixer, 2)
  mixer.command(fx({ type: 'echo', on: true, depth: 0.8, target: 1 }))
  const out = render(mixer, 1)
  let step = 0
  for (let i = 1; i < out.length; i++) step = Math.max(step, Math.abs(out[i] - out[i - 1]))
  assert.ok(step < 0.03, `click: ${step}`)
  assert.equal(mixer.fxTarget, 1)
})

test('REC keeps exactly what goes to the speakers, in a valid WAV file', () => {
  const mixer = playing(sine(440, 4))
  render(mixer, 0.5)
  mixer.command({ type: 'record', value: true })
  const heard = render(mixer, 2.3)
  const { recorded, done } = mixer.command({ type: 'record', value: false })
  assert.equal(done, true)
  assert.equal(recorded.length, 3)
  const samples = recorded.flatMap(buffer => [...new Int16Array(buffer)])
  assert.equal(samples.length, 2 * heard.length)
  assert.ok(heard.every((v, i) => Math.abs(samples[2 * i] / 32767 - v) < 2e-5))
  assert.equal(mixer.command({ type: 'record', value: false }), undefined)

  const header = new DataView(wavHeader(400, SR))
  assert.equal(String.fromCharCode(...new Uint8Array(header.buffer, 0, 4)), 'RIFF')
  assert.deepEqual([header.getUint32(4, true), header.getUint32(24, true), header.getUint32(40, true)], [436, 48000, 400])
})

test('MATCH keys and names of the beat values', () => {
  assert.deepEqual(keysGoingWith('8A').sort(), ['Am', 'C', 'Dm', 'Em'])
  assert.deepEqual(keysGoingWith('8B').sort(), ['Am', 'C', 'F', 'G'])
  assert.deepEqual([1 / 16, 3 / 4, 1, 16, 1 / 12, 2 / 3, 8 / 3, -4].map(beatsText), ['1/16', '3/4', '1', '16', '1/12', '2/3', '8/3', '−4'])
})

test('AUTO MIX stays in the mood and near the tempo of what was played before', () => {
  const track = (id, bpm, styles, key = 'A') => ({ audio_source_id: id, bpm, styles, key, mode: 'minor', duration_ms: 200000 })
  const techno = [['Techno', 'Dub Techno'], ['Techno', '']]
  const library = [
    track(null, 130, techno), track(1, 130, techno), track(2, 130, [['Reggae', 'Dub']]), track(3, 131, techno),
    track(4, 131, techno, 'D#'), track(5, 150, techno), { ...track(6, 130, techno), duration_ms: 3600000 },
  ]
  const order = []
  for (let i = 0; i < 5; i++) {
    const loaded = [order.at(-1) ?? 1]
    order.push(pickNext(library, { mood: [library[1]], target: 130, code: '8A', used: [1, ...order], loaded, longest: 1200 }, () => 0).audio_source_id)
  }
  // Right key, wrong key, wrong tempo: the mood always comes first, even to play a track again later on. Never the hour-long file.
  assert.deepEqual(order.slice(0, 3), [3, 4, 5])
  assert.ok(!order.includes(6))
  assert.equal(pickNext(library.slice(0, 2), { mood: [library[1]], used: [], loaded: [1], longest: 1200 }), null)
})

test('AUTO MIX moves the tempo by 3 % at most around the starting one, for ever', () => {
  const tempos = Array.from({ length: 80 }, (_, i) => waveTempo(100, i + 1))
  assert.ok(Math.max(...tempos) <= 103.001 && Math.min(...tempos) >= 96.999)
  assert.ok(tempos[0] > 101 && tempos[4] < 99) // rises first, then comes down
  assert.ok(tempoGap(87, 174) < 1e-9 && tempoGap(90, 100) > 0.09) // half time counts as the same tempo
})

test('lastSound skips the silence and the noise at the end of a file', () => {
  const band = new Uint8Array(3000).fill(200, 0, 2400).fill(20, 2400) // 8 s of music, 2 s of faint noise
  assert.equal(lastSound([band, new Uint8Array(3000), new Uint8Array(3000)]), 8)
})
