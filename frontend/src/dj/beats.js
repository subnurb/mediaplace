// Finds the beat grid of a track: its exact BPM, where the beats fall, and a guess of the first beat of the bar.
// Works on the onsets (sudden rises) of the three bands of the analysis, one value per 2.5 ms.

export const ONSETS_PER_SECOND = 400
const MIN_BPM = 70
const MAX_BPM = 180

/** Rises of energy, in proportion to the local level: a hi-hat in a quiet break counts as much as a kick in the drop. */
export function onsets(energies) {
  const n = energies[0].length
  const total = new Float32Array(n)
  const weights = [1, 0.5, 0.5] // the kick rules, but tracks without drums still have highs and mids
  energies.forEach((energy, b) => {
    const level = energy.map(e => Math.log10(1e-7 + e))
    const rise = new Float32Array(n)
    let mean = 0
    for (let i = 4; i < n; i++) rise[i] = Math.max(0, (level[i] + level[i - 1] - level[i - 2] - level[i - 3]) / 2)
    for (let i = 0; i < n; i++) mean += rise[i] / n
    for (let i = 0; i < n; i++) total[i] += (weights[b] * Math.min(rise[i], 12 * mean)) / (mean || 1)
  })
  return total
}

/**
 * How well the onsets between two positions fit a pulse at `bpm`: on the beats, half beats, quarters and eighths.
 * Thirds are left out on purpose: they would let a tempo wrong by 3/2 pass for the right one.
 */
function fitOf(signal, bpm, from, to) {
  let total = 0
  for (const h of [1, 2, 4, 8]) {
    const step = (2 * Math.PI * h * bpm) / (60 * ONSETS_PER_SECOND)
    const cosStep = Math.cos(step)
    const sinStep = Math.sin(step)
    let c = Math.cos(step * from)
    let s = Math.sin(step * from)
    let re = 0
    let im = 0
    for (let i = from; i < to; i++) {
      re += signal[i] * c
      im += signal[i] * s
      const next = c * cosStep - s * sinStep
      s = s * cosStep + c * sinStep
      c = next
    }
    total += Math.hypot(re, im)
  }
  return total
}

/**
 * Tempo to start from. The library is trusted unless another tempo, which is not its half or its double, fits much
 * better: its analysis sometimes hears 2 beats for 3.
 */
export function roughBpm(signal, hint) {
  const size = Math.min(signal.length, 90 * ONSETS_PER_SECOND)
  const from = Math.floor((signal.length - size) / 2)
  const fit = bpm => fitOf(signal, bpm, from, from + size)
  let best = 0
  let found = hint || 120
  for (let bpm = MIN_BPM; bpm < MAX_BPM; bpm += 0.25) {
    const taste = Math.exp(-0.5 * (Math.log2(bpm / 128) / 0.7) ** 2) // half and double fit as well: prefer common tempos
    const score = fit(bpm) * taste
    if (score > best) [best, found] = [score, bpm]
  }
  if (!hint) return found
  const octaves = Math.log2(found / hint)
  if (Math.abs(octaves - Math.round(octaves)) < 0.01) return hint
  const known = Math.max(...[-0.5, -0.25, 0, 0.25, 0.5].map(d => fit(hint + d)))
  return fit(found) > 2 * known ? found : hint
}

const median = list => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)]

/** Offset, in seconds, that best aligns the onsets with beats at `bpm` between two positions; null when nothing stands out. */
function phaseOf(signal, bpm, from, to) {
  const beat = (60 * ONSETS_PER_SECOND) / bpm
  const bins = 96
  const folded = new Float32Array(bins)
  for (let i = from; i < to; i++) folded[Math.floor(((i / beat) % 1) * bins)] += signal[i]
  const smooth = folded.map((_, k) => folded[(k + bins - 1) % bins] + 2 * folded[k] + folded[(k + 1) % bins])
  const mean = smooth.reduce((a, b) => a + b, 0) / bins
  let top = 0
  for (let k = 1; k < bins; k++) if (smooth[k] > smooth[top]) top = k
  if (!mean || smooth[top] < 1.6 * mean) return null
  const [before, after] = [smooth[(top + bins - 1) % bins], smooth[(top + 1) % bins]]
  const curve = before - 2 * smooth[top] + after
  const fine = curve ? (0.5 * (before - after)) / curve : 0
  return (((top + 0.5 + fine) / bins) * beat) / ONSETS_PER_SECOND
}

