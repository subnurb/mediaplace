import { analyse } from './analysis.js'

// The samples are moved in and out, never copied: a track weighs about 120 MB
self.onmessage = ({ data: { left, right, sampleRate, bpm } }) => {
  const result = analyse(left, right, sampleRate, bpm)
  self.postMessage({ ...result, left, right }, [left.buffer, right.buffer])
}
