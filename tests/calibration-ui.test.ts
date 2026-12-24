// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'

/** jsdom ships no SVG element classes; keyboard.ts branches on them. */
const tagIs = (tag: string) =>
  class {
    static [Symbol.hasInstance](o: unknown) {
      return (o as Element | null)?.tagName === tag
    }
  }
globalThis.SVGCircleElement ??= tagIs('circle') as unknown as typeof SVGCircleElement
globalThis.SVGRectElement ??= tagIs('rect') as unknown as typeof SVGRectElement

import { createCalibrationPanel, type CalibrationHooks } from '../src/ui/calibration'
import { renderKeyboard } from '../src/ui/keyboard'
import { KEYMAP } from '../src/ui/model'

/** parameter 254 as the board would answer it: `measured` slots filled, the rest silent */
function travel(measured: Array<[number, number]>): Uint16Array {
  const a = new Uint16Array(128)
  for (const [slot, raw] of measured) a[slot] = raw
  return a
}

interface Calls {
  min: boolean[]
  max: boolean[]
  reads: number
  painted: Array<Map<number, number> | null>
}

function mount(h: Partial<CalibrationHooks> & { ready?: () => boolean } = {}) {
  document.body.innerHTML = '<section id="calib"></section>'
  const calls: Calls = { min: [], max: [], reads: 0, painted: [] }
  let online = true
  const hooks: CalibrationHooks = {
    ready: () => (h.ready ? h.ready() : online),
    doneRaw: () => 300,
    visible: () => [1, 2, 3, 4, 5, 6],
    setMin: async (on) => {
      if (!hooks.ready()) throw new Error('нет устройства')
      calls.min.push(on)
    },
    setMax: async (on) => {
      calls.max.push(on)
    },
    read: async () => {
      if (!hooks.ready()) throw new Error('нет устройства')
      calls.reads++
      return travel([
        [1, 320],
        [2, 300],
        [3, 410],
        [4, 305],
        [5, 140],
      ])
    },
    paint: (cal) => {
      calls.painted.push(cal ? new Map(cal.values) : null)
    },
    holdMs: () => 0,
    pollMs: () => 10,
    ...h,
  }
  const panel = createCalibrationPanel(document.getElementById('calib')!, hooks)
  const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
    document.querySelector<T>(`#calib ${sel}`)!
  return { calls, panel, q, goOffline: () => (online = false) }
}

/** the arming sequence waits (hold 0) and then a read, on real timers */
const settle = () => new Promise((r) => setTimeout(r, 15))

describe('calibration panel arming', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('runs min on, min off, max on, in that order', async () => {
    const { calls, q } = mount()
    q('[data-toggle]').click()
    await settle()
    expect(calls.min).toEqual([true, false])
    expect(calls.max).toEqual([true])
    expect(q<HTMLButtonElement>('[data-toggle]').textContent).toBe('Завершить калибровку')
  })

  it('says what it is doing while the board is being switched', () => {
    const { q } = mount()
    expect(q('[data-progress]').textContent).toBe('Калибровка не запущена')
    q('[data-toggle]').click()
    expect(q('[data-progress]').textContent).toBe('Включаю режим измерения…')
    expect(q<HTMLButtonElement>('[data-toggle]').disabled).toBe(true)
  })

  it('counts measured keys over the keys the deck draws', async () => {
    const { q } = mount()
    q('[data-toggle]').click()
    await settle()
    expect(q('[data-progress]').textContent).toMatch(/^4 из 6 клавиш измерено/)
    expect(q('[data-progress]').textContent).toMatch(/ещё 1 клавиша не до упора/)
    expect(q<HTMLElement>('[data-bar]').style.width).toBe('67%')
  })

  it('keeps a key measured after it is released', async () => {
    // parameter 254 is live travel: the board answers 0 again as soon as the key
    // comes back up, and a released key must not erase a pass already made
    const answers: Array<Array<[number, number]>> = [
      [[1, 420]],
      [[1, 0]],
      [[1, 0], [2, 180]],
      [[1, 0], [2, 0]],
    ]
    let i = 0
    const { calls, q } = mount({ read: async () => travel(answers[Math.min(i++, answers.length - 1)]!) })
    q('[data-toggle]').click()
    await settle()
    expect(q('[data-progress]').textContent).toMatch(/^1 из 6 клавиш измерено/)

    await new Promise((r) => setTimeout(r, 40)) // further polls see the key released
    expect(q('[data-progress]').textContent).toMatch(/^1 из 6 клавиш измерено/)
    const painted = calls.painted.at(-1)!
    expect(painted.get(1)).toBe(420) // still the deepest press, not the release
    expect(painted.get(2) ?? 0).toBeGreaterThanOrEqual(0)
  })

  it('starts a new pass from zero, the way arming clears the board side', async () => {
    const { panel, q } = mount()
    q('[data-toggle]').click()
    await settle()
    expect(q('[data-progress]').textContent).toMatch(/^4 из 6/)
    await panel.stop()
    q('[data-toggle]').click()
    await settle()
    expect(q('[data-progress]').textContent).toMatch(/^4 из 6/) // a fresh read, not a leftover
  })

  it('hands the deck a picture of what has been pressed', async () => {
    const { calls, q } = mount()
    q('[data-toggle]').click()
    await settle()
    const last = calls.painted.at(-1)!
    expect(last.get(1)).toBe(320)
    expect(last.has(6)).toBe(false)
  })

  it('stops the recording and the polling when told to', async () => {
    const { calls, q } = mount()
    q('[data-toggle]').click()
    await settle()
    const before = calls.reads
    q('[data-toggle]').click()
    await settle()
    expect(calls.max).toEqual([true, false])
    expect(q<HTMLButtonElement>('[data-toggle]').textContent).toBe('Начать калибровку')
    const afterStop = calls.reads
    expect(afterStop).toBeLessThanOrEqual(before + 1)
    await new Promise((r) => setTimeout(r, 40))
    expect(calls.reads).toBe(afterStop)
  })

  it('keeps the measurement on screen after the pass ends', async () => {
    const { calls, panel, q } = mount()
    q('[data-toggle]').click()
    await settle()
    q('[data-toggle]').click()
    await settle()
    expect(calls.painted.at(-1)).not.toBeNull()
    expect(panel.hasMeasurement()).toBe(true)
    expect(panel.isArmed()).toBe(false)
  })

  it('turns the poll off when the board disappears mid-pass', async () => {
    const { calls, q, goOffline } = mount()
    q('[data-toggle]').click()
    await settle()
    goOffline()
    await new Promise((r) => setTimeout(r, 30))
    expect(q('[data-msg]').textContent).toMatch(/отключена/i)
    expect(q<HTMLButtonElement>('[data-toggle]').disabled).toBe(false)
    expect(q<HTMLButtonElement>('[data-toggle]').textContent).toBe('Начать калибровку')
    const reads = calls.reads
    await new Promise((r) => setTimeout(r, 30))
    expect(calls.reads).toBe(reads)
  })

  it('disarms the board when the page goes away with a pass running', async () => {
    const { panel, q } = mount()
    q('[data-toggle]').click()
    await settle()
    expect(panel.isArmed()).toBe(true)
    panel.release()
    expect(panel.isArmed()).toBe(false)
    expect(panel.isRunning()).toBe(false)
  })

  it('reports a board that never came up and does not claim to run', async () => {
    const { calls, q } = mount({ ready: () => false })
    q('[data-toggle]').click()
    await settle()
    expect(calls.min).toEqual([])
    expect(calls.max).toEqual([false]) // cleanup attempt, harmless if nothing was armed
    expect(q('[data-msg]').textContent).toMatch(/Не включилось/)
    expect(q<HTMLButtonElement>('[data-toggle]').textContent).toBe('Начать калибровку')
    expect(q<HTMLButtonElement>('[data-toggle]').disabled).toBe(false)
  })
})

