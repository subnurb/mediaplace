// Beat arithmetic. A grid is { bpm, first }: `first` is the position of a first beat of a bar, in the same unit as `rate`
// (samples per second for the engine, 1 for seconds).

export const beatLength = (grid, rate) => (60 * rate) / grid.bpm

/** Position counted in beats: 0 on `first`, 1 one beat later. */
export const beatAt = (grid, pos, rate) => (pos - grid.first) / beatLength(grid, rate)

/** Closest multiple of `step` beats. */
export function snap(grid, pos, step, rate) {
  const length = beatLength(grid, rate) * step
  return grid.first + Math.round((pos - grid.first) / length) * length
}

/** Brings a difference in beats back between -period/2 and period/2. */
export const wrapPhase = (beats, period = 1) => beats - Math.round(beats / period) * period

/** 0.5, 1 or 2: how to count the other track's beats so that 87 BPM follows 174 BPM without doubling its speed. */
export function beatRatio(masterBpm, bpm) {
  const far = ratio => Math.abs(Math.log2((masterBpm * ratio) / bpm))
  return [1, 0.5, 2].reduce((best, ratio) => (far(ratio) < far(best) - 1e-9 ? ratio : best))
}

/** Moves `first` by whole bars to its earliest place in the track, so that equal grids are written the same way. */
export function normalized({ bpm, first }) {
  const bar = 240 / bpm
  return { bpm, first: ((first % bar) + bar) % bar }
}

/** BPM from tap times in milliseconds, or null while there are too few. */
export function tappedBpm(taps) {
  return taps.length < 3 ? null : (60000 * (taps.length - 1)) / (taps.at(-1) - taps[0])
}
