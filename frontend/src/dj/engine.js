// The one audio engine of the app. It lives outside React: pages come and go, the sound goes on.
// Every command reaches the audio thread first; the store then follows, for the display.
import api from '../api/client'
import store from '../store'
import { setChannel, setDeck, setDj, setMixer, startLoading } from '../store/djSlice'
import AnalysisWorker from './analysis.worker.js?worker'
import { lastSound, MIXABLE, pickNext, tempoGap, waveTempo } from './automix'
import { beatAt, beatLength, beatRatio, normalized, snap, tappedBpm, wrapPhase } from './grid'
import { cleanSaved, nextMemory, withMemory, withoutMemory } from './cues'
import { BEAT_FX, clamp, crossfaderGain } from './laws'
import { connectOutputs, hasHeadphones, needHeadphones, speakerDelay } from './outputs'
import { camelotOf, keysGoingWith, keySyncShift, nextRange, rangeFor, tempoFor } from './music'
import processorUrl from './processor.js?worker&url'
import { loadSaved, saveSoon } from './saved'
import { wavHeader } from './wav'

const SAMPLE_RATE = 48000 // most of the library, which then plays untouched
const MAX_MINUTES = 20 // decoded audio takes 23 MB per minute

/** Latest snapshot of the audio thread. Canvases read it at every frame; it never goes through React. */
export const live = { time: 0, decks: [null, null], channelPeaks: [0, 0], masterPeaks: [0, 0], reduction: 1, clip: false }
/** Waveform of each loaded track: three bands of peaks. */
export const waveforms = [null, null]

const dj = () => store.getState().dj
let context = null
let node = null
let starting = null

// ── Audio thread ──────────────────────────────────────────────────────────────

function send(command, transfer) {
  node?.port.postMessage(command, transfer)
}

/** The browser only allows sound after a click or a key press, so the engine starts with the first track. */
function start() {
  starting ??= (async () => {
    context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' })
    await context.audioWorklet.addModule(processorUrl)
    node = new AudioWorkletNode(context, 'dj-mixer', {
      numberOfInputs: 1, channelCount: 2, channelCountMode: 'explicit', // the preview
      numberOfOutputs: 2, outputChannelCount: [2, 2], // speakers and headphones
    })
    node.port.onmessage = ({ data }) => {
      if (data.freed) free(data.freed)
      else if (data.recorded) keepRecorded(data)
      else if (data.decks) onSnapshot(data)
    }
    connectOutputs(context, node, send)
    send({ type: 'mixer', mixer: dj().mixer })
    dj().decks.forEach((_, deck) => sendDeck(deck))
    send({ type: 'leader', leader: dj().master })
  })()
  starting.catch(() => { starting = null })
  return starting
}

/** Releases the memory at once instead of waiting for the garbage collector. */
function free(buffers) {
  buffers.forEach(buffer => buffer.transfer?.(0))
}

const DISPLAYED = ['playing', 'sampling', 'cue', 'locked', 'reverse']
const sameLoop = (a, b) => a?.in === b?.in && a?.out === b?.out && a?.active === b?.active

const PLAYED_AFTER = 60 // seconds
const PLAYED = 'dj-played'
const playedFor = [0, 0]
try {
  store.dispatch(setDj({ played: JSON.parse(sessionStorage.getItem(PLAYED)) || [] }))
} catch { /* a mark in the list is not worth an error */ }

/** Remembers the tracks played for more than a minute, to mark them in the library. */
function countPlayed(deck, playing, seconds) {
  if (!playing || playedFor[deck] > PLAYED_AFTER) return
  playedFor[deck] += seconds
  if (playedFor[deck] <= PLAYED_AFTER) return
  const id = dj().decks[deck].track.audio_source_id
  if (dj().played.includes(id)) return
  store.dispatch(setDj({ played: [...dj().played, id] }))
  sessionStorage.setItem(PLAYED, JSON.stringify(dj().played))
}

function onSnapshot(snapshot) {
  const elapsed = snapshot.time - live.time
  Object.assign(live, snapshot, { clip: snapshot.clip || (live.clip && performance.now() < live.clipUntil) })
  if (snapshot.clip) live.clipUntil = performance.now() + 1000
  snapshot.decks.forEach(({ playing, sampling, cue, locked, reverse, loop, base }, deck) => {
    const shown = dj().decks[deck]
    if (shown.status !== 'ready') return
    countPlayed(deck, playing, elapsed)
    if (DISPLAYED.some(name => shown[name] !== snapshot.decks[deck][name])) store.dispatch(setDeck({ deck, playing, sampling, cue, locked, reverse }))
    if (!sameLoop(shown.loop, loop)) {
      store.dispatch(setDeck({ deck, loop, ...(!loop?.active && { adjusting: null }) }))
      if (loop?.out && (loop.in !== shown.loop?.in || loop.out !== shown.loop?.out)) save(deck)
    }
    if (follows(deck) && Math.abs(speedOf(shown) - base) > 1e-7) {
      const tempo = (base - 1) * 100 // the slider moves by itself, and stays there when SYNC goes off
      store.dispatch(setDeck({ deck, tempo, tempoReset: false, range: rangeFor(tempo, shown.range) }))
    }
  })
  // The MASTER is the deck that plays: when it stops, the other one takes over
  const { decks, master } = dj()
  if (!decks[master]?.playing) {
    const next = decks.findIndex(d => d.playing)
    if (next >= 0 && next !== master) setMaster(next)
  }
  const { autofade, crossfader } = dj().mixer
  if (autofade && snapshot.crossfader === autofade.to) changeMixer({ crossfader: autofade.to, autofade: null })
  else if (autofade && snapshot.crossfader !== crossfader) store.dispatch(setMixer({ crossfader: snapshot.crossfader }))
  autoMix(elapsed)
}

