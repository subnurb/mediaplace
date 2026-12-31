// Runs the engine on the audio thread, away from React and from everything the page does.
import { Mixer } from './core.js'
import { Stretcher } from './stretch.js'

const BLOCKS_PER_SNAPSHOT = 6 // about 60 per second

class DjProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.mixer = new Mixer(sampleRate)
    this.blocks = 0
    options.processorOptions?.commands?.forEach(c => this.mixer.command(c)) // offline renders start with everything in place
    this.mixer.decks.forEach(async deck => {
      deck.stretcher = await Stretcher.create(sampleRate) // MASTER TEMPO: ready a few milliseconds after the start
      if (this.mixer.decks.every(d => d.stretcher)) this.port.postMessage({ ready: true })
    })
    this.port.onmessage = ({ data }) => {
      const answer = this.mixer.command(data) // { freed } or { recorded }: buffers handed over to the page
      if (answer) this.port.postMessage(answer, Object.values(answer)[0])
    }
  }

  process([preview = []], [[left, right], headphones = []]) {
    this.mixer.process(left, right, left.length, currentTime, ...headphones, ...preview)
    const recorded = this.mixer.recorder?.full.splice(0)
    if (recorded?.length) this.port.postMessage({ recorded }, recorded)
    if (++this.blocks % BLOCKS_PER_SNAPSHOT === 0) {
      this.port.postMessage(this.mixer.snapshot(currentTime + left.length / sampleRate))
    }
    return true
  }
}

registerProcessor('dj-mixer', DjProcessor)
