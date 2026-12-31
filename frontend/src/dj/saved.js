// Cues, loops, grid and gain of each track, kept on the server for this user.
import api from '../api/client'

const url = id => `/library/tracks/${id}/dj/`
const DELAY = 800 // a knob being turned makes one request, not fifty
const waiting = new Map() // track id → { data, onError, timer }

/** fetch and not axios: `keepalive` lets the request finish when the page is being closed. */
async function flush(id) {
  const { data, onError, timer } = waiting.get(id) || {}
  if (!data) return
  clearTimeout(timer)
  waiting.delete(id)
  try {
    const response = await fetch(`${api.defaults.baseURL}${url(id)}`, {
      method: 'PUT', keepalive: true, credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    if (!response.ok) throw new Error(response.status)
  } catch {
    onError()
  }
}

export function saveSoon(id, data, onError) {
  clearTimeout(waiting.get(id)?.timer)
  waiting.set(id, { data, onError, timer: setTimeout(() => flush(id), DELAY) })
}

export async function loadSaved(id, signal) {
  await flush(id) // the same track may just have been changed on the other deck
  const { data } = await api.get(url(id), { signal })
  return data.data
}

window.addEventListener('pagehide', () => [...waiting.keys()].forEach(flush))