/** Position being heard right now, in samples. The audio thread is ahead of the speakers by the output latency. */
export function heardPosition(deck) {
  const state = live.decks[deck]
  if (!state) return 0
  if (!state.playing || !state.started) return state.pos
  const output = context.getOutputTimestamp()
  const heard = (output.contextTime
    ? output.contextTime + (performance.now() - output.performanceTime) / 1000
    : context.currentTime) - speakerDelay()
  if (heard <= state.started.time) return state.started.pos
  const at = state.pos + (heard - live.time) * state.speed * SAMPLE_RATE
  if (!state.loop?.active || !state.wrapped) return at
  const { in: start, out } = state.loop // the engine has gone round before the speakers
  return state.speed > 0 && at < start ? at + out - start : state.speed < 0 && at >= out ? at - out + start : at
}

export const toSeconds = samples => samples / SAMPLE_RATE

// ── Loading ───────────────────────────────────────────────────────────────────

const LOAD_LOCK = 'LOAD LOCK: pause first'
const inSamples = ({ at, out }) => ({ in: at * SAMPLE_RATE, out: out * SAMPLE_RATE })
/** Saved data ready for a deck. No corrected grid: `undefined`, to fall back on the detected one. */
function usable(saved, duration) {
  const clean = cleanSaved(saved, duration)
  return { ...clean, grid: clean.grid ?? undefined }
}
const loading = [null, null]

function tooLong(seconds) {
  if (seconds <= MAX_MINUTES * 60) return
  throw new Error(`This file lasts ${Math.round(seconds / 60)} min. A deck takes tracks up to ${MAX_MINUTES} min.`)
}

/** Duration read from the file header, before decoding anything. */
function durationOf(blob) {
  const url = URL.createObjectURL(blob)
  const audio = new Audio()
  return new Promise((resolve, reject) => {
    audio.onloadedmetadata = () => resolve(audio.duration)
    audio.onerror = () => reject(new Error('This audio file cannot be read.'))
    audio.src = url
  }).finally(() => URL.revokeObjectURL(url))
}

/** One worker per load: with a shared one, a quick second load could receive the first track's result. */
function analyse(left, right, bpm) {
  const worker = new AnalysisWorker()
  return new Promise((resolve, reject) => {
    worker.onmessage = e => resolve(e.data)
    worker.onerror = () => reject(new Error('This track could not be analysed.'))
    worker.postMessage({ left, right, sampleRate: SAMPLE_RATE, bpm }, [left.buffer, right.buffer])
  }).finally(() => worker.terminate())
}

export async function loadTrack(deck, track) {
  if (dj().decks[deck].playing) {
    say(deck, LOAD_LOCK)
    return
  }
  loading[deck]?.abort()
  const { signal } = (loading[deck] = new AbortController())
  store.dispatch(startLoading({ deck, track }))
  loads[deck] = { alone: 0 }
  waveforms[deck] = null
  send({ type: 'unload', deck }) // the previous track goes first: two decoded tracks would not be needed at once
  try {
    if (!track.audio_source_id) throw new Error('This track is not downloaded yet.')
    tooLong((track.duration_ms || 0) / 1000)
    await start()
    const [{ data: file }, saved] = await Promise.all([
      api.get(`/library/tracks/${track.audio_source_id}/audio/`, { responseType: 'blob', signal }),
      loadSaved(track.audio_source_id, signal).catch(() => null), // the track can still be played
    ])
    if (!track.duration_ms) tooLong(await durationOf(file))
    const audio = await context.decodeAudioData(await file.arrayBuffer())
    if (signal.aborted) return
    const left = audio.getChannelData(0)
    const right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left.slice()
    const { duration } = audio
    const result = await analyse(left, right, track.bpm)
    if (signal.aborted) return free([result.left.buffer, result.right.buffer])

    waveforms[deck] = result.bands
    loads[deck].end = lastSound(result.bands)
    const { cue, grid: detected } = result
    const { hotCues, memory, loop, grid = detected, trim } = usable(saved, duration)
    send({ type: 'load', deck, left: result.left, right: result.right, cue, grid: gridInSamples(grid) }, [result.left.buffer, result.right.buffer])
    live.decks[deck] = { pos: cue, playing: false }
    playedFor[deck] = 0
    changeChannel(deck, { trackGain: result.autoGain, autoGain: dj().autoGain ? result.autoGain : 1, trim })
    store.dispatch(setDeck({ deck, status: 'ready', duration, cue, grid, detected, hotCues, memory, loop: loop && { ...inSamples(loop), active: false } }))
    if (loop) send({ type: 'setLoop', deck, value: inSamples(loop) })
    sendDeck(deck)
    if (saved) store.dispatch(setDeck({ deck, savable: true }))
    else say(deck, 'Your saved cues could not be read: changes will not be kept')
  } catch (err) {
    if (signal.aborted) return
    const message = err.response ? `The audio file could not be loaded (error ${err.response.status}).` : err.message
    store.dispatch(setDeck({ deck, status: 'empty', message }))
  }
}

