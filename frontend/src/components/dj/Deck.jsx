import React, { useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import {
  adjustLoop, beatJump, beatLoop, bpmOf, callMemory, changeDeck, cueDown, cueUp, cycleTempoRange, deleteMemory, editHotCue, heardPosition, hotCueDown, hotCueUp,
  instantDoubles, keySync, loopPoint, moveLoop, pushJog, saveMemory, scaleLoop, releaseJog, seek, setBpm,
  setKeyShift, setMaster, setQuantum, setTempo, slipReverse, speedOf, toggleLoop, togglePlay, toggleReverse, toggleSlip, toggleSync,
  toggleTempoReset, toSeconds, touchJog, turnJog,
} from '../../dj/engine'
import { COLORS, colorOf } from '../../dj/cues'
import { useKeyLetters, SHORTCUTS } from '../../dj/keyboard'
import { camelotOf, formatTime, rangeLabel, shiftedKey, TEMPO_RANGES } from '../../dj/music'
import store from '../../store'
import { setDj } from '../../store/djSlice'
import { Control, holdProps, Pad } from './Control'
import { OverallWaveform } from './Waveform'

const ALERT_SECONDS = 30
const signed = (v, digits) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}`
const RECORD_TURN = 1.8 // seconds: 33⅓ rpm

/** Returns the letter of an action's shortcut on this deck. */
export function useHints(deck) {
  const letter = useKeyLetters()
  return action => letter(SHORTCUTS.find(s => s.action === action).codes[deck])
}

/** Elapsed or remaining time, written straight into the page: React does not need to run 60 times a second. */
export function Time({ deck }) {
  const { duration, status } = useSelector(s => s.dj.decks[deck])
  const showElapsed = useSelector(s => s.dj.showElapsed)
  const ref = useRef(null)
  useEffect(() => {
    let frame
    const loop = () => {
      const position = toSeconds(heardPosition(deck))
      const remaining = duration - position
      ref.current.textContent = status !== 'ready' ? '–:––' : showElapsed ? formatTime(position) : `−${formatTime(remaining)}`
      ref.current.parentElement.classList.toggle('ending', status === 'ready' && remaining < ALERT_SECONDS)
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  }, [deck, duration, status, showElapsed])
  return (
    <button
      type="button"
      className="dj-time"
      onClick={() => store.dispatch(setDj({ showElapsed: !showElapsed }))}
      title="Switch between elapsed and remaining time"
      aria-label={showElapsed ? 'Elapsed time' : 'Remaining time'}
    >
      <small>{showElapsed ? 'TIME' : 'REMAIN'}</small>
      <span ref={ref} />
    </button>
  )
}

/** Current BPM, which can be typed over. */
function Bpm({ deck }) {
  const state = useSelector(s => s.dj.decks[deck])
  const [draft, setDraft] = useState(null)
  const original = bpmOf(state)
  const library = state.track?.bpm
  const current = original ? (original * speedOf(state)).toFixed(1) : ''
  const commit = () => {
    if (draft !== null && draft !== current) setBpm(deck, parseFloat(draft.replace(',', '.')))
    setDraft(null)
  }
  return (
    <div className="dj-bpm">
      <input
        value={draft ?? current}
        placeholder="–––"
        inputMode="decimal"
        disabled={!original}
        aria-label={`BPM of deck ${'AB'[deck]}`}
        title="Type a BPM and press Enter"
        onFocus={e => { setDraft(current); e.target.select() }}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') e.target.blur()
          if (e.key === 'Escape') setDraft(null)
        }}
      />
      <small title={library && original && Math.abs(library - original) > 0.5 ? `The library says ${library}: the beats of the track say otherwise` : undefined}>
        {original ? `BPM · ${original.toFixed(1)}` : 'BPM'}
      </small>
    </div>
  )
}

function TrackInfo({ deck }) {
  const state = useSelector(s => s.dj.decks[deck])
  const { track, status, message, keyShift } = state
  const genres = track?.styles?.map(([genre, sub]) => (sub ? `${genre} / ${sub}` : genre)).join(', ')
  const key = track?.key ? shiftedKey(track.key, keyShift) + (track.mode === 'minor' ? 'm' : '') : ''
  return (
    <div className="dj-info">
      <span className="dj-letter" aria-hidden="true">{'AB'[deck]}</span>
      {track?.artwork_url
        ? <img src={track.artwork_url} alt="" width="34" height="34" />
        : <span className="dj-artwork"><i className="bi bi-music-note" aria-hidden="true" /></span>}
      <div className="dj-names">
        <strong title={track?.title}>{track?.title || 'No track'}</strong>
        {message ? <span className="dj-message" role="alert" title={message}>{message}</span> : (
          <>
            <span>{status === 'loading' ? 'Loading…' : track ? track.artist : `Drop a track here, or press ${'AB'[deck]} in the list`}</span>
            <span className="dj-genres" title={genres}>{genres}</span>
          </>
        )}
      </div>
      <div className={`dj-key ${keyShift ? 'shifted' : ''}`} title={`Key and Camelot code${keyShift ? `, shifted by ${keyShift} semitones` : ''}`}>
        <b>{key || '––'}</b>
        <small>{camelotOf(state) || 'KEY'}</small>
      </div>
      <Bpm deck={deck} />
      <Time deck={deck} />
    </div>
  )
}

function Tempo({ deck }) {
  const { tempo, range, tempoReset, masterTempo } = useSelector(s => s.dj.decks[deck])
  const step = TEMPO_RANGES.find(([r]) => r === range)[1]
  const shown = tempoReset ? 0 : tempo
  return (
    <div className="dj-tempo-column">
      <Pad name="Tempo range" onClick={() => cycleTempoRange(deck)}>{rangeLabel(range)}</Pad>
      <Control
        kind="tempo" name={`TEMPO of deck ${'AB'[deck]}`} value={tempo} min={-range} max={range} step={step}
        text={`${signed(tempo, 2)}%`} onChange={v => setTempo(deck, v)}
      />
      <output className="dj-percent" aria-label="Tempo">{signed(shown, Math.abs(shown) < 100 ? 2 : 0)}%</output>
      <Pad name="TEMPO RESET: original speed" on={tempoReset} onClick={() => toggleTempoReset(deck)}>RESET</Pad>
      <Pad name="MASTER TEMPO: the key stays the same at any speed" on={masterTempo} onClick={() => changeDeck(deck, { masterTempo: !masterTempo })}>MT</Pad>
    </div>
  )
}

/**
 * The platter. VINYL mode: the top scratches, the edge bends the pitch. CDJ mode: everything bends the pitch.
 * On a paused deck the edge searches finely. In IN ADJUST and OUT ADJUST the whole platter moves the loop point.
 */
function Platter({ deck, disabled, playing, vinyl, adjusting, children }) {
  const ref = useRef(null)
  const grip = useRef(null) // { angle, scratching, at }

  const angleOf = e => {
    const box = ref.current.getBoundingClientRect()
    const x = e.clientX - box.left - box.width / 2
    const y = e.clientY - box.top - box.height / 2
    return { angle: Math.atan2(y, x), edge: Math.hypot(x, y) > box.width * 0.38 }
  }
  /** `seconds` of record: the edge of a playing deck bends the pitch, a paused deck moves ten times slower than the hand. */
  const bendOrSearch = seconds => {
    if (adjusting) return adjustLoop(deck, seconds / 10)
    if (playing) return pushJog(deck, seconds)
    const at = (grip.current?.at ?? toSeconds(heardPosition(deck))) + seconds / 10
    if (grip.current) grip.current.at = at
    seek(deck, at)
  }

  useEffect(() => { // not a React handler: the page must not scroll along
    const onWheel = e => {
      e.preventDefault()
      if (!disabled) bendOrSearch(-e.deltaY / 1000)
    }
    const element = ref.current
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  })

  const release = () => {
    if (grip.current?.scratching) releaseJog(deck)
    grip.current = null
  }
  useEffect(() => release, [deck])

  return (
    <div
      ref={ref} className={`dj-jog ${playing ? 'playing' : ''} ${vinyl ? 'vinyl' : ''}`}
      role="slider" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined}
      aria-label={`Jog wheel, deck ${'AB'[deck]}`} aria-valuenow={0} aria-valuetext={playing ? 'Pitch bend with the arrows' : 'Fine search with the arrows'}
      title={vinyl ? 'Top: scratch. Edge or mouse wheel: pitch bend, or fine search when paused' : 'Pitch bend, or fine search when paused'}
      onPointerDown={e => {
        if (disabled || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        const { angle, edge } = angleOf(e)
        grip.current = { angle, scratching: vinyl && !edge && !adjusting, at: toSeconds(heardPosition(deck)) }
        if (grip.current.scratching) touchJog(deck)
      }}
      onPointerMove={e => {
        if (!grip.current) return
        const { angle } = angleOf(e)
        const turned = Math.atan2(Math.sin(angle - grip.current.angle), Math.cos(angle - grip.current.angle))
        grip.current.angle = angle
        const seconds = (turned / (2 * Math.PI)) * RECORD_TURN
        if (grip.current.scratching) turnJog(deck, seconds)
        else bendOrSearch(seconds)
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onKeyDown={e => {
        const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
        if (disabled || !direction) return
        e.preventDefault()
        bendOrSearch(direction * (e.shiftKey ? 0.01 : 0.1))
      }}
    >
      {children}
    </div>
  )
}

const vinylSpeed = seconds => (seconds ? `${seconds.toFixed(1)}s` : '0')

function Jog({ deck }) {
  const letter = 'AB'[deck]
  const { playing, status, tempo, tempoReset, sampling, vinyl, stopTime, startTime, adjusting, slip, reverse } = useSelector(s => s.dj.decks[deck])
  const ready = status === 'ready'
  const hint = useHints(deck)
  const marker = useRef(null)
  useEffect(() => {
    let frame
    const loop = () => {
      marker.current.style.transform = `rotate(${((toSeconds(heardPosition(deck)) / RECORD_TURN) % 1) * 360}deg)`
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  }, [deck])
  return (
    <div className="dj-jog-column">
      <div className="dj-jog-row">
        <Platter deck={deck} disabled={!ready} playing={playing} vinyl={vinyl} adjusting={adjusting}>
          <span ref={marker} className="dj-jog-marker" />
          <span className="dj-jog-centre">{signed(tempoReset ? 0 : tempo, 1)}%</span>
        </Platter>
        <div className="dj-jog-side">
          <Pad name="Jog mode: VINYL (the top scratches) or CDJ (pitch bend only)" on={vinyl} onClick={() => changeDeck(deck, { vinyl: !vinyl })}>
            {vinyl ? 'VINYL' : 'CDJ'}
          </Pad>
          <Control
            name="VINYL SPEED: time to stop" value={stopTime} min={0} max={3} step={0.1} text={vinylSpeed(stopTime)}
            onChange={v => changeDeck(deck, { stopTime: v })}
          ><small>STOP</small></Control>
          <Control
            name="VINYL SPEED: time to start again" value={startTime} min={0} max={3} step={0.1} text={vinylSpeed(startTime)}
            onChange={v => changeDeck(deck, { startTime: v })}
          ><small>START</small></Control>
        </div>
      </div>
      <div className="dj-row dj-transport">
        <button
          type="button" className={`dj-round dj-cue ${ready && !playing ? 'on' : ''} ${sampling ? 'held' : ''}`}
          disabled={!ready} aria-label={`CUE, deck ${letter}`} title={`CUE (${hint('cue')}): sets the cue point, or goes back to it. Hold to listen`}
          {...holdProps(() => cueDown(deck), () => cueUp(deck))}
        >
          CUE<kbd aria-hidden="true">{hint('cue')}</kbd>
        </button>
        <button
          type="button" className={`dj-round dj-play ${playing ? 'on' : ''}`}
          disabled={!ready} aria-label={`PLAY / PAUSE, deck ${letter}`} aria-pressed={playing} title={`PLAY / PAUSE (${hint('play')})`}
          onClick={() => togglePlay(deck)}
        >
          <i className="bi bi-play-fill" aria-hidden="true" /><i className="bi bi-pause-fill" aria-hidden="true" />
          <kbd aria-hidden="true">{hint('play')}</kbd>
        </button>
      </div>
      <div className="dj-row dj-directions">
        <Pad name="SLIP: the track goes on silently behind a scratch, a loop, a hot cue, a pause or REVERSE" on={slip} onClick={() => toggleSlip(deck)}>SLIP</Pad>
        <Pad name="SLIP REVERSE: backwards while held" disabled={!ready} {...holdProps(() => slipReverse(deck, true), () => slipReverse(deck, false))}>SLIP REV</Pad>
        <Pad name="REVERSE" on={reverse} disabled={!ready} onClick={() => toggleReverse(deck)}>REV</Pad>
      </div>
    </div>
  )
}

/** Name, color and removal of a hot cue. */
function HotCueEditor({ deck, letter, onClose }) {
  const cue = useSelector(s => s.dj.decks[deck].hotCues[letter])
  const dialog = useRef(null)
  useEffect(() => dialog.current.showModal(), [])
  useEffect(() => { if (!cue) onClose() }, [cue])
  if (!cue) return null
  return (
    <dialog ref={dialog} className="dj-help dj-hot-editor" aria-label={`HOT CUE ${letter}`} onClose={onClose} onClick={e => e.target === dialog.current && onClose()}>
      <form method="dialog">
        <h6>HOT CUE {letter} · {formatTime(cue.at)}</h6>
        <label>Name <input autoFocus maxLength={24} value={cue.name || ''} onChange={e => editHotCue(deck, letter, { name: e.target.value })} /></label>
        <div className="dj-row" role="group" aria-label="Color">
          {COLORS.map((color, i) => (
            <button
              key={color} type="button" className="dj-color" style={{ background: color }} aria-label={`Color ${i + 1}`}
              aria-pressed={colorOf(letter, cue) === color} onClick={() => editHotCue(deck, letter, { color })}
            />
          ))}
        </div>
        <div className="dj-row">
          <Pad name={`Delete HOT CUE ${letter}`} className="kill" onClick={() => editHotCue(deck, letter, null)}>Delete</Pad>
          <button type="submit" className="dj-pad"><span>Close</span></button>
        </div>
      </form>
    </dialog>
  )
}

function HotCues({ deck }) {
  const hint = useHints(deck)
  const { hotCues, status } = useSelector(s => s.dj.decks[deck])
  const [editMode, setEditMode] = useState(false)
  const [editing, setEditing] = useState(null)
  const pad = letter => {
    const cue = hotCues[letter]
    const edit = () => cue && setEditing(letter)
    return (
      <Pad
        key={letter} disabled={status !== 'ready'} hint={hint(`hot${letter}`)} style={{ '--pad': colorOf(letter, cue) }} className={cue ? 'set' : ''}
        name={cue ? `HOT ${cue.out ? 'LOOP' : 'CUE'} ${letter}${cue.name ? `, ${cue.name}` : ''}, ${formatTime(cue.at)}. Right click: edit` : `HOT CUE ${letter}, empty: press to set`}
        onContextMenu={e => { e.preventDefault(); edit() }}
        {...(editMode ? { onClick: edit } : holdProps(() => hotCueDown(deck, letter), () => hotCueUp(deck)))}
      >{letter}{cue && <small>{cue.out && '↻'}{cue.name || formatTime(cue.at).split('.')[0]}</small>}</Pad>
    )
  }
  return (
    <>
      <div className="dj-row dj-hot" role="group" aria-label="HOT CUES A to D">{[...'ABCD'].map(pad)}</div>
      <div className="dj-row dj-hot" role="group" aria-label="HOT CUES E to H">
        {[...'EFGH'].map(pad)}
        <Pad name="Edit the hot cues: then press one to name, color or delete it" on={editMode} className="dj-edit" onClick={() => setEditMode(!editMode)}>
          <i className="bi bi-pencil" />
        </Pad>
      </div>
      {editing && <HotCueEditor deck={deck} letter={editing} onClose={() => { setEditing(null); setEditMode(false) }} />}
    </>
  )
}

/** Hot cues, memory cues, loops, beat jump, sync and key: one row each. */
function Pads({ deck }) {
  const hint = useHints(deck)
  const {
    status, sync, locked, quantize, keyShift, loop, adjusting, memory, called, gate, jump,
  } = useSelector(s => s.dj.decks[deck])
  const isMaster = useSelector(s => s.dj.master === deck)
  const quantum = useSelector(s => s.dj.quantum)
  const ready = status === 'ready'
  const pad = (action, name, label, press, on) => (
    <Pad name={name} hint={action && hint(action)} on={on} disabled={!ready} onClick={press}>{label}</Pad>
  )
  // IN ADJUST and OUT ADJUST: the arrows move the point instead of the loop
  const nudge = direction => e => (adjusting ? adjustLoop(deck, direction * (e.shiftKey ? 0.01 : 0.001)) : moveLoop(deck, direction, e.shiftKey))
  const nudged = adjusting ? `LOOP ${adjusting.toUpperCase()} by 1 ms (Shift: 10 ms)` : 'Loop by one beat (Shift: by its length)'
  return (
    <div className="dj-pads">
      <HotCues deck={deck} />
      <div className="dj-row" role="group" aria-label="Memory cues">
        {pad(null, 'MEMORY: keep the cue point, or the playing loop', 'MEM', () => saveMemory(deck))}
        {pad(null, 'CUE/LOOP CALL, previous', '◀', () => callMemory(deck, -1))}
        <span className="dj-label" aria-label="Memory cues">{called ? memory.findIndex(p => p.at === called.at) + 1 || '–' : '–'}/{memory.length}</span>
        {pad(null, 'CUE/LOOP CALL, next', '▶', () => callMemory(deck, 1))}
        {pad(null, 'DELETE the memory cue called last', 'DEL', () => deleteMemory(deck))}
        <Pad name="GATE CUE: hot cues play only while held" on={gate} onClick={() => changeDeck(deck, { gate: !gate })}>GATE</Pad>
      </div>
      <div className="dj-row" role="group" aria-label="Loop">
        {pad('loopIn', loop?.active ? 'IN ADJUST: move the start of the loop with the jog wheel' : 'LOOP IN', 'IN', () => loopPoint(deck, 'in'), adjusting === 'in')}
        {pad('loopOut', loop?.active ? 'OUT ADJUST: move the end of the loop with the jog wheel' : 'LOOP OUT', 'OUT', () => loopPoint(deck, 'out'), adjusting === 'out')}
        {pad('loopExit', 'RELOOP / EXIT', loop?.out && !loop.active ? 'RELOOP' : 'EXIT', () => toggleLoop(deck), Boolean(loop?.active))}
        {pad(null, `Back: ${nudged}`, '◀', nudge(-1))}
        {pad(null, `Forward: ${nudged}`, '▶', nudge(1))}
      </div>
      <div className="dj-row" role="group" aria-label="Loop length">
        {pad('loop4', '4 BEAT LOOP', '4 BEAT', () => beatLoop(deck, 4))}
        {pad('loop8', '8 BEAT LOOP', '8 BEAT', () => beatLoop(deck, 8))}
        {pad('loopHalf', 'Halve the loop', '½X', () => scaleLoop(deck, 0.5))}
        {pad('loopDouble', 'Double the loop', '2X', () => scaleLoop(deck, 2))}
      </div>
      <div className="dj-row" role="group" aria-label="BEAT JUMP and QUANTIZE">
        {pad('jumpBack', `BEAT JUMP ${jump} back`, '◀', () => beatJump(deck, -1))}
        <select
          className="dj-select" aria-label="BEAT JUMP length, in beats" title="BEAT JUMP length, in beats" value={jump}
          onChange={e => { changeDeck(deck, { jump: Number(e.target.value) }); e.target.blur() }}
        >
          {[0.5, 1, 2, 4, 8, 16, 32, 64].map(beats => <option key={beats} value={beats}>JUMP {beats === 0.5 ? '½' : beats}</option>)}
        </select>
        {pad('jumpForward', `BEAT JUMP ${jump} forward`, '▶', () => beatJump(deck, 1))}
        <Pad name="QUANTIZE: cues, loops and jumps land on the beat" on={quantize} onClick={() => changeDeck(deck, { quantize: !quantize })}>QTZ</Pad>
        <select
          className="dj-select dj-quantum" aria-label="QUANTIZE beat value" title="QUANTIZE beat value, for both decks" value={quantum}
          onChange={e => { setQuantum(Number(e.target.value)); e.target.blur() }}
        >
          {[[1, '1'], [1 / 2, '1/2'], [1 / 4, '1/4'], [1 / 8, '1/8']].map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </div>
      <div className="dj-row" role="group" aria-label="Sync">
        <Pad
          name={locked ? 'BEAT SYNC' : 'BPM SYNC: moved by hand, press to bring the beats back together'} hint={hint('sync')}
          on={sync} className={sync && !locked ? 'half' : ''} onClick={() => toggleSync(deck)}
        >{sync && !locked ? 'BPM' : 'SYNC'}</Pad>
        <Pad name="MASTER: the other deck follows this one" on={isMaster} onClick={() => setMaster(deck)}>MASTER</Pad>
        <Pad name="INSTANT DOUBLES: the track of the other deck, at the same point" onClick={() => instantDoubles(deck)}>DOUBLES</Pad>
      </div>
      <div className="dj-row" role="group" aria-label="Key">
        <Pad name="KEY SYNC: smallest shift to go with the other deck" on={keyShift !== 0} onClick={() => keySync(deck)}>KEY SYNC</Pad>
        <Pad name="KEY SHIFT down one semitone" onClick={() => setKeyShift(deck, keyShift - 1)}>−</Pad>
        <Pad name="KEY SHIFT RESET" onClick={() => setKeyShift(deck, 0)}>{signed(keyShift, 0)}</Pad>
        <Pad name="KEY SHIFT up one semitone" onClick={() => setKeyShift(deck, keyShift + 1)}>+</Pad>
      </div>
    </div>
  )
}

export function Deck({ deck }) {
  return (
    <section className={`dj-deck deck-${'ab'[deck]}`} aria-label={`Deck ${'AB'[deck]}`}>
      <TrackInfo deck={deck} />
      <OverallWaveform deck={deck} />
      <div className="dj-deck-controls">
        <Jog deck={deck} />
        <Pads deck={deck} />
        <Tempo deck={deck} />
      </div>
    </section>
  )
}
