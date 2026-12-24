// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import { MagnetParam } from '../src/protocol/client'
import { createEditor } from '../src/ui/editor'
import { KEYMAP } from '../src/ui/model'

const ZERO_Y = 92
const key = KEYMAP.find((k) => k.x !== null)!

interface Ctl {
  ranges: HTMLInputElement[]
  outputs: HTMLElement[]
  buttons: HTMLButtonElement[]
  labels: SVGElement[]
  msg: HTMLElement
  thrSet: SVGGElement
  dot: SVGCircleElement
}

/** Mount the panel the way main.ts does: create, then immediately select a key. */
function mount(opts: { online: boolean; raw?: number | ((p: MagnetParam) => number) }): Ctl {
  document.body.innerHTML = '<section id="editor"></section>'
  const host = document.getElementById('editor')!
  const fixed = typeof opts.raw === 'function' ? null : opts.raw ?? 400
  const fn = typeof opts.raw === 'function' ? opts.raw : null
  const rawOf = (p: MagnetParam) => (fn ? fn(p) : fixed!)
  createEditor(host, {
    ready: () => opts.online,
    getRaw: (_slot, param) => rawOf(param),
    apply: async () => {},
    rtSupported: () => true,
  }).show(key, 200)

  return {
    ranges: Array.from(host.querySelectorAll<HTMLInputElement>('input[type=range]')),
    outputs: Array.from(host.querySelectorAll<HTMLElement>('.slider output')),
    buttons: Array.from(host.querySelectorAll<HTMLButtonElement>('.btns button')),
    labels: Array.from(host.querySelectorAll<SVGElement>('.thr-label')),
    msg: host.querySelector<HTMLElement>('[data-msg]')!,
    thrSet: host.querySelector<SVGGElement>('.thr-set')!,
    dot: host.querySelector<SVGCircleElement>('.live-dot')!,
  }
}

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

  it('starts offline: no invented thresholds, locked controls, honest dashes', () => {
    const c = mount({ online: false })
    expect(c.thrSet.hasAttribute('hidden')).toBe(true)
    expect(c.outputs.map((o) => o.textContent)).toEqual(['—', '—', '—', '—'])
    expect(c.ranges.every((r) => r.disabled)).toBe(true)
    expect(c.buttons.every((b) => b.disabled)).toBe(true)
    expect(c.msg.textContent).toMatch(/Подключите/)
    expect(c.msg.className).toContain('is-warn')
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
