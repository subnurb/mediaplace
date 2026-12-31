// What a deck needs to know about a decoded track: its waveform, first sound, loudness and beat grid.
import { findGrid, ONSETS_PER_SECOND } from './beats.js'

export const COLUMNS_PER_SECOND = 300
const SILENCE = 10 ** (-60 / 20)
const TARGET_LUFS = -14 // two tracks at this level add up without pushing the limiter
const MAX_AUTO_GAIN = 12

/** Second-order filter as a closure; coefficients are already divided by a0. */
function filter(b0, b1, b2, a1, a2) {
  let z1 = 0
  let z2 = 0
  return x => {
    const y = b0 * x + z1
    z1 = b1 * x - a1 * y + z2
    z2 = b2 * x - a2 * y
    return y
  }
}

function pass(high, frequency, q, sampleRate) {
  const k = Math.tan((Math.PI * frequency) / sampleRate)
  const a0 = 1 + k / q + k * k
  const b = high ? 1 : k * k
  return filter(b / a0, ((high ? -2 : 2) * b) / a0, b / a0, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0)
}

/** The two filters of ITU-R BS.1770, which weigh sound the way we hear it. */
function kWeighting(sampleRate) {
  const k = Math.tan((Math.PI * 1681.974450955533) / sampleRate)
  const q = 0.7071752369554196
  const vh = 10 ** (3.999843853973347 / 20)
  const vb = vh ** 0.4996667741545416
  const a0 = 1 + k / q + k * k
  const shelf = filter(
    (vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0,
    (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0,
  )
  // This high-pass keeps a gain of 1 in its numerator, as in the standard
  const k2 = Math.tan((Math.PI * 38.13547087602444) / sampleRate)
  const q2 = 0.5003270373238773
  const c0 = 1 + k2 / q2 + k2 * k2
  const cut = filter(1, -2, 1, (2 * (k2 * k2 - 1)) / c0, (1 - k2 / q2 + k2 * k2) / c0)
  return x => cut(shelf(x))
}

/** Integrated loudness from the energy of each 100 ms step: 400 ms blocks, silent and quiet ones left out. */
function integratedLoudness(steps) {
  const lufs = energy => -0.691 + 10 * Math.log10(energy)
  const mean = list => list.reduce((a, b) => a + b, 0) / list.length
  const blocks = []
  for (let i = 3; i < steps.length; i++) blocks.push((steps[i] + steps[i - 1] + steps[i - 2] + steps[i - 3]) / 4)
  const audible = blocks.filter(e => lufs(e) > -70)
  if (!audible.length) return -Infinity
  const gate = lufs(mean(audible)) - 10
  return lufs(mean(audible.filter(e => lufs(e) > gate)))
}

/** `bpm`: what the library knows, rounded to 0.1, if anything. */
export function analyse(left, right, sampleRate, bpm) {
  const length = left.length
  const perColumn = sampleRate / COLUMNS_PER_SECOND
  const columns = Math.ceil(length / perColumn)
  const peaks = [0, 1, 2].map(() => new Float32Array(columns))
  const lowPass = pass(false, 250, Math.SQRT1_2, sampleRate)
  const highPass = pass(true, 2500, Math.SQRT1_2, sampleRate)

  const weighL = kWeighting(sampleRate)
  const weighR = kWeighting(sampleRate)
  const stepLength = Math.round(sampleRate / 10)
  const steps = []
  let energy = 0

  const perOnset = sampleRate / ONSETS_PER_SECOND
  const energies = [0, 1, 2].map(() => new Float32Array(Math.ceil(length / perOnset)))

  let firstSound = -1
  let peak = 0
  for (let c = 0, i = 0; c < columns; c++) {
    const end = Math.min(length, Math.round((c + 1) * perColumn))
    let low = 0
    let mid = 0
    let high = 0
    for (; i < end; i++) {
      const l = left[i]
      const r = right[i]
      const level = Math.max(Math.abs(l), Math.abs(r))
      if (level > peak) peak = level
      if (firstSound < 0 && level > SILENCE) firstSound = i

      const x = (l + r) / 2
      const lo = lowPass(x)
      const hi = highPass(x)
      low = Math.max(low, Math.abs(lo))
      high = Math.max(high, Math.abs(hi))
      const rest = x - lo - hi
      mid = Math.max(mid, Math.abs(rest))
      const o = Math.floor(i / perOnset)
      energies[0][o] += lo * lo
      energies[1][o] += rest * rest
      energies[2][o] += hi * hi

      const wl = weighL(l)
      const wr = weighR(r)
      energy += wl * wl + wr * wr
      if ((i + 1) % stepLength === 0) {
        steps.push(energy / stepLength)
        energy = 0
      }
    }
    peaks[0][c] = low
    peaks[1][c] = mid
    peaks[2][c] = high
  }

  // Each band is drawn on its own scale: highs carry far less energy and would not show.
  // Full height is what 1 column in 100 reaches, so that one loud crash does not flatten the rest.
  const bands = peaks.map(band => {
    const top = band.slice().sort()[Math.floor(columns * 0.99)] || 1
    return Uint8Array.from(band, v => Math.round(Math.min(1, v / top) * 255))
  })

  const loudness = integratedLoudness(steps)
  const room = peak ? -20 * Math.log10(peak) : 0 // never pushes a single track above full scale
  const gainDb = loudness === -Infinity ? 0 : Math.min(TARGET_LUFS - loudness, room, MAX_AUTO_GAIN)
  return {
    bands,
    loudness,
    autoGain: 10 ** (gainDb / 20),
    grid: findGrid(left, right, sampleRate, energies, bpm),
    cue: Math.max(0, firstSound - Math.round(0.002 * sampleRate)), // just before the first sound
  }
}
