// What is kept with a track: 8 hot cues, memory cues, the last loop, the corrected grid, the gain. Times are in seconds.
// A point is { at } or, for a loop, { at, out }. Hot cues may also have a name and a color.
import { clamp } from './laws.js'

export const HOT_LETTERS = 'ABCDEFGH'
export const COLORS = ['#35d07f', '#36b3ff', '#ff5c6c', '#ffe14d', '#c58bff', '#4de0e0', '#ff8ad1', '#ff9d2e']
const LOOP_COLOR = '#ff9d2e'
export const colorOf = (letter, cue) => cue?.color || (cue?.out ? LOOP_COLOR : COLORS[HOT_LETTERS.indexOf(letter)])

const NAME_LENGTH = 24
const SAME = 0.002 // seconds

function cleanPoint(point, duration) {
  if (!Number.isFinite(point?.at) || point.at < 0 || point.at >= duration) return null
  const { at, out, name, color } = point
  return {
    at,
    ...(Number.isFinite(out) && out > at && out <= duration && { out }),
    ...(name && { name: String(name).slice(0, NAME_LENGTH) }),
    ...(COLORS.includes(color) && { color }),
  }
}

/** Saved data as the decks expect it, whatever comes back from the server. */
export function cleanSaved(data, duration) {
  const { hotCues, memory, loop, grid, trim } = data || {}
  const hot = [...HOT_LETTERS].map(letter => [letter, cleanPoint(hotCues?.[letter], duration)]).filter(([, cue]) => cue)
  return {
    hotCues: Object.fromEntries(hot),
    memory: (Array.isArray(memory) ? memory : []).map(p => cleanPoint(p, duration)).filter(Boolean).sort((a, b) => a.at - b.at),
    loop: cleanPoint(loop, duration)?.out ? { at: loop.at, out: loop.out } : null,
    grid: grid?.bpm >= 20 && grid.bpm <= 400 && Number.isFinite(grid.first) ? { bpm: grid.bpm, first: grid.first, steadiness: 1 } : null,
    trim: Number.isFinite(trim) ? clamp(trim, -1, 1) : 0,
  }
}

const isSame = (a, b) => Math.abs(a.at - b.at) < SAME && Math.abs((a.out ?? 0) - (b.out ?? 0)) < SAME

/** MEMORY: the points stay in the order of the track, each one once. */
export function withMemory(memory, point) {
  return memory.some(p => isSame(p, point)) ? memory : [...memory, point].sort((a, b) => a.at - b.at)
}
export const withoutMemory = (memory, point) => memory.filter(p => !isSame(p, point))

/** CUE/LOOP CALL: the closest point before (-1) or after (1) a time, or undefined. */
export function nextMemory(memory, time, direction) {
  return direction > 0 ? memory.find(p => p.at > time + SAME) : memory.findLast(p => p.at < time - SAME)
}