/** Moves the beats from the steepest rise to the very start of the attacks, where a DJ would put them. */
function attackDelay(left, right, sampleRate, { bpm, first }) {
  const span = Math.round(0.04 * sampleRate)
  const step = Math.round(sampleRate / 2000)
  const curve = new Float64Array(Math.floor((2 * span) / step))
  const beats = Math.floor(((left.length / sampleRate - first) * bpm) / 60)
  for (let b = 1; b < beats - 1; b++) {
    const start = Math.round((first + (b * 60) / bpm) * sampleRate) - span
    const energy = new Float64Array(curve.length)
    let total = 0
    for (let k = 0; k < curve.length; k++) {
      for (let i = start + k * step; i < start + (k + 1) * step; i++) energy[k] += ((left[i] ?? 0) + (right[i] ?? 0)) ** 2
      total += energy[k]
    }
    if (total > 1e-3) for (let k = 0; k < curve.length; k++) curve[k] += energy[k] / total
  }
  // Average level around a beat: quiet, then the attack. Its start is where a tenth of the rise is done
  const smooth = curve.map((_, k) => (curve[Math.max(0, k - 1)] + curve[k] + curve[Math.min(curve.length - 1, k + 1)]) / 3)
  const middle = Math.floor(curve.length / 2)
  const near = Math.round(curve.length * 0.2)
  let top = middle
  for (let k = middle - near; k < middle + near; k++) if (smooth[k] > smooth[top]) top = k
  const floor = Math.min(...smooth.slice(Math.max(0, top - 2 * near), top + 1))
  const threshold = floor + 0.1 * (smooth[top] - floor)
  let k = top
  while (k > 0 && smooth[k - 1] > threshold) k--
  return ((k - middle) * step) / sampleRate
}

/** What the lows do on beats starting at `first`: how sudden they are, how much they grow and how loud they stay. */
function lowsAt(low, bpm, first) {
  const beat = (60 * ONSETS_PER_SECOND) / bpm
  const mean = (from, to) => {
    let sum = 0
    for (let i = from; i < to; i++) sum += low[i]
    return sum / (to - from)
  }
  const totals = [0, 0, 0]
  for (let at = Math.round(first * ONSETS_PER_SECOND + beat), b = 2; at + 40 < low.length; at = Math.round(first * ONSETS_PER_SECOND + b++ * beat)) {
    let sudden = 0
    let growth = -Infinity
    for (let i = at - 4; i <= at + 6; i++) {
      const after = mean(i, i + 6)
      sudden = Math.max(sudden, Math.log10((after + 1e-7) / (mean(i - 6, i) + 1e-7)) * Math.sqrt(after))
      growth = Math.max(growth, Math.sqrt(mean(i, i + 8)) - Math.sqrt(mean(i - 8, i)))
    }
    totals[0] += sudden
    totals[1] += growth
    totals[2] += Math.sqrt(mean(at, at + 32))
  }
  return totals
}

/** True when the bass drum falls between the beats rather than on them: hi-hats are often sharper than the kick. */
function isOffBeat(low, bpm, first) {
  const on = lowsAt(low, bpm, first)
  const off = lowsAt(low, bpm, first + 30 / bpm)
  return on.reduce((sum, v, i) => sum + (off[i] - v) / (Math.abs(off[i]) + Math.abs(v) || 1), 0) > 0
}

/** Which beat out of four starts the bars: arrangements change on a first beat, so that is where the sound differs most. */
function barStart(energies, { bpm, first }) {
  const beat = (60 * ONSETS_PER_SECOND) / bpm
  const beats = Math.floor((energies[0].length - first * ONSETS_PER_SECOND) / beat)
  const levels = Array.from({ length: beats }, (_, b) => {
    const from = Math.max(0, Math.round(first * ONSETS_PER_SECOND + b * beat))
    const to = Math.round(from + beat)
    return energies.map(energy => {
      let sum = 1e-7
      for (let i = from; i < to; i++) sum += energy[i] / beat
      return Math.log10(sum)
    })
  })
  const score = [0, 0, 0, 0]
  for (let b = 4; b < beats - 4; b++) {
    levels[b].forEach((_, band) => {
      const mean = from => (levels[from][band] + levels[from + 1][band] + levels[from + 2][band] + levels[from + 3][band]) / 4
      score[b % 4] += Math.abs(mean(b) - mean(b - 4)) ** 2
    })
  }
  return score.indexOf(Math.max(...score))
}

