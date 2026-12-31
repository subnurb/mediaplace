import React from 'react'
import { useSelector } from 'react-redux'
import { BEAT_FX, COLOR_FX, EQ_BOOST, EQ_CUT, gainToDb, knobGain, TRIM_BOOST } from '../../dj/laws'
import {
  changeChannel, changeFx, changeMixer, live, setCrossfader, setFxType, stepFx, swapBass, tapFx, toggleAutoFade, toggleAutoGain, togglePfl,
} from '../../dj/engine'
import { beatsText } from '../../dj/music'
import { useKeyLetters, SHORTCUTS } from '../../dj/keyboard'
import store from '../../store'
import { setDj } from '../../store/djSlice'
import { Control, holdProps, Pad } from './Control'
import { useHints } from './Deck'
import { Meter } from './Waveform'

const dbText = gain => {
  const db = Math.round(gainToDb(gain))
  return db === -Infinity ? '−∞' : db > 0 ? `+${db}` : db < 0 ? `−${-db}` : '0'
}
const BANDS = [['hi', 'HI', 'killHi'], ['mid', 'MID', 'killMid'], ['low', 'LOW', 'killLow']]

function Strip({ channel }) {
  const letter = 'AB'[channel]
  const settings = useSelector(s => s.dj.mixer.channels[channel])
  const isolator = useSelector(s => s.dj.mixer.isolator)
  const autoGain = useSelector(s => s.dj.autoGain)
  const colorFx = useSelector(s => s.dj.mixer.colorFx)
  const hint = useHints(channel)
  const set = patch => changeChannel(channel, patch)
  return (
    <div className={`dj-strip deck-${'ab'[channel]}`} role="group" aria-label={`Channel ${letter}`}>
      <div className="dj-knobs">
        <Control name={`TRIM ${letter}`} value={settings.trim} text={dbText(knobGain(settings.trim, TRIM_BOOST))} onChange={trim => set({ trim })} />
        <Pad
          name={`TRIM. Automatic gain, both channels${autoGain ? `: ${gainToDb(settings.autoGain).toFixed(1)} dB on this track` : ''}`}
          on={autoGain} onClick={toggleAutoGain}
        >TRIM</Pad>
        {BANDS.map(([band, label, kill]) => (
          <React.Fragment key={band}>
            <Control
              name={`EQ ${label} ${letter}`} value={settings[band]}
              text={dbText(knobGain(settings[band], EQ_BOOST, isolator ? -Infinity : EQ_CUT))} onChange={v => set({ [band]: v })}
            />
            <Pad name={`Cut ${label}`} hint={hint(kill)} on={settings[kill]} className="kill" onClick={() => set({ [kill]: !settings[kill] })}>{label}</Pad>
          </React.Fragment>
        ))}
        <Control name={`SOUND COLOR FX ${letter}, ${COLOR_FX[colorFx]}`} value={settings.color} text={`${Math.round(settings.color * 100)}`.replace('-', '−')} onChange={color => set({ color })} />
        <span className="dj-label">COLOR</span>
      </div>
      <div className="dj-fader-column">
        <div className="dj-fader-row">
          <Meter name={`Level of channel ${letter}, before its fader`} read={() => [live.channelPeaks[channel]]} />
          <Control
            kind="vertical" name={`Channel fader ${letter}`} value={settings.fader} min={0} initial={1}
            text={`${Math.round(settings.fader * 100)}%`} onChange={fader => set({ fader })}
          />
        </div>
        <Pad name={`Headphone CUE ${letter}`} hint={hint('pfl')} className="dj-pfl" on={settings.pfl} onClick={() => togglePfl(channel)}><i className="bi bi-headphones" /></Pad>
      </div>
    </div>
  )
}