// ── Transport ─────────────────────────────────────────────────────────────────

const isReady = deck => dj().decks[deck].status === 'ready'

function transport(deck, command) {
  if (!isReady(deck)) return
  context.resume()
  send({ deck, ...command })
}

export const togglePlay = deck => transport(deck, { type: 'play' })
export const cueDown = deck => transport(deck, { type: 'cueDown' })
export const cueUp = deck => transport(deck, { type: 'cueUp' })

/** Moves a paused deck. As on a CDJ, the waveform does not move a playing one: the audience would hear it. */
export function seek(deck, seconds) {
  const { playing, duration } = dj().decks[deck]
  if (!isReady(deck) || playing) return
  const pos = clamp(seconds, 0, duration) * SAMPLE_RATE
  send({ type: 'seek', deck, value: pos })
  live.decks[deck] = { ...live.decks[deck], pos }
}

// ── Tempo ─────────────────────────────────────────────────────────────────────

export const speedOf = ({ tempo, tempoReset }) => (tempoReset ? 1 : 1 + tempo / 100)
/** BPM of the track at normal speed. The beat grid is right where the library sometimes hears 2 beats for 3. */
export const bpmOf = ({ grid, track }) => grid?.bpm ?? track?.bpm

function sendDeck(deck) {
  const state = dj().decks[deck]
  const { masterTempo, keyShift, sync, vinyl, stopTime, startTime, quantize, slip } = state
  send({
    type: 'deck', deck,
    settings: { tempo: speedOf(state), masterTempo, keyShift, sync, vinyl, stopTime, startTime, slip, quantum: quantize ? dj().quantum : 0 },
  })
}

export function changeDeck(deck, patch) {
  store.dispatch(setDeck({ deck, ...patch }))
  sendDeck(deck)
}

/** The tempo of a synced deck comes from the MASTER: its slider has no effect. */
export const follows = deck => dj().decks[deck].sync && dj().master !== null && dj().master !== deck
function changeTempo(deck, patch) {
  if (follows(deck)) return
  loads[deck].glide = false // the hand wins over AUTO MIX
  changeDeck(deck, patch)
}

export const setTempo = (deck, tempo) => changeTempo(deck, { tempo })
export const toggleTempoReset = deck => changeTempo(deck, { tempoReset: !dj().decks[deck].tempoReset })
export function cycleTempoRange(deck) {
  const { range, tempo } = dj().decks[deck]
  store.dispatch(setDeck({ deck, range: nextRange(range, tempo) }))
}
export function setBpm(deck, target) {
  const state = dj().decks[deck]
  if (bpmOf(state) && target > 0) changeTempo(deck, { ...tempoFor(bpmOf(state), target, state.range), tempoReset: false })
}

// ── Beats: SYNC, MASTER, QUANTIZE and the grid ────────────────────────────────

function say(deck, message) {
  store.dispatch(setDeck({ deck, message }))
  setTimeout(() => dj().decks[deck].message === message && store.dispatch(setDeck({ deck, message: '' })), 4000)
}

export function setMaster(master) {
  store.dispatch(setDj({ master }))
  send({ type: 'leader', leader: master })
}

/** BEAT SYNC. After a pitch bend only the tempo follows: the button then brings the beats back together. */
export function toggleSync(deck) {
  const { sync, locked, grid, status } = dj().decks[deck]
  if (sync && !locked && follows(deck)) return send({ type: 'lock', deck })
  if (!sync && status === 'ready' && !grid) return say(deck, 'No beat grid: use TAP first')
  if (!sync && dj().master === deck && dj().decks[1 - deck].playing) setMaster(1 - deck)
  changeDeck(deck, { sync: !sync })
}

export function setQuantum(quantum) {
  store.dispatch(setDj({ quantum }))
  dj().decks.forEach((_, deck) => sendDeck(deck))
}

const gridInSamples = grid => grid && { bpm: grid.bpm, first: grid.first * SAMPLE_RATE }

function setGrid(deck, grid) {
  if (!isReady(deck)) return
  changeSaved(deck, { grid }).forEach(d => send({ type: 'grid', deck: d, grid: gridInSamples(grid) }))
}
/** Corrections made by hand: `edit` gets { bpm, first } and returns the new ones. */
function editGrid(deck, edit) {
  const { grid } = dj().decks[deck]
  if (grid) setGrid(deck, { ...normalized(edit(grid)), steadiness: 1 })
}
export const shiftGrid = (deck, seconds) => editGrid(deck, ({ bpm, first }) => ({ bpm, first: first + seconds }))
export const shiftGridHalfBeat = deck => editGrid(deck, ({ bpm, first }) => ({ bpm, first: first + 30 / bpm }))
export const scaleGrid = (deck, factor) => editGrid(deck, ({ bpm, first }) => ({ bpm: clamp(bpm * factor, 40, 300), first }))
export const resetGrid = deck => setGrid(deck, dj().decks[deck].detected)
/** SNAP GRID (CUE): the first beat of the bar goes to the cue point. */
export function gridToCue(deck) {
  const { cue } = dj().decks[deck]
  editGrid(deck, ({ bpm }) => ({ bpm, first: toSeconds(cue) }))
}

