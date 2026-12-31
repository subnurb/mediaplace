import { useEffect, useState } from 'react'
import {
  beatJump, beatLoop, bend, changeChannel, cueDown, cueUp, hotCueDown, hotCueUp, loopPoint, scaleLoop, slideCrossfader, setCrossfader, stopCrossfader, swapBass, toggleAutoFade, toggleLoop, togglePfl, togglePlay,
  toggleSync,
} from './engine'
import { HOT_LETTERS } from './cues'
import store from '../store'

const BEND = 0.04 // change of speed while a pitch bend key is held
const toggleKill = band => deck => changeChannel(deck, { [band]: !store.getState().dj.mixer.channels[deck][band] })

/** What each action does when its key goes down and up. */
const ACTIONS = {
  play: { down: togglePlay },
  cue: { down: cueDown, up: cueUp },
  sync: { down: toggleSync },
  pfl: { down: togglePfl },
  bendDown: { down: deck => bend(deck, -BEND), up: deck => bend(deck, 0) },
  bendUp: { down: deck => bend(deck, BEND), up: deck => bend(deck, 0) },
  jumpBack: { down: deck => beatJump(deck, -1) },
  jumpForward: { down: deck => beatJump(deck, 1) },
  loop4: { down: deck => beatLoop(deck, 4) },
  loop8: { down: deck => beatLoop(deck, 8) },
  loopExit: { down: toggleLoop },
  loopHalf: { down: deck => scaleLoop(deck, 0.5) },
  loopDouble: { down: deck => scaleLoop(deck, 2) },
  loopIn: { down: deck => loopPoint(deck, 'in') },
  loopOut: { down: deck => loopPoint(deck, 'out') },
  ...Object.fromEntries([...HOT_LETTERS].map(letter => [`hot${letter}`, { down: deck => hotCueDown(deck, letter), up: hotCueUp }])),
  killLow: { down: toggleKill('killLow') },
  killMid: { down: toggleKill('killMid') },
  killHi: { down: toggleKill('killHi') },
  xfadeA: { down: () => slideCrossfader(-1), up: stopCrossfader },
  xfadeB: { down: () => slideCrossfader(1), up: stopCrossfader },
  cutA: { down: () => setCrossfader(-1) },
  cutB: { down: () => setCrossfader(1) },
  autoFade: { down: toggleAutoFade },
  swapBass: { down: swapBass },
}

// Physical keys (their names are those of a QWERTY keyboard). Left hand for deck A, right hand for deck B:
// each finger finds the same function on both sides.
const DECK_KEYS = [
  ['play', 'PLAY / PAUSE', 'KeyD', 'KeyK'],
  ['cue', 'CUE', 'KeyS', 'KeyL'],
  ['sync', 'BEAT SYNC', 'KeyF', 'KeyJ'],
  ['pfl', 'Headphone CUE', 'KeyA', 'Semicolon'],
  ['bendDown', 'Pitch bend −', 'KeyQ', 'KeyO'],
  ['bendUp', 'Pitch bend +', 'KeyW', 'KeyP'],
  ['jumpBack', 'BEAT JUMP back', 'KeyE', 'KeyU'],
  ['jumpForward', 'BEAT JUMP forward', 'KeyR', 'KeyI'],
  ['loop4', '4 BEAT LOOP', 'KeyT', 'KeyY'],
  ['loop8', '8 BEAT LOOP', '⇧KeyT', '⇧KeyY'],
  ['loopExit', 'RELOOP / EXIT', 'KeyG', 'KeyH'],
  ['loopHalf', 'Loop length ½', 'KeyV', 'KeyN'],
  ['loopDouble', 'Loop length ×2', 'KeyB', 'KeyM'],
  ['loopIn', 'LOOP IN', '⇧KeyV', '⇧KeyN'],
  ['loopOut', 'LOOP OUT', '⇧KeyB', '⇧KeyM'],
  ['killLow', 'Cut LOW', 'KeyZ', 'Comma'],
  ['killMid', 'Cut MID', 'KeyX', 'Period'],
  ['killHi', 'Cut HI', 'KeyC', 'Slash'],
  ...'ABCD'.split('').map((pad, i) => [`hot${pad}`, `HOT CUE ${pad}`, `Digit${i + 1}`, `Digit${(i + 7) % 10}`]),
  ...'EFGH'.split('').map((pad, i) => [`hot${pad}`, `HOT CUE ${pad}`, `⇧Digit${i + 1}`, `⇧Digit${(i + 7) % 10}`]),
]
const MIXER_KEYS = [
  ['xfadeA', 'Crossfader towards A (hold)', 'ArrowLeft'],
  ['xfadeB', 'Crossfader towards B (hold)', 'ArrowRight'],
  ['cutA', 'Crossfader fully on A', '⇧ArrowLeft'],
  ['cutB', 'Crossfader fully on B', '⇧ArrowRight'],
  ['autoFade', 'AUTO crossfade', 'Digit5'],
  ['swapBass', 'BASS SWAP', 'Digit6'],
]