/**
 * Beat grid of a track, or null when it has no clear beat.
 * `hint`: the BPM of the library, if any. `steadiness`: share of the track, from 0 to 1, whose beats fall on the grid.
 */
export function findGrid(left, right, sampleRate, energies, hint) {
  const signal = onsets(energies)
  const seconds = signal.length / ONSETS_PER_SECOND
  if (seconds < 8) return null
  let bpm = roughBpm(signal, hint)

  // Longer and longer stretches of the track give a sharper and sharper BPM
  const centre = Math.floor(signal.length / 2)
  for (const [share, range] of [[30 / seconds, 0.6], [0.35, 0.25], [1, 0.12]]) {
    const half = Math.floor(Math.min(1, share) * centre)
    const step = 6 / Math.max(10, Math.min(seconds, seconds * share))
    const around = Math.max(range, 2 * step)
    let best = -1
    let found = bpm
    for (let b = bpm - around; b <= bpm + around; b += step) {
      const fit = fitOf(signal, b, centre - half, centre + half)
      if (fit > best) [best, found] = [fit, b]
    }
    bpm = found
  }

  // The phase of each 8-second stretch: a line through them corrects the last hundredths of BPM
  let first = 0
  let steadiness = 0
  const size = 8 * ONSETS_PER_SECOND
  for (let round = 0; round < 3; round++) {
    const beat = 60 / bpm
    const points = []
    for (let from = 0; from + size <= signal.length; from += size) {
      const phase = phaseOf(signal, bpm, from, from + size)
      if (phase !== null) points.push([(from + size / 2) / ONSETS_PER_SECOND, phase])
    }
    if (points.length < 2) return null
    // Phases go round: count them from the most common one
    const near = p => points.reduce((sum, [, q]) => { const d = (q - p) / beat; return sum + (Math.abs(d - Math.round(d)) < 0.06 ? 1 : 0) }, 0)
    const centreOf = points.reduce((best, [, p]) => (near(p) > near(best) ? p : best), points[0][1])
    const flat = points.map(([t, p]) => [t, p - Math.round((p - centreOf) / beat) * beat])
    const slopes = []
    for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) slopes.push((flat[j][1] - flat[i][1]) / (flat[j][0] - flat[i][0]))
    const slope = median(slopes)
    const offset = median(flat.map(([t, p]) => p - slope * t))
    steadiness = flat.filter(([t, p]) => Math.abs(p - slope * t - offset) < 0.012).length / Math.floor(signal.length / size)
    first = offset
    if (Math.abs(slope) > 0.004) break // not one steady tempo: keep the average
    bpm = 60 / (beat * (1 + slope))
  }

  // A tempo the library did not know is counted as DJs do: 178 rather than 89 for drum & bass
  if (bpm < 90 && !(Math.abs(bpm / hint - 1) < 0.02)) bpm *= 2

  // Produced music is almost always at a whole BPM: take it when the track agrees within 10 ms from end to end
  const whole = Math.round(bpm)
  if (Math.abs(whole / bpm - 1) * seconds < 0.02) {
    bpm = whole
    const phases = []
    for (let from = 0; from + size <= signal.length; from += size) {
      const phase = phaseOf(signal, bpm, from, from + size)
      if (phase !== null) phases.push(phase)
    }
    const beat = 60 / bpm
    const flat = phases.map(p => p - Math.round((p - first) / beat) * beat)
    if (flat.length) first = median(flat)
  }

  const beat = 60 / bpm
  if (isOffBeat(energies[0], bpm, first)) first += beat / 2
  first += attackDelay(left, right, sampleRate, { bpm, first })
  first = ((first % beat) + beat) % beat
  first += barStart(energies, { bpm, first }) * beat
  return { bpm, first, steadiness }
}
