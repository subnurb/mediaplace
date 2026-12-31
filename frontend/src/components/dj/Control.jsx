import React, { memo, useEffect, useRef } from 'react'
import { clamp } from '../../dj/laws'

const KNOB_TRAVEL = 160 // pixels from one end to the other
const FINE = 0.1

/**
 * Knob or fader. Drag, mouse wheel (knobs) or arrow keys; Shift for a fine setting, double-click for the default.
 * kind: 'knob' | 'vertical' (max on top) | 'tempo' (max at the bottom, as on a CDJ) | 'horizontal'
 */
export const Control = memo(function Control({
  kind = 'knob', name, value, min = -1, max = 1, step = 0.01, initial = 0, text, onChange, disabled, title, children,
}) {
  const ref = useRef(null)
  const drag = useRef(null)
  const latest = useRef()
  latest.current = { value, onChange }

  const move = (from, delta, fine) => {
    const grid = fine ? step * FINE : step
    const next = clamp(from + delta * (fine ? FINE : 1), min, max)
    const snapped = clamp(Math.round(next / grid) * grid, min, max)
    if (snapped !== latest.current.value) latest.current.onChange(snapped)
    return next
  }

  // React listens to the wheel passively, which would let the page scroll along
  useEffect(() => {
    if (kind !== 'knob' || disabled) return
    const element = ref.current
    let wheel = null // unsnapped value, so that a slow trackpad gesture adds up
    let idle
    const onWheel = e => {
      e.preventDefault()
      const delta = (e.shiftKey && !e.deltaY ? -e.deltaX : -e.deltaY) * (max - min) / 1200
      wheel = move(wheel ?? latest.current.value, delta, e.shiftKey)
      clearTimeout(idle)
      idle = setTimeout(() => { wheel = null }, 300)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [kind, disabled, min, max, step])

  const onPointerDown = e => {
    if (disabled || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, value }
  }
  const onPointerMove = e => {
    if (!drag.current) return
    const { x, y } = drag.current
    const box = ref.current.getBoundingClientRect()
    const travelled = {
      knob: (y - e.clientY) / KNOB_TRAVEL,
      vertical: (y - e.clientY) / (box.height - 14),
      tempo: (e.clientY - y) / (box.height - 14),
      horizontal: (e.clientX - x) / (box.width - 14),
    }[kind]
    drag.current = { x: e.clientX, y: e.clientY, value: move(drag.current.value, travelled * (max - min), e.shiftKey) }
  }
  const onPointerUp = () => { drag.current = null }

  const onKeyDown = e => {
    // Arrows follow what is seen: on the TEMPO slider, up means slower
    const up = kind === 'tempo' ? -1 : 1
    const direction = { ArrowUp: up, ArrowDown: -up, ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (direction) move(value, direction * Math.max(step, (max - min) / 50), e.shiftKey)
    else if (e.key === 'Home') onChange(min)
    else if (e.key === 'End') onChange(max)
    else if (e.key === 'Delete' || e.key === 'Backspace') onChange(initial)
    else return
    e.preventDefault()
  }

  const ratio = (value - min) / (max - min)
  return (
    <div
      ref={ref}
      className={`dj-control dj-${kind}`}
      style={{ '--at': kind === 'tempo' ? 1 - ratio : ratio }}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={name}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      aria-orientation={kind === 'horizontal' ? 'horizontal' : 'vertical'}
      aria-disabled={disabled || undefined}
      title={title || `${name}: ${text}. Shift: fine, double-click: default`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => !disabled && onChange(initial)}
      onKeyDown={disabled ? undefined : onKeyDown}
    >
      {kind === 'knob' ? <span className="dj-knob-value">{text}</span> : <span className="dj-thumb" />}
      {children}
    </div>
  )
})

/** Button of the deck. `on` makes it a lit toggle; `hint` is its keyboard letter. */
export const Pad = memo(function Pad({ on, hint, name, className = '', children, ...props }) {
  return (
    <button
      type="button"
      className={`dj-pad ${on ? 'on' : ''} ${className}`}
      aria-label={name}
      aria-pressed={on}
      title={name && (hint ? `${name} (${hint})` : name)}
      {...props}
    >
      <span>{children}</span>
      {hint && <kbd aria-hidden="true">{hint}</kbd>}
    </button>
  )
})

/** Button that acts while it is held: mouse, touch, Space or Enter. */
export function holdProps(down, up) {
  const isKey = e => e.key === ' ' || e.key === 'Enter'
  return {
    onPointerDown: e => {
      if (e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      down()
    },
    onPointerUp: up,
    onPointerCancel: up,
    onKeyDown: e => {
      if (!isKey(e)) return
      e.preventDefault()
      if (!e.repeat) down()
    },
    onKeyUp: e => isKey(e) && up(),
    onBlur: up,
  }
}