const taps = [[], []]
/** TAP, in time with the playing track: works on tracks without a grid too. */
export function tapGrid(deck) {
  if (!dj().decks[deck].playing) return say(deck, 'TAP in time while the track plays')
  const at = toSeconds(heardPosition(deck))
  if (Math.abs(at - taps[deck].at(-1)) > 2) taps[deck] = []
  taps[deck] = [...taps[deck], at].slice(-32)
  const bpm = tappedBpm(taps[deck].map(t => t * 1000))
  if (bpm > 0) setGrid(deck, { ...normalized({ bpm: Math.round(bpm * 10) / 10, first: at }), steadiness: 1 })
}

// ── What is kept with the track: hot cues, memory cues, last loop, grid, gain ─

function save(deck) {
  const { track, hotCues, memory, loop, grid, detected, savable } = dj().decks[deck]
  if (!savable) return
  const corrected = grid && (grid.bpm !== detected?.bpm || grid.first !== detected.first)
  saveSoon(track.audio_source_id, {
    hotCues, memory,
    loop: loop?.out ? { at: toSeconds(loop.in), out: toSeconds(loop.out) } : null,
    grid: corrected ? { bpm: grid.bpm, first: grid.first } : null,
    trim: dj().mixer.channels[deck].trim,
  }, () => say(deck, 'Your cues could not be saved: check the connection'))
}

/** Changes the deck, and the other one too when it has the same track (INSTANT DOUBLES). Returns their numbers. */
function changeSaved(deck, patch) {
  const id = dj().decks[deck].track.audio_source_id
  const same = [0, 1].filter(d => d === deck || (isReady(d) && dj().decks[d].track.audio_source_id === id))
  same.forEach(d => store.dispatch(setDeck({ deck: d, ...patch })))
  save(deck)
  return same
}

/** What the user hears, or the closest beat with QUANTIZE: where a new point goes. In seconds. */
function newPoint(deck) {
  const { quantize, grid } = dj().decks[deck]
  const at = toSeconds(heardPosition(deck))
  return Math.max(0, quantize && grid ? snap(grid, at, dj().quantum, 1) : at)
}
const activeLoop = deck => {
  const { loop } = dj().decks[deck]
  return loop?.active ? { at: toSeconds(loop.in), out: toSeconds(loop.out) } : null
}

/** An empty pad stores the current point, or the playing loop. A full one plays from its point. */
export function hotCueDown(deck, letter) {
  if (!isReady(deck)) return
  const { hotCues, gate } = dj().decks[deck]
  const cue = hotCues[letter]
  if (!cue) return changeSaved(deck, { hotCues: { ...hotCues, [letter]: activeLoop(deck) || { at: newPoint(deck) } } })
  transport(deck, { type: 'hotDown', value: { pos: cue.at * SAMPLE_RATE, loop: cue.out ? inSamples(cue) : null, gate } })
}
export const hotCueUp = deck => isReady(deck) && send({ type: 'hotUp', deck })

/** Name and color of a hot cue; `null` deletes it. */
export function editHotCue(deck, letter, patch) {
  const { [letter]: cue, ...others } = dj().decks[deck].hotCues
  if (cue) changeSaved(deck, { hotCues: patch ? { ...others, [letter]: { ...cue, ...patch } } : others })
}

/** MEMORY: keeps the cue point, or the playing loop. */
export function saveMemory(deck) {
  if (!isReady(deck)) return
  const { memory, cue } = dj().decks[deck]
  const point = activeLoop(deck) || { at: toSeconds(cue) }
  changeSaved(deck, { memory: withMemory(memory, point) })
  store.dispatch(setDeck({ deck, called: point }))
}

export function callMemory(deck, direction) {
  if (!isReady(deck)) return
  const { memory, called, playing } = dj().decks[deck]
  const from = playing && called ? called.at : toSeconds(heardPosition(deck))
  const point = nextMemory(memory, from, direction)
  if (!point) return say(deck, memory.length ? 'No other memory cue on this side' : 'No memory cue: press MEM to keep the cue point')
  send({ type: 'call', deck, value: { pos: point.at * SAMPLE_RATE, loop: point.out ? inSamples(point) : null } })
  store.dispatch(setDeck({ deck, called: point }))
}

export function deleteMemory(deck) {
  const { memory, called } = dj().decks[deck]
  if (!called) return say(deck, 'Call a memory cue first, then DEL')
  changeSaved(deck, { memory: withoutMemory(memory, called) })
  store.dispatch(setDeck({ deck, called: null }))
}

// ── Loops, BEAT JUMP, SLIP and REVERSE ────────────────────────────────────────

const command = (deck, type, value) => isReady(deck) && send({ type, deck, value })

const ADJUST_TIME = 10000
const adjustTimers = [null, null]
function adjust(deck, adjusting) {
  clearTimeout(adjustTimers[deck])
  if (adjusting !== dj().decks[deck].adjusting) store.dispatch(setDeck({ deck, adjusting }))
  if (adjusting) adjustTimers[deck] = setTimeout(() => adjust(deck, null), ADJUST_TIME)
}

