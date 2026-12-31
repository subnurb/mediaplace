import { createSlice } from '@reduxjs/toolkit'
import { DEFAULT_MIXER } from '../dj/laws'

// What the deck shows. The sound itself lives in dj/engine.js: use its functions to change it.

const emptyDeck = {
  track: null,
  status: 'empty', // 'empty' | 'loading' | 'ready'
  message: '',
  duration: 0,
  playing: false,
  sampling: false, // CUE held down
  cue: 0,
  grid: null, // { bpm, first, steadiness }, in seconds
  detected: null, // the grid as analysed, for RESET
  keyShift: 0, // semitones
  hotCues: {}, // by letter: { at, out, name, color }, in seconds
  memory: [], // [{ at, out }], in seconds
  called: null, // the memory cue called last, for DELETE
  loop: null, // { in, out, active }, in samples
  adjusting: null, // 'in' | 'out': the jog wheel moves this end of the loop
  reverse: false,
  savable: false, // false when the saved cues could not be read: they must not be overwritten
}
const deckControls = {
  tempo: 0, range: 6, tempoReset: false, masterTempo: false,
  sync: false, locked: true, // locked: beats in line; false when only the tempo follows
  quantize: false,
  vinyl: true, stopTime: 0, startTime: 0,
  slip: false, gate: false, jump: 16,
}

const djSlice = createSlice({
  name: 'dj',
  initialState: {
    decks: [0, 1].map(() => ({ ...emptyDeck, ...deckControls })),
    mixer: DEFAULT_MIXER,
    master: null, // deck the other one follows
    quantum: 1, // beats
    autoGain: true,
    played: [], // audio_source_id of the tracks already played in this session
    recordingSince: null, // Date.now() at the start of REC
    outputs: { mode: 'single', speakers: '', headphones: '', offset: 0 }, // see dj/outputs.js
    outputsMessage: '',
    outputsOpen: false, // the dialog
    headphonesLost: false,
    preview: null, // { track, status: 'loading' | 'playing', message }
    fadeBeats: 16,
    autoMix: true, // plays on by itself when nothing is loaded next
    zoom: 8, // seconds visible in the enlarged waveforms
    showElapsed: false,
    collapsed: false,
  },
  reducers: {
    setDeck: (state, { payload: { deck, ...patch } }) => {
      Object.assign(state.decks[deck], patch)
    },
    /** A new track keeps the controls of the deck where they are, as on a CDJ. */
    startLoading: (state, { payload: { deck, track } }) => {
      Object.assign(state.decks[deck], emptyDeck, { track, status: 'loading' })
    },
    setMixer: (state, { payload }) => {
      Object.assign(state.mixer, payload)
    },
    setChannel: (state, { payload: { channel, ...patch } }) => {
      Object.assign(state.mixer.channels[channel], patch)
    },
    setDj: (state, { payload }) => {
      Object.assign(state, payload)
    },
  },
})

export const { setDeck, startLoading, setMixer, setChannel, setDj } = djSlice.actions
export default djSlice.reducer
