// Where the sound goes: the speakers, the headphones, and the small delay between two devices.
// Devices belong to this computer, so the choice is kept in the browser and not on the account.
import store from '../store'
import { setDj } from '../store/djSlice'
import { clamp } from './laws'

const SAVED = 'dj-outputs'
export const MAX_OFFSET = 500 // milliseconds
/** Chrome and Edge only: Safari and Firefox play everything on one output. */
export const canChooseOutputs = 'AudioContext' in window && 'setSinkId' in AudioContext.prototype

const dj = () => store.getState().dj
const setState = patch => store.dispatch(setDj(patch))
let engine = null // { context, stream, send }, once the sound has started
let headphones = null // <audio> that plays the second output
let applying = Promise.resolve()

try {
  setState({ outputs: { ...dj().outputs, ...JSON.parse(localStorage.getItem(SAVED)) } })
} catch { /* nothing saved, or not readable: the defaults are fine */ }

/** Seconds the speakers are held back, to wait for slower headphones. */
export const speakerDelay = () => (dj().outputs.mode === 'two' ? Math.max(0, -dj().outputs.offset) / 1000 : 0)

export const hasHeadphones = () => dj().outputs.mode !== 'single' && !dj().headphonesLost

/** The same, but opens the OUTPUTS dialog when they are missing: the audience must never hear a cue. */
export function needHeadphones() {
  if (!hasHeadphones()) setState({ outputsOpen: true })
  return hasHeadphones()
}

/** Outputs of the computer. Their names stay hidden until the microphone permission: `ask` requests it. */
export async function listOutputs(ask = false) {
  if (!navigator.mediaDevices) return []
  if (ask) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach(track => track.stop())
  }
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.label)
  const named = devices.filter(d => !['default', 'communications'].includes(d.deviceId))
  const usual = devices.find(d => d.deviceId === 'default')?.label // "Default - MacBook Pro Speakers"
  return named.map(d => ({ id: d.deviceId, label: d.label, usual: Boolean(usual?.endsWith(d.label)) }))
}

async function apply() {
  if (!engine) return
  const { context, stream, send } = engine
  const { mode, speakers, headphones: chosen, offset } = dj().outputs
  const known = await listOutputs()
  const gone = id => known.length > 0 && !known.some(d => d.id === id)
  let outputsMessage = ''
  send({ type: 'outputs', outputs: { mode: 'single', speakerDelay: 0, headphoneDelay: 0 } }) // silent while devices change
  headphones?.pause()
  headphones = null
  if (canChooseOutputs) {
    try {
      if (speakers && gone(speakers)) throw new Error()
      if ((context.sinkId || '') !== speakers) await context.setSinkId(speakers)
    } catch {
      outputsMessage = 'The chosen speakers are not connected: the default output is used.'
      await context.setSinkId('').catch(() => {})
    }
  }
  let headphonesLost = false
  if (mode === 'two') {
    try {
      const loud = speakers || known.find(d => d.usual)?.id
      if (!chosen || !loud || chosen === loud || gone(chosen)) throw new Error()
      headphones = new Audio()
      headphones.srcObject = stream
      await headphones.setSinkId(chosen)
      await headphones.play()
    } catch {
      headphonesLost = true
      outputsMessage = 'The headphones cannot be used: choose the two outputs, on two different devices.'
    }
  }
  const samples = ms => Math.round((ms / 1000) * context.sampleRate)
  send({
    type: 'outputs',
    outputs: {
      mode: headphonesLost ? 'single' : mode,
      headphoneDelay: mode === 'two' ? samples(Math.max(0, offset)) : 0,
      speakerDelay: samples(speakerDelay() * 1000),
    },
  })
  setState({ outputsMessage, headphonesLost })
}
const applySoon = () => (applying = applying.then(apply).catch(() => {}))

/** Called by the engine once it runs: `node` has the speakers on its first output and the headphones on its second. */
export function connectOutputs(context, node, send) {
  const destination = context.createMediaStreamDestination()
  node.connect(context.destination, 0)
  node.connect(destination, 1)
  engine = { context, stream: destination.stream, send }
  return applySoon()
}

/** patch: { mode: 'single' | 'split' | 'two', speakers, headphones, offset } */
export function setOutputs(patch) {
  const outputs = { ...dj().outputs, ...patch }
  outputs.offset = clamp(Number(outputs.offset) || 0, -MAX_OFFSET, MAX_OFFSET)
  setState({ outputs })
  localStorage.setItem(SAVED, JSON.stringify(outputs))
  return applySoon()
}

navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
  if (!engine || dj().outputs.mode === 'single') return
  // Another device coming or going must not disturb the mix: act only when one of ours is concerned
  const known = (await listOutputs()).map(d => d.id)
  const { mode, speakers, headphones: chosen } = dj().outputs
  const lost = (speakers && !known.includes(speakers)) || (mode === 'two' && !known.includes(chosen))
  if (lost || dj().outputsMessage) applySoon()
})