/** LOOP IN and LOOP OUT. While the loop plays they become IN ADJUST and OUT ADJUST, until pressed again. */
export function loopPoint(deck, point) {
  const { loop, adjusting } = dj().decks[deck]
  if (loop?.active) adjust(deck, adjusting === point ? null : point)
  else command(deck, point === 'in' ? 'loopIn' : 'loopOut', heardPosition(deck))
}
export function adjustLoop(deck, seconds) {
  const { adjusting } = dj().decks[deck]
  command(deck, 'loopAdjust', { point: adjusting, by: seconds * SAMPLE_RATE })
  adjust(deck, adjusting)
}
export const beatLoop = (deck, beats) => command(deck, 'beatLoop', { beats, pos: heardPosition(deck) })
export const scaleLoop = (deck, factor) => command(deck, 'loopScale', factor)
export const toggleLoop = deck => {
  if (dj().decks[deck].loop?.out) transport(deck, { type: 'loopToggle' })
}
/** Moves the loop by a beat, or by its own length. */
export function moveLoop(deck, direction, whole) {
  const { loop, grid } = dj().decks[deck]
  if (loop?.out) command(deck, 'loopMove', direction * (whole ? loop.out - loop.in : beatLength(grid || { bpm: 120 }, SAMPLE_RATE)))
}

export const beatJump = (deck, direction) => command(deck, 'beatJump', direction * dj().decks[deck].jump)
export const toggleSlip = deck => changeDeck(deck, { slip: !dj().decks[deck].slip })
export const toggleReverse = deck => command(deck, 'setReverse', { on: !dj().decks[deck].reverse })
/** SLIP REVERSE: backwards while held, then back to where the track would have been. */
export const slipReverse = (deck, on) => command(deck, 'setReverse', { on, slip: true })

// ── Key ───────────────────────────────────────────────────────────────────────

export const setKeyShift = (deck, keyShift) => changeDeck(deck, { keyShift: clamp(keyShift, -12, 12) })

/** KEY SYNC: the smallest shift that makes this deck go with the MASTER; pressed again, back to the original key. */
export function keySync(deck) {
  const { decks, master } = dj()
  if (decks[deck].keyShift) return setKeyShift(deck, 0)
  const shift = keySyncShift(decks[deck], decks[master === deck || master === null ? 1 - deck : master])
  if (shift === null) say(deck, 'KEY SYNC needs the key of both tracks')
  else setKeyShift(deck, shift)
}

// ── INSTANT DOUBLES ───────────────────────────────────────────────────────────

/** Plays the track of the other deck on this one, from exactly the same point. */
export function instantDoubles(deck) {
  const from = 1 - deck
  const { decks, mixer, autoGain } = dj()
  if (decks[deck].playing) return say(deck, LOAD_LOCK)
  if (!isReady(from)) return say(deck, `Deck ${'AB'[from]} is empty`)
  loading[deck]?.abort()
  send({ type: 'unload', deck })
  send({ type: 'double', deck })
  waveforms[deck] = waveforms[from]
  live.decks[deck] = { ...live.decks[from] }
  playedFor[deck] = 0
  loads[deck] = { alone: 0, end: loads[from].end }
  const {
    track, status, duration, playing, cue, grid, detected, keyShift, tempo, range, tempoReset, masterTempo, hotCues, memory, loop, savable,
  } = decks[from]
  changeDeck(deck, {
    track, status, duration, playing, cue, grid, detected, keyShift, tempo, range, tempoReset, masterTempo, hotCues, memory, loop, savable,
    message: '', called: null, adjusting: null, reverse: false,
  })
  const { trackGain = 1, trim } = mixer.channels[from]
  changeChannel(deck, { trackGain, trim, autoGain: autoGain ? trackGain : 1 })
}

// ── Jog wheel ─────────────────────────────────────────────────────────────────

const jog = (deck, type, value) => isReady(deck) && send({ type, deck, value })
/** Hand on top of the platter. `turnJog` and `pushJog` take seconds of track: a full turn of a record is 1.8 s. */
export function touchJog(deck) {
  if (isReady(deck)) context.resume()
  jog(deck, 'touch')
}
export const turnJog = (deck, seconds) => jog(deck, 'turn', seconds * SAMPLE_RATE)
export const releaseJog = deck => jog(deck, 'release')
/** Pitch bend: a push on the edge of the platter, or a key held down. */
export const pushJog = (deck, seconds) => jog(deck, 'push', seconds * SAMPLE_RATE * 0.1)
export const bend = (deck, amount) => jog(deck, 'bend', amount)

// ── Mixer ─────────────────────────────────────────────────────────────────────

const sendMixer = () => send({ type: 'mixer', mixer: dj().mixer })

export function changeMixer(patch) {
  store.dispatch(setMixer(patch))
  sendMixer()
}

export function changeChannel(channel, patch) {
  store.dispatch(setChannel({ channel, ...patch }))
  sendMixer()
  if ('trim' in patch) save(channel)
}

export function toggleAutoGain() {
  const autoGain = !dj().autoGain
  store.dispatch(setDj({ autoGain }))
  dj().mixer.channels.forEach(({ trackGain = 1 }, channel) => changeChannel(channel, { autoGain: autoGain ? trackGain : 1 }))
}