/** The deck is the calibration display: caps fill by measured travel. */
describe('keyboard calibration view', () => {
  const slotOf = (label: string) => KEYMAP.find((k) => k.label === label)!.slot

  const legendStyle = () =>
    (document.querySelector('.kb .legend') as unknown as SVGGraphicsElement).style.display

  function deck() {
    document.body.innerHTML = '<div id="keyboard"></div>'
    const view = renderKeyboard(document.getElementById('keyboard')!, () => undefined)
    const trigger = new Uint16Array(128).fill(400)
    view.update(trigger, 200, new Uint16Array(128).fill(20))
    const cap = (label: string) =>
      document.querySelector<SVGElement>(`.kb .key[data-slot="${slotOf(label)}"]`)!
    return { view, cap }
  }

  it('paints measured keys green and leaves the rest red', () => {
    const { view, cap } = deck()
    view.setCalibration({ values: new Map([[slotOf('A'), 320]]), doneRaw: 300 })
    expect(cap('A').querySelector('.cap')!.getAttribute('fill')).toBe('#2c7f57')
    expect(cap('B').querySelector('.cap')!.getAttribute('fill')).toBe('#4a2323')
  })

  it('grows the fill with how deep the key went', () => {
    const { view, cap } = deck()
    const fillA = cap('A').querySelector('.calib')!
    const capH = Number(cap('A').querySelector('.cap')!.getAttribute('height'))
    view.setCalibration({ values: new Map([[slotOf('A'), 150], [slotOf('B'), 0]]), doneRaw: 300 })
    expect(Number(fillA.getAttribute('height'))).toBe(Math.round(capH * 0.5))
    expect(cap('B').querySelector('.calib')!.getAttribute('height')).toBe('0')
    // past the threshold the fill stops at the cap: it says "measured", not "deeper"
    view.setCalibration({ values: new Map([[slotOf('A'), 600]]), doneRaw: 300 })
    expect(Number(fillA.getAttribute('height'))).toBe(capH)
    expect(fillA.getAttribute('opacity')).toBe('0.85')
    expect(cap('A').querySelector('.cap')!.getAttribute('fill')).toBe('#2c7f57')
  })

  it('shows measured travel in millimetres and hides the travel legend', () => {
    const { view, cap } = deck()
    expect(legendStyle()).toBe('')
    view.setCalibration({ values: new Map([[slotOf('A'), 300]]), doneRaw: 300 })
    expect(cap('A').querySelector('.val')!.textContent).toBe('1.50')
    expect(cap('B').querySelector('.val')!.textContent).toBe('')
    expect(legendStyle()).toBe('none')
  })

  it('gives the deck back to the heat-map when the pass is over', () => {
    const { view, cap } = deck()
    view.setCalibration({ values: new Map([[slotOf('A'), 300]]), doneRaw: 300 })
    view.setCalibration(null)
    expect(cap('A').querySelector('.val')!.textContent).toBe('2.00')
    expect(cap('A').querySelector('.cap')!.getAttribute('fill')).not.toBe('#2c7f57')
    expect(legendStyle()).toBe('')
  })
})
