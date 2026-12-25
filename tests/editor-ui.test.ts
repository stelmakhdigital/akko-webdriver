// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { MagnetParam } from '../src/protocol/client'
import { createEditor } from '../src/ui/editor'
import { KEYMAP } from '../src/ui/model'

const ZERO_Y = 92
const key = KEYMAP.find((k) => k.x !== null)!

interface Ctl {
  dispose: () => void
  setLiveTravelUi: (on: boolean) => void
  liveTravel: (mm: number) => void
  press: (slot: number, down: boolean) => void
  ranges: HTMLInputElement[]
  outputs: HTMLElement[]
  buttons: HTMLButtonElement[]
  labels: SVGElement[]
  msg: HTMLElement
  thrSet: SVGGElement
  dot: SVGCircleElement
}

/** Mount the panel the way main.ts does: create, then immediately select a key. */
function mount(opts: {
  online: boolean
  raw?: number | ((p: MagnetParam) => number)
  deviceHeld?: (slot: number) => boolean
  apply?: (changes: Array<{ slot: number; param: MagnetParam; raw: number }>) => void
}): Ctl {
  document.body.innerHTML = '<section id="editor"></section>'
  const host = document.getElementById('editor')!
  const fixed = typeof opts.raw === 'function' ? null : opts.raw ?? 400
  const fn = typeof opts.raw === 'function' ? opts.raw : null
  const rawOf = (p: MagnetParam) => (fn ? fn(p) : fixed!)
  const editor = createEditor(host, {
    ready: () => opts.online,
    getRaw: (_slot, param) => rawOf(param),
    apply: async (changes) => opts.apply?.(changes),
    rtSupported: () => true,
    setLiveTravel: async () => {},
    deviceHeld: opts.deviceHeld,
  })
  editor.show(key, 200)
  mounted.push(editor)

  return {
    dispose: () => editor.dispose(),
    setLiveTravelUi: (on) => editor.setLiveTravelUi(on),
    liveTravel: (mm) => editor.liveTravel(mm),
    press: (slot, down) => editor.press(slot, down),
    ranges: Array.from(host.querySelectorAll<HTMLInputElement>('input[type=range]')),
    outputs: Array.from(host.querySelectorAll<HTMLElement>('.slider output')),
    buttons: Array.from(host.querySelectorAll<HTMLButtonElement>('.btns button')),
    labels: Array.from(host.querySelectorAll<SVGElement>('.thr-label')),
    msg: host.querySelector<HTMLElement>('[data-msg]')!,
    thrSet: host.querySelector<SVGGElement>('.thr-set')!,
    dot: host.querySelector<SVGCircleElement>('.live-dot')!,
  }
}

/** the cutaway schedules an intro press 450 ms after the first show(); left alone
 *  it fires after the jsdom environment is gone (seen in CI, not locally). */
const mounted: Array<{ dispose: () => void }> = []
afterEach(() => {
  for (const e of mounted.splice(0)) e.dispose()
})

const travelRt = (p: MagnetParam) =>
  p === MagnetParam.RtTrigger || p === MagnetParam.RtRelease ? 20 : 180

/** Regression guards for the cutaway. Before them, a load without a device drew
 *  the threshold and live markers at y=0 (a clipped pile of "RT" text above the
 *  card) and displayed factory values as if they had been read from hardware. */
