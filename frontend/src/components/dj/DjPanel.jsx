import React, { memo, useCallback, useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import {
  changeMixer, gridToCue, loadTrack, masterDeck, matchFilters, previewPlayer, resetGrid, scaleGrid, shiftGrid, shiftGridHalfBeat, stopPreview, tapGrid, togglePlay,
  toggleAutoMix, togglePreview, toggleRecording,
} from '../../dj/engine'
import { camelot, camelotOf, compatible } from '../../dj/music'
import { SHORTCUTS, useKeyLetters, useShortcuts } from '../../dj/keyboard'
import store from '../../store'
import { setDj } from '../../store/djSlice'
import { holdProps, Pad } from './Control'
import { Deck, Time } from './Deck'
import { MixerSection } from './MixerSection'
import { OutputsDialog } from './OutputsDialog'
import { EnlargedWaveform, PhaseMeter } from './Waveform'
import './dj.css'

const DRAG_TYPE = 'application/x-mediaplace-track'
const ZOOMS = [2, 4, 8, 16, 32] // seconds

/** Makes a row of the library something a deck accepts. */
export const dragProps = track => ({
  draggable: Boolean(track.audio_source_id),
  onDragStart: e => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(track))
    e.dataTransfer.effectAllowed = 'copy'
  },
})

/** The A and B buttons of a library row, and the headphone preview. */
export function LoadButtons({ track }) {
  const missing = !track.audio_source_id
  const previewing = useSelector(s => !missing && s.dj.preview?.track.audio_source_id === track.audio_source_id)
  return (
    <div className="btn-group btn-group-sm" role="group" aria-label={`Load ${track.title}`}>
      {[0, 1].map(deck => (
        <button
          key={deck} type="button" className="btn btn-outline-secondary py-0 px-2 fw-semibold" disabled={missing}
          title={missing ? 'Not downloaded yet' : `Load on deck ${'AB'[deck]}`} aria-label={`Load on deck ${'AB'[deck]}`}
          onClick={() => loadTrack(deck, track)}
        >{'AB'[deck]}</button>
      ))}
      <button
        type="button" className={`btn btn-outline-secondary py-0 px-2 ${previewing ? 'active' : ''}`} disabled={missing} aria-pressed={previewing}
        title="TOUCH PREVIEW: listen in the headphones only" aria-label={`Preview ${track.title} in the headphones`} onClick={() => togglePreview(track)}
      >
        <i className="bi bi-headphones" aria-hidden="true" />
      </button>
    </div>
  )
}

/** Marks of a library row: on which deck it is loaded, and whether it was already played. */
export function TrackMarks({ track }) {
  const id = track.audio_source_id
  const loaded = useSelector(s => (id ? s.dj.decks.map((d, i) => (d.track?.audio_source_id === id ? 'AB'[i] : '')).join('') : ''))
  const played = useSelector(s => s.dj.played.includes(id))
  return (
    <>
      {[...loaded].map(letter => <span key={letter} className={`badge me-1 dj-loaded-${letter}`} title={`Loaded on deck ${letter}`}>{letter}</span>)}
      {played && <span className="badge me-1 text-bg-secondary" title="Already played in this session"><i className="bi bi-check2" aria-hidden="true" /> Played</span>}
    </>
  )
}

/** Key of a library row, in green when it goes with the MASTER deck. */
export function KeyBadge({ track }) {
  const goes = useSelector(s => {
    const deck = masterDeck(s.dj)
    return Boolean(deck) && compatible(camelot(track.key, track.mode), camelotOf(deck))
  })
  const color = goes ? 'success' : 'secondary'
  return (
    <span
      className={`badge bg-${color}-subtle text-${color} border border-${color}-subtle`} style={{ fontSize: '0.72rem' }}
      title={`${camelot(track.key, track.mode)}${goes ? ' goes with the MASTER deck' : ''}`}
    >{track.key}{track.mode === 'minor' ? 'm' : ''}</span>
  )
}

