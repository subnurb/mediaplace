const PITCHES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** Camelot code of a key ("A", "minor" → "8A"), or '' when the key or the mode is unknown. */
export function camelot(key, mode) {
  const pitch = PITCHES.indexOf(key)
  if (pitch < 0 || !mode) return ''
  const relativeMajor = mode === 'minor' ? pitch + 3 : pitch
  return `${((relativeMajor * 7 + 7) % 12) + 1}${mode === 'minor' ? 'A' : 'B'}`
}

/** Key once shifted by some semitones: ("A", 2) → "B". */
export const shiftedKey = (key, semitones) => {
  const pitch = PITCHES.indexOf(key)
  return pitch < 0 ? '' : PITCHES[(((pitch + semitones) % 12) + 12) % 12]
}

/** Keys that mix well: the same one, its neighbours on the Camelot wheel (dominant, subdominant) and its relative. */
export function compatible(a, b) {
  if (!a || !b) return false
  const apart = Math.abs(parseInt(a, 10) - parseInt(b, 10))
  return a.at(-1) === b.at(-1) ? [0, 1, 11].includes(apart) : apart === 0
}

/** Names of the keys that go with a Camelot code, as the library writes them: "Am", "C"… */
export const keysGoingWith = code => PITCHES.flatMap(key => ['major', 'minor']
  .filter(mode => compatible(camelot(key, mode), code))
  .map(mode => key + (mode === 'minor' ? 'm' : '')))

/** "3/4", "16": a number of beats as written on the mixer. */
export function beatsText(beats) {
  const size = Math.abs(beats)
  const bottom = [1, 2, 3, 4, 8, 12, 16].find(b => Math.abs(size * b - Math.round(size * b)) < 1e-6)
  return (beats < 0 ? '−' : '') + (bottom === 1 ? Math.round(size) : `${Math.round(size * bottom)}/${bottom}`)
}

/** Camelot code of a deck as it sounds, KEY SHIFT included. */
export const camelotOf = ({ track, keyShift }) => (track ? camelot(shiftedKey(track.key, keyShift), track.mode) : '')

/** Smallest shift, in semitones, that makes the key of `deck` go with the one of `other`; null when a key is unknown. */
export function keySyncShift(deck, other) {
  const target = camelotOf(other)
  if (!target || !camelotOf(deck)) return null
  const shifts = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]
  return shifts.find(keyShift => compatible(camelotOf({ track: deck.track, keyShift }), target))
}

/** Tempo slider ranges in %, each with its step, as printed in the CDJ-3000X manual. */
export const TEMPO_RANGES = [[6, 0.02], [10, 0.05], [16, 0.05], [100, 0.5]]

export const rangeLabel = range => (range === 100 ? 'WIDE' : `±${range}`)

/** Next range of the TEMPO button. Ranges too small for the current tempo are skipped: the speed never jumps. */
export function nextRange(range, tempo) {
  const usable = TEMPO_RANGES.map(([r]) => r).filter(r => r >= Math.abs(tempo))
  return usable[(usable.indexOf(range) + 1) % usable.length]
}

/** Tempo in % that turns `bpm` into `target`, with the smallest range that allows it. */
export function tempoFor(bpm, target, range) {
  const tempo = Math.min(100, Math.max(-100, (target / bpm - 1) * 100))
  return { tempo, range: rangeFor(tempo, range) }
}

/** The current range, or the next one that reaches `tempo`. */
export const rangeFor = (tempo, range) => TEMPO_RANGES.map(([r]) => r).find(r => r >= Math.max(Math.min(100, Math.abs(tempo)), range))

/** 83.42 → "1:23.4" */
export function formatTime(seconds) {
  const tenths = Math.floor(Math.max(0, seconds) * 10 + 1e-6)
  const s = Math.floor(tenths / 10)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`
}