describe('keycap cutaway states', () => {
  beforeAll(() => {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  })

  /* The panel schedules one demo press 450 ms after the first show() to introduce
     the cutaway. In CI that timer outlived the jsdom environment and threw
     "window is not defined" as an unhandled error, so dispose() has to take the
     press with it. The press is watched under prefers-reduced-motion: this jsdom
     never ticks requestAnimationFrame, so a tween would show nothing. */
  const pos = () => document.querySelector('#editor [data-pos]')?.textContent
  const reducedMotion = () => {
    const prev = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    return () => {
      window.matchMedia = prev
    }
  }

  it('introduces itself with a press after the first show', () => {
    vi.useFakeTimers()
    const restore = reducedMotion()
    try {
      mount({ online: true })
      expect(pos()).toBe('0.00 мм')
      vi.advanceTimersByTime(400)
      expect(pos()).toBe('0.00 мм') // the intro waits 450 ms
      vi.advanceTimersToNextTimer()
      expect(pos()).toBe('3.40 мм') // cap fully down
    } finally {
      restore()
      vi.useRealTimers()
    }
  })

  /* The board stops sending travel frames while a key sits at the bottom without
     moving. Parking the stem on that silence looked like a broken key: pressed,
     released, pressed - while the finger never left the cap. */
  it('holds the stem down through a quiet channel while the key is pressed', () => {
    vi.useFakeTimers()
    const restore = reducedMotion()
    try {
      const c = mount({ online: true, deviceHeld: () => true })
      c.setLiveTravelUi(true)
      c.liveTravel(2.5)
      expect(pos()).toBe('2.50 мм')
      vi.advanceTimersByTime(900)
      expect(pos()).toBe('2.50 мм') // the finger is still down
    } finally {
      restore()
      vi.useRealTimers()
    }
  })

  it('parks the stem on silence once the device let the key go', () => {
    vi.useFakeTimers()
    const restore = reducedMotion()
    try {
      const held = false
      const c = mount({ online: true, deviceHeld: () => held })
      c.setLiveTravelUi(true)
      c.liveTravel(2.5)
      expect(pos()).toBe('2.50 мм')
      vi.advanceTimersByTime(900)
      expect(pos()).toBe('0.00 мм') // released: the cutaway returns to rest
      expect(document.querySelector('#editor [data-state]')?.textContent).toBe('Отпущена')
    } finally {
      restore()
      vi.useRealTimers()
    }
  })

  it('dispose() takes the scheduled press away', () => {
    vi.useFakeTimers()
    const restore = reducedMotion()
    try {
      const c = mount({ online: true })
      c.dispose()
      vi.advanceTimersToNextTimer()
      expect(pos()).toBe('0.00 мм')
      expect(document.querySelector('#editor [data-state]')?.textContent).toBe('Отпущена')
    } finally {
      restore()
      vi.useRealTimers()
    }
  })

  it('starts offline: no invented thresholds, locked controls, honest dashes', () => {
    const c = mount({ online: false })
    expect(c.thrSet.hasAttribute('hidden')).toBe(true)
    expect(c.outputs.map((o) => o.textContent)).toEqual(['—', '—', '—', '—'])
    expect(c.ranges.every((r) => r.disabled)).toBe(true)
    expect(c.buttons.every((b) => b.disabled)).toBe(true)
    expect(c.msg.textContent).toMatch(/Подключите/)
    expect(c.msg.className).toContain('is-warn')
    // the live-travel switch must not read as a working control without a device
    const sw = document.querySelector<HTMLInputElement>('#editor [data-live]')!
    expect(sw.disabled).toBe(true)
    expect(document.querySelector<HTMLElement>('#editor [data-live-state]')!.textContent).toBe('Нужна клавиатура')
    const desc = document.getElementById(sw.getAttribute('aria-describedby') ?? '')
    expect(desc?.textContent).toMatch(/до активации/)
    // sliders park on factory positions, never on the browser midpoint
    expect(c.ranges.map((r) => Number(r.value))).toEqual([2, 2, 0.1, 0.1])
  })

  it('never leaves a marker above the ruler, offline or online', () => {
    for (const online of [false, true]) {
      const c = mount({ online, raw: travelRt })
      const ys = c.labels.map((l) => Number(l.getAttribute('y')))
      expect(ys.every((y) => y >= ZERO_Y), `online=${online} ys=${ys}`).toBe(true)
      expect(Number(c.dot.getAttribute('cy'))).toBe(ZERO_Y)
    }
  })

  it('online: thresholds appear, readouts carry raw, buttons unlock', () => {
    const c = mount({ online: true, raw: travelRt })
    expect(c.thrSet.hasAttribute('hidden')).toBe(false)
    expect(c.ranges.every((r) => !r.disabled)).toBe(true)
    expect(c.buttons.every((b) => !b.disabled)).toBe(true)
    expect(c.outputs.map((o) => o.textContent)).toEqual([
      '0.90 мм · raw 180',
      '0.90 мм · raw 180',
      '0.10 мм · raw 20',
      '0.10 мм · raw 20',
    ])
  })

  /* A board that was tuned outside this app can hold travel past the ceiling of
     the model card (3.40 mm is what the official web app writes, not how far the
     stem goes). A slider stopped at 3.40 showed a number the key did not have,
     and the next commit rewrote it down without being asked. */
  it('opens the travel range to what the board reports', () => {
    const c = mount({ online: true, raw: 720 }) // 3.60 mm everywhere
    expect(c.ranges[0]!.max).toBe('3.6')
    expect(c.ranges[0]!.value).toBe('3.6')
    expect(c.outputs[0]!.textContent).toBe('3.60 мм · raw 720')
    const maxes = Array.from(document.querySelectorAll<HTMLElement>('#editor .slider [data-max]')).map(
      (e) => e.textContent,
    )
    expect(maxes[0]).toBe('3.60 мм')
    expect(document.querySelector<HTMLElement>('#editor .slider [data-max]')!.title).toMatch(/раскрыт до 3\.60/)
    expect(document.querySelector('#editor .axis-end')!.textContent).toBe('3.60 мм')
  })

  /* Rapid trigger is a configured delta, not a measured position: a card value of
     3.60 mm there is a bad read, and the slider has to say 2.50 and not pretend. */
  it('keeps rapid trigger inside its card range', () => {
    const c = mount({ online: true, raw: 720 })
    expect(c.ranges[2]!.max).toBe('2.5')
    expect(c.ranges[2]!.value).toBe('2.5')
    expect(c.ranges[3]!.max).toBe('2.5')
    // the row keeps the stored raw and admits the clamp instead of inventing a match
    expect(c.outputs[2]!.textContent).toBe('2.50 мм · raw 720 · вне диапазона')
    expect(c.outputs[0]!.textContent).toBe('3.60 мм · raw 720')
    // a 0.005 mm floor must be printed as 0.005, not rounded up a whole protocol step
    const mins = Array.from(document.querySelectorAll<HTMLElement>('#editor .slider [data-min]')).map(
      (e) => e.textContent,
    )
    expect(mins[0]).toBe('0.10 мм')
    expect(mins[2]).toBe('0.005 мм')
  })

  /* A threshold label pushed to the bottom of the ruler used to land on the same
     baseline as the ruler's own end label and print into it. */
  it('leaves the ruler end label a line of its own', () => {
    const c = mount({ online: true, raw: 720 })
    const axisEnd = document.querySelector('#editor .axis-end')!
    const lowest = Math.max(...c.labels.map((l) => Number(l.getAttribute('y'))))
    expect(Number(axisEnd.getAttribute('y')) - lowest).toBeGreaterThanOrEqual(12)
  })

  it('keeps the ruler covering the cursor once the range is open', () => {
    const line = (mm: number | ((p: MagnetParam) => number)) => {
      mount({ online: true, raw: mm })
      return Number(document.querySelector('#editor .axis-line')!.getAttribute('y2'))
    }
    expect(line(720)).toBeGreaterThan(line(travelRt))
  })

  /* A key actuating at 3.60 mm cannot be shown triggering inside a 3.40 mm press:
     the stem reached the bottom of its travel and the panel still said "released".
     A simulated press now goes as deep as the switch does. */
  it('crosses a threshold set past the card ceiling on a simulated press', () => {
    vi.useFakeTimers()
    const restore = reducedMotion()
    try {
      const c = mount({ online: true, raw: 720 }) // actuation 3.60 mm
      c.press(key.slot, true)
      expect(pos()).toBe('4.00 мм')
      expect(document.querySelector('#editor [data-state]')?.textContent).toBe('Сработала')
    } finally {
      restore()
      vi.useRealTimers()
    }
  })

  it('writes back the travel it displayed, not the card ceiling', async () => {
    const writes: Array<{ slot: number; param: MagnetParam; raw: number }> = []
    const c = mount({ online: true, raw: 720, apply: (changes) => writes.push(...changes) })
    c.buttons[0]!.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(new Set(writes.map((w) => w.slot))).toEqual(new Set([key.slot]))
    expect(writes.find((w) => w.param === MagnetParam.Trigger)!.raw).toBe(720) // 680 = the old rewrite
    expect(writes).toHaveLength(4)
  })

  it('stacks threshold labels instead of overprinting them', () => {
    // factory-equal thresholds used to draw all three labels on one line
    const c = mount({ online: true })
    const ys = c.labels.map((l) => Number(l.getAttribute('y'))).sort((a, b) => a - b)
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(15)
  })
})
