import React, { useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import { COLUMNS_PER_SECOND } from '../../dj/analysis'
import { heardPosition, live, seek, toSeconds, touchCue, waveforms } from '../../dj/engine'
import { colorOf } from '../../dj/cues'
import { beatAt, wrapPhase } from '../../dj/grid'
import { clamp } from '../../dj/laws'
import store from '../../store'

// Same colours as the 3-band waveform of a CDJ: lows behind, highs in front
const BANDS = [['#2b63ff', 1], ['#ff9d2e', 0.8], ['#f4f6fb', 0.55]]
const PLAYHEAD = '#ff3b4e'
const CUE = '#ffb000'
const BAR = '#ff3b4e'
const BEAT = '#c9d1dc'
const TOUCH_CUE = '#35d07f'
const MEMORY = '#ff3b4e'
const GHOST = '#ffffff'
const TILE = 1024

/** Runs `draw(context, width, height)` at every frame, in device pixels. */
export function useCanvas(draw) {
  const ref = useRef(null)
  const latest = useRef(draw)
  latest.current = draw
  useEffect(() => {
    const canvas = ref.current
    const context = canvas.getContext('2d')
    let frame
    const loop = () => {
      const scale = window.devicePixelRatio || 1
      const width = Math.round(canvas.clientWidth * scale)
      const height = Math.round(canvas.clientHeight * scale)
      if (width && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width
        canvas.height = height
      }
      if (width) latest.current(context, width, height, scale)
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  }, [])
  return ref
}

/** Draws `width` columns of pixels, each `perPixel` columns of waveform wide, starting at pixel `first`. */
function drawBars(context, bands, first, width, height, perPixel) {
  bands.forEach((band, b) => {
    const [color, scale] = BANDS[b]
    context.fillStyle = color
    for (let x = 0; x < width; x++) {
      const from = Math.floor((first + x) * perPixel)
      if (from >= band.length) break
      const to = Math.min(band.length, Math.max(from + 1, Math.floor((first + x + 1) * perPixel)))
      let peak = 0
      let sum = 0
      for (let i = from; i < to; i++) {
        peak = Math.max(peak, band[i])
        sum += band[i]
      }
      // Over a whole track every pixel holds a kick: the average shows the breaks, the peak would not
      const level = perPixel > 8 ? (sum / (to - from)) * 1.6 : peak
      const h = Math.min(1, (level / 255) * scale) * height
      if (h) context.fillRect(x, (height - h) / 2, 1, h)
    }
  })
}

function newCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

/** Loop, memory cues, hot cues and SLIP position. `toX` gives the pixel of a time in seconds. */
function drawMarks(context, { loop, memory, hotCues }, deck, toX, width, height, scale, letters) {
  const seen = x => x > -20 * scale && x < width + 20 * scale
  if (loop?.out) {
    const from = toX(toSeconds(loop.in))
    const to = toX(toSeconds(loop.out))
    context.fillStyle = loop.active ? 'rgba(255, 157, 46, 0.3)' : 'rgba(200, 210, 225, 0.14)'
    context.fillRect(from, 0, to - from, height)
    context.fillStyle = loop.active ? '#ff9d2e' : '#8d97a6'
    context.fillRect(from, 0, scale, height)
    context.fillRect(to - scale, 0, scale, height)
  }
  context.fillStyle = MEMORY
  for (const { at } of memory) {
    const x = toX(at)
    if (!seen(x)) continue
    context.beginPath()
    context.moveTo(x - 4 * scale, 0)
    context.lineTo(x + 4 * scale, 0)
    context.lineTo(x, 6 * scale)
    context.fill()
  }
  context.font = `700 ${9 * scale}px system-ui, sans-serif`
  context.textBaseline = 'top'
  for (const [letter, cue] of Object.entries(hotCues)) {
    const x = toX(cue.at)
    if (!seen(x)) continue
    context.fillStyle = colorOf(letter, cue)
    context.fillRect(x - scale / 2, 0, 1.5 * scale, height)
    if (!letters) continue
    const label = cue.name ? `${letter} ${cue.name}` : letter
    context.fillRect(x, 0, context.measureText(label).width + 6 * scale, 11 * scale)
    context.fillStyle = '#0f1115'
    context.fillText(label, x + 3 * scale, scale)
  }
  const ghost = live.decks[deck]?.ghost
  if (ghost === null || ghost === undefined) return
  context.fillStyle = GHOST
  context.fillRect(toX(toSeconds(ghost)) - scale, 0, 2 * scale, height)
}

/** Enlarged waveform: scrolls under a fixed playhead. Its scale follows the tempo, so equal BPMs line up on A and B. */
export function EnlargedWaveform({ deck }) {
  const zoom = useSelector(s => s.dj.zoom)
  const state = useSelector(s => s.dj.decks[deck])
  const { cue, grid, status, playing } = state
  const paused = status === 'ready' && !playing
  const tiles = useRef({ key: '', byIndex: new Map() })
  const drag = useRef(null)
  const scaleRef = useRef(1) // CSS pixels per second of track

  const canvas = useCanvas((context, width, height, scale) => {
    const bands = waveforms[deck]
    context.fillStyle = '#0b0d11'
    context.fillRect(0, 0, width, height)
    if (bands) {
      const perSecond = width / zoom // pixels per second of track, at normal speed
      const stretch = 1 / Math.max(0.25, Math.abs(live.decks[deck]?.base ?? 1))
      scaleRef.current = (perSecond * stretch) / scale
      const position = toSeconds(heardPosition(deck))
      const left = width / 2 - position * perSecond * stretch
      const cache = tiles.current
      const key = `${perSecond}/${height}`
      if (cache.key !== key || cache.bands !== bands) tiles.current = { key, bands, byIndex: new Map() }
      const { byIndex } = tiles.current
      const step = TILE * stretch
      for (let i = Math.max(0, Math.floor(-left / step)); left + i * step < width; i++) {
        if (i * TILE * COLUMNS_PER_SECOND / perSecond > bands[0].length) break
        if (!byIndex.has(i)) {
          if (byIndex.size > 12) byIndex.delete(byIndex.keys().next().value)
          const tile = newCanvas(TILE, height)
          drawBars(tile.getContext('2d'), bands, i * TILE, TILE, height, COLUMNS_PER_SECOND / perSecond)
          byIndex.set(i, tile)
        }
        context.drawImage(byIndex.get(i), left + i * step, 0, step, height)
      }
      if (grid) {
        const beat = (60 / grid.bpm) * perSecond * stretch
        const origin = left + grid.first * perSecond * stretch
        const end = Math.min(width, left + bands[0].length / COLUMNS_PER_SECOND * perSecond * stretch)
        for (let b = Math.ceil((Math.max(0, left) - origin) / beat); origin + b * beat < end; b++) {
          const first = b % 4 === 0
          if (!first && beat < 6 * scale) continue
          const size = (first ? 9 : 5) * scale
          context.fillStyle = first ? BAR : BEAT
          context.fillRect(origin + b * beat - scale / 2, 0, scale, size)
          context.fillRect(origin + b * beat - scale / 2, height - size, scale, size)
          context.globalAlpha = 0.22
          context.fillRect(origin + b * beat - scale / 2, 0, scale, height)
          context.globalAlpha = 1
        }
      }
      drawMarks(context, state, deck, seconds => left + seconds * perSecond * stretch, width, height, scale, true)
      const cueX = left + toSeconds(cue) * perSecond * stretch
      context.fillStyle = CUE
      context.fillRect(cueX - scale / 2, 0, scale, height)
      context.beginPath()
      context.moveTo(cueX - 5 * scale, height)
      context.lineTo(cueX + 5 * scale, height)
      context.lineTo(cueX, height - 7 * scale)
      context.fill()
    }
    context.fillStyle = PLAYHEAD
    context.fillRect(Math.round(width / 2) - scale, 0, 2 * scale, height)
  })

  return (
    <canvas
      ref={canvas}
      className={`dj-enlarged ${paused ? 'movable' : ''}`}
      role="img"
      aria-label={`Enlarged waveform of deck ${'AB'[deck]}`}
      title={paused ? 'Drag to move the pause position' : undefined}
      onPointerDown={e => {
        if (!paused) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, from: toSeconds(heardPosition(deck)) }
      }}
      onPointerMove={e => drag.current && seek(deck, drag.current.from - (e.clientX - drag.current.x) / scaleRef.current)}
      onPointerUp={() => { drag.current = null }}
      onPointerCancel={() => { drag.current = null }}
    />
  )
}

/** Overall waveform: click or drag to move a paused deck. While it plays: TOUCH CUE, for the headphones only. */
export function OverallWaveform({ deck }) {
  const state = useSelector(s => s.dj.decks[deck])
  const { cue, duration, status, playing, grid } = state
  const picture = useRef(null)
  const paused = status === 'ready' && !playing
  const listening = useRef(null) // TOUCH CUE position, in seconds

  const canvas = useCanvas((context, width, height, scale) => {
    const bands = waveforms[deck]
    context.clearRect(0, 0, width, height)
    if (!bands || !duration) return
    if (picture.current?.bands !== bands || picture.current.canvas.width !== width) {
      picture.current = { bands, canvas: newCanvas(width, height) }
      drawBars(picture.current.canvas.getContext('2d'), bands, 0, width, height, bands[0].length / width)
    }
    context.drawImage(picture.current.canvas, 0, 0)
    if (grid) { // one mark every 16 bars, where most tracks change
      context.fillStyle = BEAT
      for (let at = grid.first; at < duration; at += 3840 / grid.bpm) context.fillRect((at / duration) * width, height - 4 * scale, scale, 4 * scale)
    }
    const x = (toSeconds(heardPosition(deck)) / duration) * width
    context.fillStyle = 'rgba(11, 13, 17, 0.65)'
    context.fillRect(0, 0, x, height)
    drawMarks(context, state, deck, seconds => (seconds / duration) * width, width, height, scale, false)
    context.fillStyle = CUE
    context.fillRect((toSeconds(cue) / duration) * width - scale / 2, 0, 1.5 * scale, height)
    context.fillStyle = PLAYHEAD
    context.fillRect(x - scale, 0, 2 * scale, height)
    if (listening.current === null) return
    context.fillStyle = TOUCH_CUE
    context.fillRect((listening.current / duration) * width - scale, 0, 2 * scale, height)
  })

  const listen = seconds => {
    const at = seconds === null ? null : clamp(seconds, 0, duration)
    if (at === listening.current) return
    listening.current = touchCue(deck, at) ? at : null
  }
  const pick = e => {
    const box = canvas.current.getBoundingClientRect()
    const seconds = ((e.clientX - box.left) / box.width) * duration
    if (paused) seek(deck, seconds)
    else listen(seconds)
  }
  return (
    <canvas
      ref={canvas}
      className={`dj-overall ${status === 'ready' ? 'movable' : ''}`}
      role="slider"
      tabIndex={status === 'ready' ? 0 : -1}
      aria-label={`Position in track, deck ${'AB'[deck]}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(toSeconds(live.decks[deck]?.pos ?? 0))}
      aria-disabled={status !== 'ready' || undefined}
      title={paused ? 'Click to move the pause position' : playing ? 'TOUCH CUE: hold to listen to another part in the headphones' : undefined}
      onPointerDown={e => {
        if (status !== 'ready' || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        pick(e)
      }}
      onPointerMove={e => e.currentTarget.hasPointerCapture(e.pointerId) && (paused || listening.current !== null) && pick(e)}
      onPointerUp={() => listen(null)}
      onPointerCancel={() => listen(null)}
      onBlur={() => listen(null)}
      onKeyDown={e => {
        const direction = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
        if (e.key === 'Escape') listen(null)
        if (status !== 'ready' || !direction) return
        e.preventDefault()
        if (playing) listen((listening.current ?? toSeconds(heardPosition(deck))) + direction * 5)
        else seek(deck, toSeconds(live.decks[deck].pos) + direction * (e.shiftKey ? 0.01 : 1))
      }}
    />
  )
}

/** Beats of the MASTER on top, of the other deck below, shifted by the time between them. Green: in phase. */
export function PhaseMeter() {
  const canvas = useCanvas((context, width, height, scale) => {
    const { decks, master } = store.getState().dj
    const leader = master ?? 0
    const beats = deck => (decks[deck].grid ? beatAt(decks[deck].grid, toSeconds(heardPosition(deck)), 1) : null)
    const top = beats(leader)
    const bottom = beats(1 - leader)
    const both = top !== null && bottom !== null
    const apart = both ? wrapPhase(bottom - top) : 0
    const block = width / 5
    const inPhase = Math.abs(apart) * 60 / (decks[leader].grid?.bpm ?? 120) < 0.015
    context.clearRect(0, 0, width, height)
    ;[top, bottom].forEach((beat, row) => {
      const current = beat === null ? -1 : ((Math.floor(beat + 0.02) % 4) + 4) % 4
      for (let i = 0; i < 4; i++) {
        context.fillStyle = i !== current ? '#2b313c' : row === 0 ? '#f4f6fb' : inPhase ? '#35d07f' : '#ffb000'
        context.fillRect(block / 2 + (i + (row ? apart : 0)) * block + scale, row * (height / 2 + scale / 2), block - 2 * scale, height / 2 - scale)
      }
    })
  })
  return <canvas ref={canvas} className="dj-phase" role="img" aria-label="Phase meter" title="PHASE: beats of the MASTER above, of the other deck below. Green: together" />
}

/** Level meters, one bar per entry of `read()`. Peaks fall slowly enough to be seen. */
export function Meter({ read, horizontal, name }) {
  const shown = useRef([])
  const canvas = useCanvas((context, width, height, scale) => {
    context.clearRect(0, 0, width, height)
    const levels = read()
    const gap = 2 * scale
    const thickness = ((horizontal ? height : width) - gap * (levels.length - 1)) / levels.length
    const length = horizontal ? width : height
    levels.forEach((peak, i) => {
      const db = peak > 0 ? 20 * Math.log10(peak) : -60
      shown.current[i] = Math.max(db, (shown.current[i] ?? -60) - 0.6)
      const segments = Math.floor(length / (4 * scale))
      for (let s = 0; s < segments; s++) {
        const at = -48 + (48 * (s + 1)) / segments
        context.fillStyle = shown.current[i] >= at ? (at > -3 ? '#ff3b4e' : at > -12 ? '#ffb000' : '#35d07f') : '#262b34'
        const along = s * 4 * scale
        const across = i * (thickness + gap)
        if (horizontal) context.fillRect(along, across, 3 * scale, thickness)
        else context.fillRect(across, height - along - 3 * scale, thickness, 3 * scale)
      }
    })
  })
  return <canvas ref={canvas} className={horizontal ? 'dj-meter-h' : 'dj-meter-v'} role="img" aria-label={name} />
}