/** MATCH: only the tracks that mix with the MASTER deck, in tempo and in key. Follows the next MASTER track by itself. */
export function MatchButton({ on, onChange }) {
  const masterId = useSelector(s => masterDeck(s.dj)?.track.audio_source_id)
  const off = { match_bpm: '', match_keys: '' }
  useEffect(() => { if (on && masterId) onChange(matchFilters()) }, [masterId])
  return (
    <button
      type="button" className={`btn btn-sm ${on ? 'btn-success' : 'btn-outline-secondary'}`} aria-pressed={on} disabled={!on && !masterId}
      title={masterId || on ? 'MATCH: only the tracks that mix with the MASTER deck (±6 % in tempo, compatible key)' : 'Load a track on a deck first'}
      onClick={() => onChange(on ? off : matchFilters())}
    >
      <i className="bi bi-link-45deg me-1"></i>MATCH
    </button>
  )
}

function DropZone({ deck, className = '', children }) {
  const [over, setOver] = useState(false)
  const accepts = e => e.dataTransfer.types.includes(DRAG_TYPE)
  return (
    <div
      className={`${className} ${over ? 'dj-over' : ''}`}
      onDragOver={e => { if (accepts(e)) { e.preventDefault(); setOver(true) } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false) }}
      onDrop={e => {
        setOver(false)
        if (!accepts(e)) return
        e.preventDefault()
        loadTrack(deck, JSON.parse(e.dataTransfer.getData(DRAG_TYPE)))
      }}
    >
      {children}
    </div>
  )
}

function CurveSelect({ setting, name, options }) {
  const value = useSelector(s => s.dj.mixer[setting])
  return (
    <select
      className="dj-select" value={value} aria-label={`${name} curve`} title={`${name} curve`}
      onChange={e => { changeMixer({ [setting]: e.target.value }); e.target.blur() }}
    >
      {options.map(([id, label]) => <option key={id} value={id}>{name}: {label}</option>)}
    </select>
  )
}

/** The track being previewed: where it is, and how to stop it. The table may reload without cutting it. */
function Preview() {
  const { track, status, message } = useSelector(s => s.dj.preview)
  const slider = useRef(null)
  const held = useRef(false)
  useEffect(() => {
    const timer = setInterval(() => {
      if (!held.current) slider.current.value = previewPlayer.currentTime / (previewPlayer.duration || 1)
    }, 200)
    return () => clearInterval(timer)
  }, [])
  const release = e => {
    held.current = false
    e.target.blur() // the shortcuts come back
  }
  return (
    <div className="dj-preview" role="group" aria-label="TOUCH PREVIEW, headphones only">
      <i className="bi bi-headphones" aria-hidden="true" />
      <span title={track.title}>{message || (status === 'loading' ? 'Loading…' : track.title)}</span>
      <input
        ref={slider} type="range" min="0" max="1" step="0.001" defaultValue="0" aria-label="Position in the previewed track"
        onPointerDown={() => { held.current = true }} onPointerUp={release}
        onChange={e => { if (previewPlayer.duration) previewPlayer.currentTime = e.target.value * previewPlayer.duration }}
      />
      <Pad name="Stop the preview" onClick={stopPreview}><i className="bi bi-stop-fill" /></Pad>
    </div>
  )
}

function Rec() {
  const since = useSelector(s => s.dj.recordingSince)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!since) return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [since])
  const seconds = since ? Math.floor((Date.now() - since) / 1000) : 0
  return (
    <Pad name={since ? 'Stop recording and download the file' : 'REC: record the mix'} on={Boolean(since)} className="dj-rec" onClick={toggleRecording}>
      <i className={`bi bi-${since ? 'stop-circle' : 'record-circle'}`} /> {since ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : 'REC'}
    </Pad>
  )
}

function AutoMix() {
  const on = useSelector(s => s.dj.autoMix)
  return (
    <Pad name="AUTO MIX: plays on by itself, in the same mood, when nothing is loaded next" on={on} onClick={toggleAutoMix}>
      <i className="bi bi-infinity" /> AUTO MIX
    </Pad>
  )
}

