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
}): Ctl {
  document.body.innerHTML = '<section id="editor"></section>'
  const host = document.getElementById('editor')!
  const fixed = typeof opts.raw === 'function' ? null : opts.raw ?? 400
  const fn = typeof opts.raw === 'function' ? opts.raw : null
  const rawOf = (p: MagnetParam) => (fn ? fn(p) : fixed!)
  const editor = createEditor(host, {
    ready: () => opts.online,
    getRaw: (_slot, param) => rawOf(param),
    apply: async () => {},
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

  it('stacks threshold labels instead of overprinting them', () => {
    // factory-equal thresholds used to draw all three labels on one line
    const c = mount({ online: true })
    const ys = c.labels.map((l) => Number(l.getAttribute('y'))).sort((a, b) => a - b)
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(15)
  })
})
