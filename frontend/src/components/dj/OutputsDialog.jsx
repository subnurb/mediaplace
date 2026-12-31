import React, { useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { canChooseOutputs, listOutputs, MAX_OFFSET, setOutputs } from '../../dj/outputs'
import store from '../../store'
import { setDj } from '../../store/djSlice'
import { Pad } from './Control'

const MODES = [
  ['single', 'Speakers only', 'No headphones: CUE and previews are off.'],
  ['split', 'One output with a splitter cable', 'Headphones on the left channel, speakers on the right one. Both are in mono.'],
  ['two', 'Two outputs', 'Speakers on one output, headphones on another one. Both are in stereo.'],
]

export function OutputsDialog() {
  const { outputs, outputsOpen, outputsMessage } = useSelector(s => s.dj)
  const { mode, speakers, headphones, offset } = outputs
  const dialog = useRef(null)
  const [devices, setDevices] = useState([])
  const [problem, setProblem] = useState('')

  useEffect(() => {
    if (!outputsOpen) return dialog.current.close()
    if (!dialog.current.open) dialog.current.showModal()
    const refresh = () => listOutputs().then(setDevices).catch(() => {})
    refresh()
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refresh)
  }, [outputsOpen])

  const askAndList = async () => {
    setProblem('')
    try {
      setDevices(await listOutputs(true))
    } catch {
      setProblem('The browser did not give the permission. Allow the microphone for this site in the address bar, then try again.')
    }
  }
  const usual = devices.find(d => d.usual)?.id || ''
  useEffect(() => { // two outputs need two names: "the default one" could turn out to be the headphones
    if (mode === 'two' && !speakers && usual) setOutputs({ speakers: usual })
  }, [mode, speakers, usual])
  const close = () => store.dispatch(setDj({ outputsOpen: false }))

  return (
    <dialog ref={dialog} className="dj-help dj-outputs" aria-label="Outputs" onClose={close} onClick={e => e.target === dialog.current && close()}>
      <div>
        <h6>Outputs</h6>
        <fieldset>
          <legend className="visually-hidden">Speakers and headphones</legend>
          {MODES.map(([id, label, detail]) => {
            const impossible = id === 'two' && !canChooseOutputs
            return (
              <label key={id} className={impossible ? 'pending' : ''}>
                <input type="radio" name="dj-output-mode" checked={mode === id} disabled={impossible} onChange={() => setOutputs({ mode: id })} />
                <span><b>{label}</b><small>{impossible ? 'Only Chrome and Edge can send sound to two outputs.' : detail}</small></span>
              </label>
            )
          })}
        </fieldset>
        {canChooseOutputs && (devices.length ? (
          <div className="dj-devices">
            <label>Speakers
              <select value={speakers} onChange={e => setOutputs({ speakers: e.target.value })}>
                {(!speakers || mode !== 'two') && <option value="">{mode === 'two' ? 'Choose…' : 'Default output'}</option>}
                {devices.map(d => <option key={d.id} value={d.id} disabled={mode === 'two' && d.id === headphones}>{d.label}</option>)}
              </select>
            </label>
            {mode === 'two' && <>
            <label>Headphones
              <select value={headphones} onChange={e => setOutputs({ headphones: e.target.value })}>
                {!headphones && <option value="">Choose…</option>}
                {devices.map(d => <option key={d.id} value={d.id} disabled={d.id === speakers}>{d.label}</option>)}
              </select>
            </label>
            <label>Headphones delay
              <span>
                <input
                  type="number" min={-MAX_OFFSET} max={MAX_OFFSET} step="5" defaultValue={offset} key={offset}
                  onBlur={e => setOutputs({ offset: e.target.value })} onKeyDown={e => e.key === 'Enter' && setOutputs({ offset: e.target.value })}
                /> ms
              </span>
            </label>
            <p>
              Two outputs are never exactly on time, above all in Bluetooth. Play a track, press its headphone CUE and listen to both:
              raise the delay if the headphones are early, go below 0 if they are late.
            </p>
            </>}
          </div>
        ) : mode === 'two' && (
          <div className="dj-devices">
            <p>
              To show the names of your outputs, the browser asks for the <b>microphone</b> permission: it has no other one for this.
              MediaPlace does not listen or record. The microphone is closed at once.
            </p>
            <Pad name="Show my outputs" onClick={askAndList}>Show my outputs</Pad>
          </div>
        ))}
        {(problem || outputsMessage) && <p className="dj-message" role="alert">{problem || outputsMessage}</p>}
        <Pad name="Close" onClick={close}>Close</Pad>
      </div>
    </dialog>
  )
}