/** { action, name, codes: [deck A, deck B] or [code] } */
export const SHORTCUTS = [...DECK_KEYS, ...MIXER_KEYS].map(([action, name, ...codes]) =>
  ({ action, name, codes }))

const BY_CODE = Object.fromEntries(
  SHORTCUTS.flatMap(({ action, codes }) => codes.map((code, deck) => [code, { action, deck }])),
)

// ── Letters printed on the user's keyboard ────────────────────────────────────

const SYMBOLS = { ArrowLeft: '←', ArrowRight: '→', Semicolon: ';', Comma: ',', Period: '.', Slash: '/' }
let letters = {}
let listeners = []

function learn(found) {
  letters = { ...letters, ...found }
  listeners.forEach(listener => listener())
}

// Chrome and Edge know the layout. Elsewhere, the letters are corrected as the keys are used.
navigator.keyboard?.getLayoutMap?.().then(map => learn(Object.fromEntries(map))).catch(() => {})

/** Returns a function giving the letter to show for a physical key: KeyQ is "A" on an AZERTY keyboard. */
export function useKeyLetters() {
  const [, refresh] = useState(0)
  useEffect(() => {
    const listener = () => refresh(n => n + 1)
    listeners.push(listener)
    return () => { listeners = listeners.filter(l => l !== listener) }
  }, [])
  return shortcut => {
    const code = shortcut.replace('⇧', '')
    const letter = code.startsWith('Digit') ? code.slice(5) : letters[code] || SYMBOLS[code] || code.replace('Key', '')
    return (shortcut === code ? '' : '⇧') + letter.toUpperCase()
  }
}

// ── Listening ─────────────────────────────────────────────────────────────────

const isTyping = element => Boolean(element?.closest?.('input, textarea, select, [contenteditable="true"]'))

/** Turns the shortcuts on while the deck is on screen. Returns true while a field has the keyboard instead. */
export function useShortcuts(onHelp) {
  const [typing, setTyping] = useState(false)

  useEffect(() => {
    const held = new Map() // code → what to run on release

    const onKeyDown = e => {
      if (isTyping(e.target)) {
        if (e.key === 'Escape') e.target.blur()
        return
      }
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === '?') return onHelp()
      if (e.key.length === 1 && !e.shiftKey && e.code.startsWith('Key') && letters[e.code] !== e.key) learn({ [e.code]: e.key })
      const { action, deck } = BY_CODE[(e.shiftKey ? '⇧' : '') + e.code] || {}
      if (!action) return
      e.preventDefault()
      if (e.repeat || held.has(e.code)) return
      ACTIONS[action].down(deck)
      held.set(e.code, () => ACTIONS[action].up?.(deck))
    }
    const release = code => {
      held.get(code)?.()
      held.delete(code)
    }
    const onKeyUp = e => release(e.code)
    // A key released in another window never tells us: let go of everything
    const releaseAll = () => [...held.keys()].forEach(release)
    const onFocus = () => setTyping(isTyping(document.activeElement))
    const onBlur = () => setTyping(false)

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', releaseAll)
    document.addEventListener('focusin', onFocus)
    document.addEventListener('focusout', onBlur)
    return () => {
      releaseAll()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', releaseAll)
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('focusout', onBlur)
    }
  }, [onHelp])

  return typing
}
