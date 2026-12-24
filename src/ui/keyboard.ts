import { KEYMAP, colorAtWarmth, colorForTravel, fmtMm, isCustomRt, type KeyDef } from './model'

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface KeyboardView {
  /** Update per-key colours/values from a raw trigger array (index = slot);
   *  optional RT-down array marks keys whose RT differs from factory. */
  update: (trigger: Uint16Array, stepMult: number, rt?: Uint16Array) => void
  /** Highlight the selected slot (null = none). */
  select: (slot: number | null) => void
  /** Outline slots that belong to a snap/SOCD pair. */
  setMarked: (slots: Set<number>) => void
  /** Fade everything outside `slots`; null shows the whole deck again. Keys
   *  stay clickable while faded: a filter points at keys, it does not remove
   *  them from the board. */
  setFocus: (slots: Set<number> | null) => void
  /** Currently selected slot (null = none). */
  currentSlot: () => number | null
  /** Animate a key press/release (pointer). */
  press: (slot: number, down: boolean) => void
  /** Mark a key the device itself reports as actuated (live HID input report). */
  held: (slot: number, down: boolean) => void
  /** Switch fill between travel heat-map and user-picture RGB. */
  setColorMode: (mode: 'travel' | 'picture') => void
  /** Feed the decoded user picture (slot -> rgb). */
  setColors: (colors: Map<number, number>) => void
  /** Whether the board lights at all: with the effect switched off, a lit dot
   *  on a keycap would be a claim the keyboard is not keeping. */
  setLightsEnabled: (on: boolean) => void
  /** Travel calibration view: every keycap fills by how deep it has been pressed
   *  since the pass started. null hands the deck back to the travel heat-map. */
  setCalibration: (cal: CalibrationState | null) => void
}

export interface CalibrationState {
  /** measured travel per slot, raw wire units (0/absent = never bottomed out) */
  values: Map<number, number>
  /** raw value counted as "measured to the bottom" (see calibrationDoneRaw) */
  doneRaw: number
}

/** One drawn key: the shapes whose colour changes, plus the cap box the
 *  calibration fill has to grow inside of. */
interface CapParts {
  g: SVGGElement
  fill: SVGRectElement | SVGCircleElement
  dot: SVGCircleElement
  led: SVGCircleElement
  /** grows from the bottom of the cap while a calibration pass runs */
  cal: SVGRectElement | null
  capY: number
  capH: number
}

/** Render the 5075 SVG from keymap geometry. Keys are clickable groups
 *  coloured by their actuation travel; the knob is a circle. */