/** Exchanges the LOW settings of A and B, the classic way to hand the bass line over. */
export function swapBass() {
  const [a, b] = dj().mixer.channels
  changeChannel(0, { low: b.low, killLow: b.killLow })
  changeChannel(1, { low: a.low, killLow: a.killLow })
}

export const setCrossfader = crossfader => changeMixer({ crossfader, autofade: null })

function fadeTo(to, seconds) {
  const { crossfader } = dj().mixer
  if (crossfader !== to) changeMixer({ autofade: { from: crossfader, to, seconds } })
}

/** Crossfades to the other side over `fadeBeats` beats of the deck being left; pressed again, it stops there. */
export function toggleAutoFade() {
  const { mixer, fadeBeats } = dj()
  if (mixer.autofade) return changeMixer({ autofade: null })
  fadeTo(mixer.crossfader > 0 ? -1 : 1, fadeBeats * beatTime(mixer.crossfader > 0 ? 1 : 0))
}
/** Seconds per beat of a deck, as it plays. */
function beatTime(deck) {
  const state = dj().decks[deck]
  return 60 / Math.max((bpmOf(state) || 120) * speedOf(state), 20)
}

/** Slides the crossfader while a key is held. */
export function slideCrossfader(to) {
  const { crossfader } = dj().mixer
  fadeTo(to, Math.max(0.01, Math.abs(to - crossfader) * 0.75))
}
export const stopCrossfader = () => changeMixer({ autofade: null })

// ── AUTO MIX ──────────────────────────────────────────────────────────────────
// Called at every snapshot of the audio thread, not by timers: browsers slow those down in a hidden tab.

const READY_BEFORE = 60 // seconds between the choice of the next track and the mix: time to load another one by hand
const TAKEN = 5 // seconds alone on air after which a track has had its turn
const GLIDE = 0.1 // % per second, too slow to be noticed
const FULL_SOUND = { hi: 0, mid: 0, low: 0, killHi: false, killMid: false, killLow: false, color: 0, fader: 1 }
const AUTO_MIX = 'dj-auto-mix'

/**
 * For the track of each deck. alone: seconds it was the only one heard. end: where its music stops, in seconds.
 * auto: chosen by AUTO MIX. glide: on its way back to its own tempo. left: AUTO MIX already mixed out of it.
 */
const loads = [{ alone: 0 }, { alone: 0 }]
let onAir = null // the deck heard last
let mixing = null // the mix going on: { from, to, side, sync, until }
let byHand = [] // last tracks the user played, latest first
let mood = null // { bpm, tracks, step }: what was played before AUTO MIX took over
const used = [] // audio_source_id played or chosen so far, oldest first, those that failed included
let searching = false
let searchAfter = 0

store.dispatch(setDj({ autoMix: localStorage.getItem(AUTO_MIX) !== 'off' }))
export function toggleAutoMix() {
  const autoMix = !dj().autoMix
  store.dispatch(setDj({ autoMix }))
  localStorage.setItem(AUTO_MIX, autoMix ? 'on' : 'off')
}

function isHeard(deck) {
  const { channels, crossfader, crossfaderCurve } = dj().mixer
  const { fader, assign } = channels[deck]
  return dj().decks[deck].playing && fader * crossfaderGain(assign, crossfader, crossfaderCurve) > 0.01
}
/** The track ran out, as opposed to a deck paused by hand. */
const hasEnded = deck => isReady(deck) && !dj().decks[deck].playing && toSeconds(live.decks[deck].pos) >= dj().decks[deck].duration - 0.01
/** Nothing waits on this deck: it is empty, or its track has had its turn. */
function isFree(deck) {
  const { status, playing } = dj().decks[deck]
  return !playing && (status === 'empty' || (status === 'ready' && (loads[deck].alone > TAKEN || loads[deck].refused || hasEnded(deck))))
}
function secondsLeft(deck) {
  if (hasEnded(deck)) return 0
  const { pos, base, loop, reverse } = live.decks[deck]
  return loop?.active || reverse ? Infinity : Math.max(0, loads[deck].end - toSeconds(pos)) / base
}

function autoMix(elapsed) {
  const { decks, mixer, fadeBeats } = dj()
  const heard = [0, 1].filter(isHeard)
  if (heard.length === 1) {
    const load = loads[heard[0]]
    if (heard[0] !== onAir) load.left = false // back on air: AUTO MIX may mix out of it again
    ;[onAir] = heard
    if (!load.auto && load.alone <= TAKEN && load.alone + elapsed > TAKEN) {
      byHand = [decks[onAir].track, ...byHand].slice(0, 3)
      used.push(decks[onAir].track.audio_source_id)
    }
    load.alone += elapsed
  }
  if (!dj().autoMix || !store.getState().auth.user || mixer.autofade) return
  if (mixing) return endMix(heard)
  if (onAir === null || heard.length === 2 || (!heard.length && !hasEnded(onAir))) return // mixing by hand, or paused

  const from = onAir
  const to = 1 - from
  if (loads[from].glide && !decks[to].playing) glide(from, elapsed)
  const left = secondsLeft(from)
  const beat = beatTime(from)
  const fade = fadeBeats * beat
  if (left > fade + READY_BEFORE) return
  if (isFree(to) && !searching && live.time > searchAfter) bringNext(from, to, left - fade)
  if (searching || !isReady(to) || (loads[from].left && left)) return
  if (left <= fade || (left <= fade + 4 * beat && onTheBar(from, to))) mix(from, to, Math.min(left, fade))
}