function TopBar({ typing, onHelp }) {
  const { zoom, collapsed, outputs, outputsMessage } = useSelector(s => s.dj)
  const previewing = useSelector(s => Boolean(s.dj.preview))
  const isolator = useSelector(s => s.dj.mixer.isolator)
  const setZoom = step => store.dispatch(setDj({ zoom: ZOOMS[ZOOMS.indexOf(zoom) + step] ?? zoom }))
  return (
    <div className="dj-bar">
      {collapsed ? [0, 1].map(deck => <MiniDeck key={deck} deck={deck} />) : (
        <>
          <div className="dj-row" role="group" aria-label="Waveform zoom">
            <Pad name="Zoom out" onClick={() => setZoom(1)}><i className="bi bi-zoom-out" /></Pad>
            <Pad name="Zoom in" onClick={() => setZoom(-1)}><i className="bi bi-zoom-in" /></Pad>
          </div>
          <span className="dj-label">{zoom} s</span>
          <span className="dj-label">PHASE</span><PhaseMeter />
          <Pad name="EQ CURVE: isolator (full cut) or equalizer (−26 dB)" onClick={() => changeMixer({ isolator: !isolator })}>
            {isolator ? 'ISOLATOR' : 'EQ'}
          </Pad>
          <CurveSelect setting="faderCurve" name="CH FADER" options={[['top', 'late'], ['even', 'even'], ['bottom', 'early']]} />
          <CurveSelect setting="crossfaderCurve" name="CROSSFADER" options={[['cut', 'cut'], ['mid', 'mid'], ['smooth', 'smooth']]} />
          <Pad
            name={outputsMessage || 'Speaker and headphone outputs'} on={outputs.mode !== 'single'} className={outputsMessage ? 'alert-pad' : ''}
            onClick={() => store.dispatch(setDj({ outputsOpen: true }))}
          ><i className={`bi bi-${outputsMessage ? 'exclamation-triangle' : 'speaker'}`} /> OUTPUTS</Pad>
          <Rec />
        </>
      )}
      <AutoMix />
      {previewing && <Preview />}
      <span className={`dj-keys ${typing ? 'off' : ''}`} role="status">
        <i className="bi bi-keyboard" aria-hidden="true" /> {typing ? 'Typing: shortcuts off (Esc)' : 'Shortcuts on'}
      </span>
      <Pad name="Keyboard shortcuts (?)" onClick={onHelp}>?</Pad>
      <Pad
        name={collapsed ? 'Show the decks' : 'Hide the decks (the sound goes on)'} aria-expanded={!collapsed}
        onClick={() => store.dispatch(setDj({ collapsed: !collapsed }))}
      >
        <i className={`bi bi-chevron-${collapsed ? 'down' : 'up'}`} />
      </Pad>
    </div>
  )
}

function MiniDeck({ deck }) {
  const { track, playing, status } = useSelector(s => s.dj.decks[deck])
  return (
    <DropZone deck={deck} className={`dj-mini deck-${'ab'[deck]}`}>
      <span className="dj-letter" aria-hidden="true">{'AB'[deck]}</span>
      <Pad name={`PLAY / PAUSE, deck ${'AB'[deck]}`} on={playing} disabled={status !== 'ready'} onClick={() => togglePlay(deck)}>
        <i className={`bi bi-${playing ? 'pause' : 'play'}-fill`} />
      </Pad>
      <strong>{track?.title || 'No track'}</strong>
      <Time deck={deck} />
    </DropZone>
  )
}

