// AUTO MIX: which track goes on when the DJ has stopped mixing. The sound itself is in engine.js.
import { COLUMNS_PER_SECOND } from './analysis.js'
import { beatRatio } from './grid.js'
import { camelot, compatible } from './music.js'

/** Furthest a track may be from the tempo it is mixed at. */
export const MIXABLE = 0.08

/** Where the music really ends, in seconds: many files go on with silence. Takes the three bands of a waveform. */
export function lastSound(bands) {
  let column = bands[0].length - 1
  while (column > 0 && bands.every(band => band[column] < 0.2 * 255)) column--
  return (column + 1) / COLUMNS_PER_SECOND
}

/** Small rises and falls of tempo: 3 % on each side of `bpm`, which stays the centre however long it lasts. */
export const waveTempo = (bpm, step) => bpm * (1 + 0.03 * Math.sin((2 * Math.PI * step) / 8))

/** How far `bpm` is from `target`, as a fraction, once counted at half or double time when that is closer. */
export const tempoGap = (bpm, target) => Math.abs(bpm / (target * beatRatio(target, bpm)) - 1)

/** Weight of each genre and sub-genre. The library gives up to 3 styles per track, the closest first. */
function styleWeights(tracks) {
  const weights = {}
  tracks.forEach(({ styles }, age) => styles?.forEach(([genre, sub], rank) => {
    const weight = 0.5 ** age / (rank + 1)
    for (const name of sub ? [genre, `${genre}/${sub}`] : [genre]) weights[name] = (weights[name] || 0) + weight
  }))
  return weights
}

/** 1 for the same mix of styles, 0 without any in common. */
function likeness(a, b) {
  const size = v => Math.sqrt(Object.values(v).reduce((sum, w) => sum + w * w, 0))
  return Object.entries(a).reduce((sum, [name, w]) => sum + w * (b[name] || 0), 0) / (size(a) * size(b) || 1)
}

/**
 * The library track that goes on best.
 * mood: the tracks played by hand before AUTO MIX, latest first. target: BPM wanted. code: Camelot key being heard.
 * used: audio_source_id already played, oldest first: one of them comes back rather than a track from another mood.
 */
export function pickNext(tracks, { mood, target, code, used, loaded, longest }, random = Math.random) {
  const wanted = styleWeights(mood)
  const cost = track => {
    const id = track.audio_source_id
    const gap = target && track.bpm ? tempoGap(track.bpm, target) * 100 : 0
    return 10 * (1 - likeness(wanted, styleWeights([track])))
      + 0.6 * Math.min(gap, 15)
      + (target && track.bpm && beatRatio(target, track.bpm) !== 1 ? 1 : 0)
      + (code && !compatible(camelot(track.key, track.mode), code) ? 1.5 : 0)
      + (used.includes(id) ? 4 + 60 / (used.length - used.lastIndexOf(id)) : 0)
      + random() * 0.5 // not the same mix every evening
  }
  let best = null
  for (const track of tracks) {
    if (!track.audio_source_id || track.duration_ms > longest * 1000 || loaded.includes(track.audio_source_id)) continue
    const c = cost(track)
    if (!best || c < best.cost) best = { track, cost: c }
  }
  return best?.track ?? null
}