/** Both tracks are on the same beat of the bar: BEAT SYNC then only has a few milliseconds to correct. */
function onTheBar(from, to) {
  const [a, b] = [from, to].map(deck => dj().decks[deck].grid)
  if (!a || !b || dj().decks[to].playing) return false
  const [beatA, beatB] = [[a, from], [b, to]].map(([grid, deck]) => beatAt(grid, toSeconds(live.decks[deck].pos), 1))
  const late = wrapPhase(beatA * beatRatio(a.bpm, b.bpm) - beatB, 4)
  return late >= 0 && late < 0.4
}

function mix(from, to, seconds) {
  const { decks, mixer } = dj()
  const { playing, cue, sync, grid } = decks[to]
  const assigned = mixer.channels.map(c => c.assign)
  const sides = assigned.includes('THRU') || assigned[0] === assigned[1] ? ['A', 'B'] : assigned
  const side = sides[to] === 'A' ? -1 : 1
  loads[from].left = true
  changeMixer({ // the next track goes in with all its sound, on the side nobody hears
    autofade: null, crossfader: seconds ? -side : side,
    channels: mixer.channels.map((c, i) => ({ ...c, assign: sides[i], ...(i === to && FULL_SOUND) })),
  })
  if (!playing) {
    if (isFree(to)) { // no new track could be loaded: this one again rather than silence
      seek(to, toSeconds(cue))
      Object.assign(loads[to], { alone: 0, refused: false })
    }
    const fits = seconds && grid && decks[from].grid && tempoGap(grid.bpm, 60 / beatTime(from)) <= MIXABLE
    if (fits) changeDeck(to, { sync: true })
    else if (loads[to].auto) changeDeck(to, { sync: false, tempo: 0, tempoReset: false })
    transport(to, { type: 'play' })
  }
  fadeTo(side, seconds)
  mixing = { from, to, side, sync, until: live.time + seconds + 2 }
}

function endMix(heard) {
  const { from, to, side, sync, until } = mixing
  const alone = heard.length === 1 && heard[0] === to
  if (dj().mixer.crossfader === side && !alone && live.time < until) return
  mixing = null
  if (dj().mixer.crossfader !== side || !alone) return // the user has taken over
  send({ type: 'pause', deck: from })
  changeDeck(to, { sync })
  loads[to].glide = loads[to].auto
}

/** After the mix, the track goes back to its own tempo: this is what makes the rhythm rise and fall. */
function glide(deck, elapsed) {
  if (Math.floor(live.time * 4) === Math.floor((live.time - elapsed) * 4)) return // four small steps per second
  const { tempo } = dj().decks[deck]
  const next = Math.sign(tempo) * Math.max(0, Math.abs(tempo) - GLIDE / 4)
  changeDeck(deck, { tempo: next })
  loads[deck].glide = next !== 0
}

async function allTracks() {
  const tracks = []
  // shortcut: reads the whole library 50 tracks at a time, let the server choose above some 5,000 tracks
  for (let page = 1, pages = 1; page <= pages; page++) {
    const { data } = await api.get('/library/', { params: { page } })
    tracks.push(...data.results)
    pages = data.pages
  }
  return tracks
}

/** Chooses the next track, in the mood of what the user was playing, and loads it. `time`: seconds before it is needed. */
async function bringNext(from, to, time) {
  searching = true
  try {
    const current = dj().decks[from]
    const id = current.track.audio_source_id
    if (!mood || !loads[from].auto) {
      mood = { bpm: bpmOf(current) && 60 / beatTime(from), tracks: [current.track, ...byHand.filter(t => t.audio_source_id !== id)], step: 0 }
    }
    const target = mood.bpm && waveTempo(mood.bpm, mood.step + 1)
    const next = pickNext(await allTracks(), {
      mood: mood.tracks, target, code: camelotOf(current), used: [...dj().played, ...used],
      loaded: dj().decks.map(d => d.track?.audio_source_id), longest: MAX_MINUTES * 60,
    })
    if (!next) {
      searchAfter = live.time + 30
      return say(to, 'AUTO MIX: no other downloaded track')
    }
    if (!isFree(to) || !dj().autoMix) return // the user was quicker
    used.push(next.audio_source_id)
    const loaded = loadTrack(to, next)
    const load = loads[to]
    load.auto = true
    await loaded
    if (loads[to] !== load || !isReady(to)) return
    // The library is sometimes wrong about the tempo, the beat grid seldom: look for another one while there is time
    load.refused = Boolean(target && tempoGap(bpmOf(dj().decks[to]), target) > MIXABLE && tempoGap(next.bpm, target) <= MIXABLE && time > 30)
    if (load.refused) return
    mood.step++
    say(to, 'Chosen by AUTO MIX')
  } catch {
    searchAfter = live.time + 5 // the server may be restarting
  } finally {
    searching = false
  }
}

// ── Effects ───────────────────────────────────────────────────────────────────