/** Beat grid corrections, next to the waveform they move. */
function GridTools({ deck }) {
  const { status, grid } = useSelector(s => s.dj.decks[deck])
  const by = direction => e => shiftGrid(deck, direction * (e.shiftKey ? 0.01 : 0.001))
  const tools = [
    ['Grid 1 ms earlier (Shift: 10 ms)', '◂', by(-1)], ['Grid 1 ms later (Shift: 10 ms)', '▸', by(1)],
    ['Grid by half a beat', '½', () => shiftGridHalfBeat(deck)], ['First beat of the bar on the cue point', '|1', () => gridToCue(deck)],
    ['Grid tempo ×2', '×2', () => scaleGrid(deck, 2)], ['Grid tempo ÷2', '÷2', () => scaleGrid(deck, 0.5)],
    ['TAP the tempo while the track plays', 'TAP'], ['Grid RESET: as analysed', 'RST', () => resetGrid(deck)],
  ]
  return (
    <div className="dj-grid-tools" role="group" aria-label={`Beat grid of deck ${'AB'[deck]}`}>
      {tools.map(([name, label, act]) => (
        <Pad
          key={label} name={name} disabled={status !== 'ready' || (act && label !== 'RST' && !grid)}
          {...(act ? { onClick: act } : holdProps(() => tapGrid(deck), () => {}))}
        >{label}</Pad>
      ))}
    </div>
  )
}

function Help({ dialog }) {
  const letter = useKeyLetters()
  const rows = SHORTCUTS.filter(s => s.codes.length === 2)
  const keys = code => <kbd>{letter(code)}</kbd>
  return (
    <dialog ref={dialog} className="dj-help" aria-label="Keyboard shortcuts" onClick={e => e.target === dialog.current && dialog.current.close()}>
      <div>
        <h6>Keyboard shortcuts</h6>
        <p>Left hand for deck A, right hand for deck B.</p>
        <div className="dj-help-columns">
          <table>
            <thead><tr><th scope="col">Deck</th><th scope="col">A</th><th scope="col">B</th></tr></thead>
            <tbody>
              {rows.map(({ action, name, codes }) => (
                <tr key={action}><th scope="row">{name}</th><td>{keys(codes[0])}</td><td>{keys(codes[1])}</td></tr>
              ))}
            </tbody>
          </table>
          <table>
            <thead><tr><th scope="col">Mixer</th><th scope="col">Key</th></tr></thead>
            <tbody>
              {SHORTCUTS.filter(s => s.codes.length === 1).map(({ action, name, codes }) => (
                <tr key={action}><th scope="row">{name}</th><td>{keys(codes[0])}</td></tr>
              ))}
              <tr><th scope="row">This help</th><td><kbd>?</kbd></td></tr>
              <tr><th scope="row">Leave a text field</th><td><kbd>Esc</kbd></td></tr>
              <tr><th scope="row">Knob: fine setting</th><td><kbd>Shift</kbd> + drag</td></tr>
              <tr><th scope="row">Knob: back to default</th><td>double-click</td></tr>
            </tbody>
          </table>
        </div>
        <Pad name="Close" onClick={() => dialog.current.close()}>Close</Pad>
      </div>
    </dialog>
  )
}

/** The decks above the library. It takes no props, so the page can redraw as often as it likes around it. */
export const DjPanel = memo(function DjPanel() {
  const collapsed = useSelector(s => s.dj.collapsed)
  const dialog = useRef(null)
  const toggleHelp = useCallback(() => (dialog.current.open ? dialog.current.close() : dialog.current.showModal()), [])
  const typing = useShortcuts(toggleHelp)
  return (
    <div className={`dj ${collapsed ? 'collapsed' : ''}`} role="region" aria-label="DJ decks" data-bs-theme="dark">
      <TopBar typing={typing} onHelp={toggleHelp} />
      {!collapsed && (
        <>
          <div className="dj-waves">
            {[0, 1].map(deck => (
              <DropZone key={deck} deck={deck} className={`dj-wave deck-${'ab'[deck]}`}>
                <span className="dj-letter" aria-hidden="true">{'AB'[deck]}</span>
                <EnlargedWaveform deck={deck} />
                <GridTools deck={deck} />
              </DropZone>
            ))}
          </div>
          <div className="dj-main">
            <DropZone deck={0}><Deck deck={0} /></DropZone>
            <MixerSection />
            <DropZone deck={1}><Deck deck={1} /></DropZone>
          </div>
        </>
      )}
      <Help dialog={dialog} />
      <OutputsDialog />
    </div>
  )
})