export function renderKeyboard(
  host: Element,
  onPick: (key: KeyDef) => void,
): KeyboardView {
  // Draw each knob cell once (the press slot); rotation cells stay addressable
  // in the map but would render as overlapping identical circles.
  const drawn = KEYMAP.filter((k) => k.x !== null && !(k.knob && k.key !== 'KnobPress'))
  const maxX = Math.max(...drawn.map((k) => (k.x ?? 0) + (k.w ?? 0))) + 8
  const baseMaxY = Math.max(...drawn.map((k) => (k.y ?? 0) + (k.h ?? 0))) + 8
  // heat legend occupies the bottom strip of the viewBox
  const legendY = baseMaxY + 6
  const maxY = legendY + 32

  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${maxX} ${maxY}`)
  svg.setAttribute('class', 'kb')
  svg.setAttribute('role', 'group')
  svg.setAttribute('aria-label', 'Клавиатура — выберите клавишу')

  const defs = document.createElementNS(SVG_NS, 'defs')
  const grad = document.createElementNS(SVG_NS, 'linearGradient')
  grad.setAttribute('id', 'heatGrad')
  grad.setAttribute('x1', '0')
  grad.setAttribute('x2', '1')
  // sampled from the same ramp the keys use, so the legend cannot drift from the board
  const LEGEND_STOPS = 6
  for (let i = 0; i < LEGEND_STOPS; i++) {
    const stop = document.createElementNS(SVG_NS, 'stop')
    stop.setAttribute('offset', `${(i / (LEGEND_STOPS - 1)) * 100}%`)
    stop.setAttribute('style', `stop-color:${colorAtWarmth(1 - i / (LEGEND_STOPS - 1))}`)
    grad.append(stop)
  }
  defs.append(grad)
  const sheen = document.createElementNS(SVG_NS, 'linearGradient')
  sheen.setAttribute('id', 'capSheen')
  sheen.setAttribute('x1', '0')
  sheen.setAttribute('y1', '0')
  sheen.setAttribute('y2', '1')
  for (const [off, op] of [['0%', '0.16'], ['100%', '0']] as const) {
    const stop = document.createElementNS(SVG_NS, 'stop')
    stop.setAttribute('offset', off)
    stop.setAttribute('style', `stop-color:#ffffff;stop-opacity:${op}`)
    sheen.append(stop)
  }
  defs.append(sheen)
  svg.append(defs)

  const groups = new Map<number, CapParts>()
  for (const k of drawn) {
    const g = document.createElementNS(SVG_NS, 'g')
    g.setAttribute('class', 'key')
    g.setAttribute('role', 'button')
    g.setAttribute('tabindex', '0')
    g.setAttribute('aria-label', `Клавиша ${k.label}`)
    g.setAttribute('aria-pressed', 'false')
    g.dataset.slot = String(k.slot)

    let shape: SVGRectElement | SVGCircleElement
    if (k.knob) {
      const c = document.createElementNS(SVG_NS, 'circle')
      c.setAttribute('cx', String((k.x ?? 0) + (k.w ?? 0) / 2))
      c.setAttribute('cy', String((k.y ?? 0) + (k.h ?? 0) / 2))
      c.setAttribute('r', String((k.w ?? 0) / 2))
      shape = c
    } else {
      const r = document.createElementNS(SVG_NS, 'rect')
      r.setAttribute('x', String((k.x ?? 0) + 2))
      r.setAttribute('y', String((k.y ?? 0) + 1))
      r.setAttribute('width', String((k.w ?? 0) - 4))
      r.setAttribute('height', String((k.h ?? 0) - 4))
      r.setAttribute('rx', '4')
      shape = r
    }
    shape.setAttribute('class', 'cap')
    // lower skirt: the part of the keycap that stays in the case
    const base = shape.cloneNode() as SVGRectElement | SVGCircleElement
    base.setAttribute('class', 'base')
    if (base instanceof SVGCircleElement) {
      base.setAttribute('cy', String(Number(base.getAttribute('cy')) + 3))
    } else {
      base.setAttribute('x', String(k.x))
      base.setAttribute('y', String((k.y ?? 0) + 3))
      base.setAttribute('width', String(k.w))
      base.setAttribute('height', String((k.h ?? 0) - 3))
      base.setAttribute('rx', '3')
    }
    g.append(base)
    g.append(shape)
    // top sheen for the 3D cap look (rect keys only)
    if (shape instanceof SVGRectElement) {
      const sheen = document.createElementNS(SVG_NS, 'rect')
      sheen.setAttribute('x', String((k.x ?? 0) + 4))
      sheen.setAttribute('y', String((k.y ?? 0) + 3))
      sheen.setAttribute('width', String(Math.max(2, (k.w ?? 0) - 8)))
      sheen.setAttribute('height', String(Math.max(2, ((k.h ?? 0) - 4) * 0.38)))
      sheen.setAttribute('rx', '2')
      sheen.setAttribute('class', 'sheen')
      g.append(sheen)
      const edge = document.createElementNS(SVG_NS, 'rect')
      edge.setAttribute('x', String((k.x ?? 0) + 4))
      edge.setAttribute('y', String((k.y ?? 0) + (k.h ?? 0) - 6))
      edge.setAttribute('width', String(Math.max(2, (k.w ?? 0) - 8)))
      edge.setAttribute('height', '3')
      edge.setAttribute('rx', '1.5')
      edge.setAttribute('class', 'cap-edge')
      g.append(edge)
    }

    // calibration fill: lives above the cap, below the legend, same rounded box
    const capY = (k.y ?? 0) + 1
    const capH = (k.h ?? 0) - 4
    let cal: SVGRectElement | null = null
    if (!k.knob) {
      cal = document.createElementNS(SVG_NS, 'rect')
      cal.setAttribute('x', String((k.x ?? 0) + 2))
      cal.setAttribute('y', String(capY + capH))
      cal.setAttribute('width', String((k.w ?? 0) - 4))
      cal.setAttribute('height', '0')
      cal.setAttribute('rx', '4')
      cal.setAttribute('class', 'calib')
      cal.setAttribute('fill', '#39b57a')
      g.append(cal)
    }

    const label = document.createElementNS(SVG_NS, 'text')
    label.setAttribute('x', String((k.x ?? 0) + 4))
    label.setAttribute('y', String((k.y ?? 0) + 12))
    label.textContent = k.label
    g.append(label)

    const val = document.createElementNS(SVG_NS, 'text')
    val.setAttribute('x', String((k.x ?? 0) + (k.w ?? 0) - 4))
    val.setAttribute('y', String((k.y ?? 0) + (k.h ?? 0) - 5))
    val.setAttribute('text-anchor', 'end')
    val.setAttribute('class', 'val')
    g.append(val)

    const led = document.createElementNS(SVG_NS, 'circle')
    led.setAttribute('cx', String((k.x ?? 0) + 6))
    led.setAttribute('cy', String((k.y ?? 0) + (k.h ?? 0) - 6))
    led.setAttribute('r', '2')
    led.setAttribute('class', 'led')
    g.append(led)

    const dot = document.createElementNS(SVG_NS, 'circle')
    dot.setAttribute('cx', String((k.x ?? 0) + (k.w ?? 0) - 8))
    dot.setAttribute('cy', String((k.y ?? 0) + 8))
    dot.setAttribute('r', '2.5')
    dot.setAttribute('class', 'rt-dot')
    dot.style.opacity = '0'
    g.append(dot)

    g.addEventListener('pointerdown', () => g.classList.add('pressed'))
    g.addEventListener('pointerup', () => g.classList.remove('pressed'))
    g.addEventListener('pointerleave', () => g.classList.remove('pressed'))
    g.addEventListener('click', () => onPick(k))
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onPick(k)
      }
    })
    svg.append(g)
    groups.set(k.slot, { g, fill: shape, dot, led, cal, capY, capH })
  }

  // heat legend: short travel (hot) -> long travel (slate), 0.10..3.40 mm
  const legend = document.createElementNS(SVG_NS, 'g')
  legend.setAttribute('class', 'legend')
  const bar = document.createElementNS(SVG_NS, 'rect')
  bar.setAttribute('x', '1')
  bar.setAttribute('y', String(legendY))
  bar.setAttribute('width', String(maxX - 2))
  bar.setAttribute('height', '4')
  bar.setAttribute('rx', '0')
  bar.setAttribute('fill', 'url(#heatGrad)')
  legend.append(bar)
  // ruler ticks every 0.5 mm across the 0.10..3.40 scale
  for (let mm = 0.1; mm <= 3.4 + 1e-6; mm += 0.5) {
    const x = 1 + ((mm - 0.1) / 3.3) * (maxX - 2)
    const tick = document.createElementNS(SVG_NS, 'line')
    tick.setAttribute('x1', String(x))
    tick.setAttribute('x2', String(x))
    tick.setAttribute('y1', String(legendY - 4))
    tick.setAttribute('y2', String(legendY))
    tick.setAttribute('class', 'ruler-tick')
    legend.append(tick)
  }
  for (const [label, anchor, x] of [['0.10 мм', 'start', 1], ['2.00 мм', 'middle', maxX / 2], ['3.40 мм', 'end', maxX - 1]] as const) {
    const t = document.createElementNS(SVG_NS, 'text')
    t.setAttribute('x', String(x))
    t.setAttribute('y', String(legendY + 19))
    t.setAttribute('text-anchor', anchor)
    t.setAttribute('class', 'val')
    t.textContent = label
    legend.append(t)
  }
  // RT-dot key: accent dot = this key's RT differs from the factory 0.10 mm
  const dotKey = document.createElementNS(SVG_NS, 'circle')
  dotKey.setAttribute('cx', '1')
  dotKey.setAttribute('cy', String(legendY + 26))
  dotKey.setAttribute('r', '3')
  dotKey.setAttribute('class', 'rt-dot')
  legend.append(dotKey)
  const dotLabel = document.createElementNS(SVG_NS, 'text')
  dotLabel.setAttribute('x', '8')
  dotLabel.setAttribute('y', String(legendY + 29))
  dotLabel.setAttribute('class', 'legend-label')
  dotLabel.textContent = 'RT изменён'
  legend.append(dotLabel)
  svg.append(legend)

  host.replaceChildren(svg)

  let selected: number | null = null
  let mode: 'travel' | 'picture' = 'travel'
  let triggerRef: Uint16Array = new Uint16Array(128)
  let rtRef: Uint16Array | undefined
  let stepRef = 200
  let colors = new Map<number, number>()
  let lit = true
  let calib: CalibrationState | null = null

  const toHex = (n: number) => '#' + n.toString(16).padStart(6, '0')
  const IDLE_FILL = '#1b242b'
  // calibration palette: unpressed, pressed but not bottomed out, measured
  const CAL_TODO = '#4a2323'
  const CAL_PART = '#8a5a2a'
  const CAL_DONE = '#2c7f57'

  function repaint() {
    for (const k of drawn) {
      const el = groups.get(k.slot)!
      const raw = triggerRef[k.slot] ?? 0
      if (calib) {
        const measured = calib.values.get(k.slot) ?? 0
        const frac = calib.doneRaw > 0 ? Math.min(1, measured / calib.doneRaw) : 0
        el.fill.setAttribute('fill', measured <= 0 ? CAL_TODO : frac >= 1 ? CAL_DONE : CAL_PART)
        el.fill.dataset.empty = measured > 0 ? 'false' : 'true'
        if (el.cal) {
          const h = Math.round(frac * el.capH)
          el.cal.setAttribute('height', String(h))
          el.cal.setAttribute('y', String(el.capY + el.capH - h))
          el.cal.setAttribute('opacity', frac >= 1 ? '0.85' : '0.55')
        }
      } else if (mode === 'picture') {
        el.fill.setAttribute('fill', toHex(colors.get(k.slot) ?? 0))
      } else {
        // raw 0 means "no reading yet" (device not connected / no REPORT_ALL yet).
        // Painting it as a travel value would claim a minimum actuation everywhere.
        el.fill.setAttribute('fill', raw > 0 ? colorForTravel(raw, stepRef * 0.1, stepRef * 3.4) : IDLE_FILL)
        el.fill.dataset.empty = raw > 0 ? 'false' : 'true'
      }
      const v = el.g.querySelector('.val')!
      const measured = calib?.values.get(k.slot) ?? 0
      v.textContent = calib
        ? measured > 0
          ? fmtMm(measured, stepRef)
          : ''
        : raw > 0 && mode === 'travel'
          ? fmtMm(raw, stepRef)
          : ''
      el.dot.style.opacity =
        !calib && rtRef !== undefined && isCustomRt(rtRef[k.slot] ?? 0) ? '1' : '0'
      // a lit dot per key is only meaningful when we know the per-key colour
      const color = colors.get(k.slot) ?? 0
      el.led.style.opacity = !calib && lit && mode === 'picture' && color > 0 ? '1' : '0'
      if (mode === 'picture') el.led.setAttribute('fill', toHex(color))
    }
    // the heat scale is only honest once at least one key actually reports,
    // and it describes travel config, not measured travel: out during a pass
    const reading = drawn.some((k) => (triggerRef[k.slot] ?? 0) > 0)
    legend.style.display = !calib && mode === 'travel' && reading ? '' : 'none'
  }

  return {
    update(trigger, stepMult, rt) {
      triggerRef = trigger
      rtRef = rt
      stepRef = stepMult
      repaint()
    },
    select(slot) {
      if (selected !== null) {
        const prev = groups.get(selected)?.g
        prev?.classList.remove('sel')
        prev?.setAttribute('aria-pressed', 'false')
      }
      selected = slot
      if (slot !== null) {
        const cur = groups.get(slot)?.g
        cur?.classList.add('sel')
        cur?.setAttribute('aria-pressed', 'true')
      }
    },
    setMarked(slots) {
      for (const [slot, el] of groups)
        el.g.classList.toggle('pair', slots.has(slot))
    },
    setFocus(slots) {
      for (const [slot, el] of groups)
        el.g.classList.toggle('faded', slots !== null && !slots.has(slot))
    },
    currentSlot: () => selected,
    press(slot, down) {
      groups.get(slot)?.g.classList.toggle('pressed', down)
    },
    held(slot, down) {
      groups.get(slot)?.g.classList.toggle('held', down)
    },
    setColorMode(m) {
      mode = m
      repaint()
    },
    setColors(c) {
      colors = c
      repaint()
    },
    setLightsEnabled(on) {
      lit = on
      repaint()
    },
    setCalibration(cal) {
      calib = cal
      repaint()
    },
  }
}