const fxValues = {} // each BEAT FX keeps its own number of beats
export const changeFx = patch => changeMixer({ fx: { ...dj().mixer.fx, ...patch } })
export const setFxType = type => changeFx({ type, value: fxValues[type] ?? BEAT_FX[type].initial })
export function stepFx(direction) {
  const { type, value } = dj().mixer.fx
  const { values } = BEAT_FX[type]
  const next = values[values.indexOf(value) + direction]
  if (next === undefined) return
  fxValues[type] = next
  changeFx({ value: next })
}

let fxTaps = []
/** TAP: sets the BPM of the BEAT FX by hand. A single tap goes back to AUTO, which follows the decks. */
export function tapFx() {
  const now = performance.now()
  if (now - fxTaps.at(-1) > 2000) fxTaps = []
  fxTaps.push(now)
  if (fxTaps.length === 1 && dj().mixer.fx.bpm !== null) return changeFx({ bpm: null })
  const bpm = tappedBpm(fxTaps)
  if (bpm) changeFx({ bpm: clamp(Math.round(bpm * 10) / 10, 40, 300) })
}

// ── REC ───────────────────────────────────────────────────────────────────────

let recorded = [] // the browser moves these pieces out of memory by itself

export async function toggleRecording() {
  if (dj().recordingSince) return send({ type: 'record', value: false })
  await start()
  context.resume()
  recorded = []
  send({ type: 'record', value: true })
  store.dispatch(setDj({ recordingSince: Date.now() }))
}

function keepRecorded({ recorded: buffers, done }) {
  recorded.push(new Blob(buffers))
  if (!done) return
  store.dispatch(setDj({ recordingSince: null }))
  const bytes = recorded.reduce((sum, { size }) => sum + size, 0)
  const file = new Blob([wavHeader(bytes, SAMPLE_RATE), ...recorded], { type: 'audio/wav' })
  recorded = []
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  const now = new Date()
  const two = n => String(n).padStart(2, '0')
  link.download = `Mix ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}h${two(now.getMinutes())}.wav`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}

window.addEventListener('beforeunload', e => {
  if (dj().recordingSince) e.preventDefault() // "Leave the page?": the recording would be lost
})

// ── MATCH ─────────────────────────────────────────────────────────────────────

/** The deck other tracks are compared with: the MASTER, or the only one loaded. */
export function masterDeck({ decks, master }) {
  const deck = [decks[master], ...decks].find(d => d?.status === 'ready')
  return deck || null
}
/** Library filters that keep what mixes with the MASTER, or null without any. */
export function matchFilters() {
  const deck = masterDeck(dj())
  if (!deck) return null
  const bpm = bpmOf(deck)
  const code = camelotOf(deck)
  return { match_bpm: bpm ? (bpm * speedOf(deck)).toFixed(1) : '', match_keys: code ? keysGoingWith(code).join(',') : '' }
}

// ── Headphones ────────────────────────────────────────────────────────────────

export function togglePfl(channel) {
  const { pfl } = dj().mixer.channels[channel]
  if (pfl || needHeadphones()) changeChannel(channel, { pfl: !pfl })
}

/** TOUCH CUE: plays the deck from another place in the headphones, until `null`. Returns false when it cannot. */
export function touchCue(deck, seconds) {
  if (seconds !== null && !hasHeadphones()) {
    say(deck, 'TOUCH CUE needs headphones: see OUTPUTS') // no dialog: a click there is easily a slip
    return false
  }
  send({ type: 'listen', deck, value: seconds === null ? null : Math.max(0, seconds) * SAMPLE_RATE })
  return true
}

/** Player of the TOUCH PREVIEW. The page reads and sets its position directly. */
export const previewPlayer = new Audio()
let previewSource = null
let previewRequest = null

export function stopPreview() {
  previewRequest?.abort()
  previewPlayer.pause()
  if (previewPlayer.src) URL.revokeObjectURL(previewPlayer.src)
  previewPlayer.removeAttribute('src')
  if (dj().preview) store.dispatch(setDj({ preview: null }))
}
previewPlayer.onended = stopPreview

/** TOUCH PREVIEW: a track of the library in the headphones, without loading it. Pressed again, it stops. */
export async function togglePreview(track) {
  const same = dj().preview?.track.audio_source_id === track.audio_source_id
  stopPreview()
  if (same || !needHeadphones()) return
  const { signal } = (previewRequest = new AbortController())
  store.dispatch(setDj({ preview: { track, status: 'loading' } }))
  try {
    await start()
    context.resume()
    const { data: file } = await api.get(`/library/tracks/${track.audio_source_id}/audio/`, { responseType: 'blob', signal })
    if (signal.aborted) return
    if (!previewSource) {
      previewSource = context.createMediaElementSource(previewPlayer)
      previewSource.connect(node)
    }
    previewPlayer.src = URL.createObjectURL(file)
    await previewPlayer.play()
    if (!signal.aborted) store.dispatch(setDj({ preview: { track, status: 'playing' } }))
  } catch {
    if (!signal.aborted) store.dispatch(setDj({ preview: { track, status: 'loading', message: 'This track cannot be played.' } }))
  }
}

// The controls disappear with the session, so the sound stops too
let signedIn = false
store.subscribe(() => {
  const user = Boolean(store.getState().auth.user)
  const left = signedIn && !user
  signedIn = user
  if (!left) return
  ;[0, 1].forEach(deck => send({ type: 'pause', deck }))
  if (dj().recordingSince) toggleRecording()
  stopPreview()
})