function Assign({ channel }) {
  const assign = useSelector(s => s.dj.mixer.channels[channel].assign)
  return (
    <div className="dj-segments" role="group" aria-label={`CROSSFADER ASSIGN of channel ${'AB'[channel]}`}>
      {['A', 'THRU', 'B'].map(side => (
        <Pad key={side} name={`Channel ${'AB'[channel]}: ${side}`} on={assign === side} onClick={() => changeChannel(channel, { assign: side })}>
          {side === 'THRU' ? 'T' : side}
        </Pad>
      ))}
    </div>
  )
}

function Crossfader() {
  const crossfader = useSelector(s => s.dj.mixer.crossfader)
  const percent = Math.round(Math.abs(crossfader) * 100)
  return (
    <div className="dj-crossfader">
      <Assign channel={0} />
      <Control
        kind="horizontal" name="Crossfader" value={crossfader} onChange={setCrossfader}
        text={percent ? `${percent}% towards ${crossfader < 0 ? 'A' : 'B'}` : 'centre'}
      />
      <Assign channel={1} />
    </div>
  )
}

/** What two hands would do at once on a real mixer. */
function OneHandHelpers() {
  const fading = useSelector(s => Boolean(s.dj.mixer.autofade))
  const fadeBeats = useSelector(s => s.dj.fadeBeats)
  const letter = useKeyLetters()
  const code = action => letter(SHORTCUTS.find(s => s.action === action).codes[0])
  return (
    <div className="dj-row dj-helpers">
      <div className="dj-auto">
        <Pad name="AUTO crossfade to the other side" hint={code('autoFade')} on={fading} onClick={toggleAutoFade}>AUTO</Pad>
        <select
          className="dj-select" aria-label="Length of the AUTO crossfade, in beats" title="Length of the AUTO crossfade, in beats"
          value={fadeBeats} onChange={e => { store.dispatch(setDj({ fadeBeats: Number(e.target.value) })); e.target.blur() }}
        >
          {[4, 8, 16, 32].map(beats => <option key={beats} value={beats}>{beats}</option>)}
        </select>
      </div>
      <Pad name="BASS SWAP: exchange the LOW settings of A and B" hint={code('swapBass')} onClick={swapBass}>BASS ⇄</Pad>
    </div>
  )
}

function BeatFx() {
  const fx = useSelector(s => s.dj.mixer.fx)
  const { name, values } = BEAT_FX[fx.type]
  const isSize = fx.type === 'reverb'
  const at = values.indexOf(fx.value)
  return (
    <fieldset className="dj-beat-fx" aria-label="BEAT FX">
      <div className="dj-row">
        <select className="dj-select" aria-label="BEAT FX" title="BEAT FX" value={fx.type} onChange={e => { setFxType(e.target.value); e.target.blur() }}>
          {Object.entries(BEAT_FX).map(([type, effect]) => <option key={type} value={type}>{effect.name}</option>)}
        </select>
        <Pad name={`BEAT FX ${name}, on / off`} className="dj-fx-on" on={fx.on} onClick={() => changeFx({ on: !fx.on })}>ON</Pad>
      </div>
      <div className="dj-row">
        <Pad name={isSize ? 'Less reverberation' : 'BEAT ◀: shorter'} disabled={at === 0} onClick={() => stepFx(-1)}>◀</Pad>
        <span className="dj-label dj-beats" role="status">{isSize ? `${Math.round(fx.value * 100)}%` : `${beatsText(fx.value)} beat${Math.abs(fx.value) > 1 ? 's' : ''}`}</span>
        <Pad name={isSize ? 'More reverberation' : 'BEAT ▶: longer'} disabled={at === values.length - 1} onClick={() => stepFx(1)}>▶</Pad>
        <Pad
          name={fx.bpm ? `${fx.bpm} BPM set by hand: one tap goes back to AUTO` : 'TAP: set the BPM of the effect by hand. AUTO: it follows the decks'}
          on={fx.bpm !== null} {...holdProps(tapFx, () => {})}
        >{fx.bpm ? Math.round(fx.bpm) : 'TAP'}</Pad>
      </div>
      <div className="dj-row dj-fx-last">
        <Control name="BEAT FX LEVEL / DEPTH" value={fx.depth} min={0} initial={0.5} text={String(Math.round(fx.depth * 100))} onChange={depth => changeFx({ depth })} />
        <div className="dj-fx-options">
          <div className="dj-row" role="group" aria-label="BEAT FX channel">
            {[[0, 'A'], [1, 'B'], ['master', 'MST']].map(([target, label]) => (
              <Pad key={label} name={`BEAT FX on ${target === 'master' ? 'the master' : `channel ${label}`}`} on={fx.target === target} onClick={() => changeFx({ target })}>{label}</Pad>
            ))}
          </div>
          <div className="dj-row" role="group" aria-label="BEAT FX frequencies">
            {[['low', 'LOW'], ['mid', 'MID'], ['hi', 'HI']].map(([band, label]) => (
              <Pad key={band} name={`BEAT FX on the ${label} band`} on={fx[band]} onClick={() => changeFx({ [band]: !fx[band] })}>{label}</Pad>
            ))}
          </div>
        </div>
      </div>
    </fieldset>
  )
}

