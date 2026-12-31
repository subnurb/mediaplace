// How far each control goes: gains, curves and default positions, shared by the engine and the display.

export const dbToGain = db => 10 ** (db / 20)
export const gainToDb = gain => 20 * Math.log10(gain)
export const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

export const TRIM_BOOST = 9
export const EQ_BOOST = 6
export const EQ_CUT = -26

/** Gain of a knob turned from -1 to 1: 0 dB in the middle, `boost` dB on the right, `cut` dB (or silence) on the left. */
export function knobGain(v, boost, cut = -Infinity) {
  if (v >= 0) return dbToGain(v * boost)
  return cut === -Infinity ? (1 + v) ** 2 : dbToGain(-v * cut)
}

/** Channel fader curves: rises near the top, evenly, or right from the bottom. */
export const FADER_CURVES = { top: 4, even: 1, bottom: 0.4 }

/** Crossfader from -1 (A) to 1 (B). 'cut' opens at once, 'mid' keeps both sides full in the centre, 'smooth' blends all along. */
export function crossfaderGain(assign, position, curve) {
  if (assign === 'THRU') return 1
  const away = (assign === 'A' ? 1 + position : 1 - position) / 2
  const start = { cut: 0.95, mid: 0.5, smooth: 0 }[curve]
  return away <= start ? 1 : Math.cos(((away - start) / (1 - start)) * (Math.PI / 2))
}

// ── Effects ───────────────────────────────────────────────────────────────────

export const COLOR_FX = { space: 'Space', dubEcho: 'Dub Echo', sweep: 'Sweep', noise: 'Noise', crush: 'Crush', filter: 'Filter' }

const powers = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => 2 ** (from + i))
const REPEATS = [...powers(-4, -1), 3 / 4, ...powers(0, 4)] // 1/16 to 16 beats
const CYCLES = powers(-4, 6) // 1/16 to 64 beats
const TRIPLETS = [1 / 12, 1 / 6, 1 / 3, 2 / 3, 4 / 3, 8 / 3, 12 / 3]

/**
 * `values`: what the BEAT buttons go through, in beats (a size for the reverb, a falling sound below 0 for MOBIUS).
 * kind: 'echo' repeats the sound, 'add' plays on top of it, 'insert' and 'roll' replace it.
 */
export const BEAT_FX = {
  delay: { name: 'Delay', kind: 'echo', values: REPEATS, initial: 1 },
  echo: { name: 'Echo', kind: 'echo', values: REPEATS, initial: 3 / 4 },
  pingPong: { name: 'Ping Pong', kind: 'echo', values: REPEATS, initial: 1 / 2 },
  spiral: { name: 'Spiral', kind: 'echo', values: REPEATS, initial: 1 / 2 },
  helix: { name: 'Helix', kind: 'echo', values: REPEATS, initial: 1 },
  reverb: { name: 'Reverb', kind: 'add', values: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1], initial: 0.5 },
  flanger: { name: 'Flanger', kind: 'insert', values: CYCLES, initial: 16 },
  phaser: { name: 'Phaser', kind: 'insert', values: CYCLES, initial: 8 },
  filter: { name: 'Filter', kind: 'insert', values: CYCLES, initial: 4 },
  tripletFilter: { name: 'Triplet Filter', kind: 'insert', values: TRIPLETS, initial: 2 / 3 },
  trans: { name: 'Trans', kind: 'insert', values: REPEATS, initial: 1 / 2 },
  roll: { name: 'Roll', kind: 'roll', values: REPEATS, initial: 1 / 2 },
  tripletRoll: { name: 'Triplet Roll', kind: 'roll', values: TRIPLETS, initial: 1 / 3 },
  mobius: { name: 'Mobius', kind: 'add', values: [...CYCLES.map(v => -v).reverse(), ...CYCLES], initial: 8 },
}

const CHANNEL = {
  autoGain: 1, trim: 0, hi: 0, mid: 0, low: 0,
  killHi: false, killMid: false, killLow: false,
  fader: 1,
  color: 0, // SOUND COLOR FX knob, -1 to 1
  pfl: false, // CUE: heard in the headphones, before the fader
}

export const DEFAULT_MIXER = {
  channels: [{ ...CHANNEL, assign: 'A' }, { ...CHANNEL, assign: 'B' }],
  isolator: false,
  faderCurve: 'even',
  crossfaderCurve: 'mid',
  crossfader: 0,
  autofade: null, // { from, to, seconds }: the engine moves the crossfader itself
  master: 1,
  cueMix: 0, // headphones: 0 for the CUE channels only, 1 for the master only
  cueLevel: 0.7,
  colorFx: 'filter',
  fx: { // BEAT FX
    type: 'echo', on: false, target: 'master', depth: 0.5, low: true, mid: true, hi: true,
    value: BEAT_FX.echo.initial,
    bpm: null, // tapped by hand; null follows the decks
  },
  monoSplit: false, // headphones: CUE on the left, master on the right
}

/** What the engine needs to know about a deck, besides its track. */
export const DEFAULT_DECK = {
  tempo: 1, // playback speed asked by the TEMPO slider
  masterTempo: false,
  keyShift: 0, // semitones
  sync: false,
  vinyl: true, // jog mode: VINYL or CDJ
  stopTime: 0, // VINYL SPEED ADJUST, in seconds
  startTime: 0,
  quantum: 0, // QUANTIZE step in beats, 0 when off
  slip: false,
}