function Centre() {
  const { master, cueMix, cueLevel, monoSplit, colorFx } = useSelector(s => s.dj.mixer)
  const cable = useSelector(s => s.dj.outputs.mode === 'split')
  return (
    <div className="dj-centre">
      <div className="dj-row dj-masters">
        <div>
          <Control name="MASTER LEVEL" value={master} min={0} initial={1} text={dbText(master ** 2)} onChange={v => changeMixer({ master: v })} />
          <span className="dj-label">MASTER</span>
        </div>
        <div>
          <Control
            name="HEADPHONES MIX, CUE to MASTER" value={cueMix} min={0} text={cueMix === 0 ? 'CUE' : cueMix === 1 ? 'MST' : `${Math.round(cueMix * 100)}%`}
            onChange={v => changeMixer({ cueMix: v })}
          />
          <span className="dj-label">MIX <i className="bi bi-headphones" aria-hidden="true" /></span>
        </div>
        <div>
          <Control name="HEADPHONES LEVEL" value={cueLevel} min={0} initial={0.7} text={dbText(cueLevel ** 2)} onChange={v => changeMixer({ cueLevel: v })} />
          <span className="dj-label">LEVEL <i className="bi bi-headphones" aria-hidden="true" /></span>
        </div>
      </div>
      <div className="dj-master-meter">
        <Meter horizontal name="Master level, left and right" read={() => live.masterPeaks} />
        <Clip />
      </div>
      <div className="dj-row">
        <Pad
          name={cable ? 'MONO SPLIT: always on with a splitter cable' : 'MONO SPLIT: CUE on the left ear, master on the right'}
          on={monoSplit || cable} disabled={cable} onClick={() => changeMixer({ monoSplit: !monoSplit })}
        >SPLIT <i className="bi bi-headphones" /></Pad>
        <select
          className="dj-select" aria-label="SOUND COLOR FX, for the COLOR knobs" title="SOUND COLOR FX, for the COLOR knobs" value={colorFx}
          onChange={e => { changeMixer({ colorFx: e.target.value }); e.target.blur() }}
        >
          {Object.entries(COLOR_FX).map(([type, name]) => <option key={type} value={type}>{name}</option>)}
        </select>
      </div>
      <BeatFx />
      <OneHandHelpers />
    </div>
  )
}

/** Lit for a second when the mix goes over full scale. The limiter still keeps the output clean. */
function Clip() {
  const ref = React.useRef(null)
  React.useEffect(() => {
    let frame
    const loop = () => {
      ref.current.classList.toggle('on', live.clip)
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  }, [])
  return <span ref={ref} className="dj-clip" title="The mix is too loud: the limiter is holding it. Lower TRIM or MASTER">CLIP</span>
}

export function MixerSection() {
  return (
    <section className="dj-mixer" aria-label="Mixer">
      <Strip channel={0} />
      <Centre />
      <Strip channel={1} />
      <Crossfader />
    </section>
  )
}
