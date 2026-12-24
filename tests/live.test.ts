// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MagnetParam } from '../src/protocol/client'

/** jsdom ships no SVG element classes; keyboard.ts branches on them, so teach
 *  instanceof to look at the tag name instead of a prototype that never exists. */
const tagIs = (tag: string) =>
  class {
    static [Symbol.hasInstance](o: unknown) {
      return (o as Element | null)?.tagName === tag
    }
  }
globalThis.SVGCircleElement ??= tagIs('circle') as unknown as typeof SVGCircleElement
globalThis.SVGRectElement ??= tagIs('rect') as unknown as typeof SVGRectElement
import { createEditor } from '../src/ui/editor'
import { renderKeyboard } from '../src/ui/keyboard'
import { createLivePresses } from '../src/ui/live'
import { KEYMAP, type KeyDef } from '../src/ui/model'

/** Boot report (id 0): modifiers, reserved, six keycodes. */
const boot = (mods: number, ...keys: number[]) =>
  new Uint8Array([mods, 0, ...keys, ...Array(6 - keys.length).fill(0)])
/** N-key report (id 1): bit n = usage n. */
const bitmap = (...usages: number[]) => {
  const data = new Uint8Array(15)
  for (const u of usages) data[u >> 3]! |= 1 << (u & 7)
  return data
}

const LCTRL = 0xe0
const A = KEYMAP.find((k) => k.usage === 4)!
const E = KEYMAP.find((k) => k.usage === 8)!

function mount(start: KeyDef, liveTravelHook?: (on: boolean) => Promise<void>) {
  document.body.innerHTML =
    '<div id="keyboard"></div><section id="editor"></section><span class="live-chip" id="chip" hidden></span>'
  // reduce-motion makes the travel jump instead of easing: assertions stay exact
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
  window.requestAnimationFrame = vi.fn(() => 1)
  window.cancelAnimationFrame = vi.fn()

  const picked: KeyDef[] = []
  let selected = start
  const view = renderKeyboard(document.getElementById('keyboard')!, (k) => {
    picked.push(k)
    selected = k
    view.select(k.slot)
    editor.show(k, 200)
  })
  const editor = createEditor(document.getElementById('editor')!, {
    ready: () => true,
    getRaw: (_slot, param) => rawOf(param),
    apply: async () => {},
    rtSupported: () => true,
    setLiveTravel: liveTravelHook,
  })
  const chip = document.getElementById('chip')!
  const state = () => document.querySelector<HTMLElement>('#editor [data-state]')!.textContent
  const pos = () => document.querySelector<HTMLElement>('#editor [data-pos]')!.textContent
  const samples: number[] = []
  const isTyping = () => {
    const el = document.activeElement
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')
  }
  const live = createLivePresses({
    view,
    editor,
    // live.ts owns the follow-the-finger rule now; the harness just records depth
    travel(mm) {
      samples.push(mm)
      editor.liveTravel(mm)
    },
    stepMult: () => 200,
    pick: (k) => {
      picked.push(k)
      selected = k
      view.select(k.slot)
      editor.show(k, 200)
    },
    typing: isTyping,
    chip: (on) => {
      chip.hidden = !on
    },
  })
  view.select(start.slot)
  editor.show(start, 200)
  mounted.push(editor)
  const cap = (slot: number) => document.querySelector<SVGGElement>(`#keyboard g[data-slot="${slot}"]`)!
  const heldHas = (usage: number) => live.held().has(usage)
  const liveBox = document.querySelector<HTMLInputElement>('#editor [data-live]')!
  const liveState = () => document.querySelector<HTMLElement>('#editor [data-live-state]')!.textContent
  return { live, picked, selected: () => selected, cap, chip, state, pos, liveBox, samples, liveState, heldHas }
}

/** the cutaway schedules an intro press; a pending one must not outlive the test */
const mounted: Array<{ dispose: () => void }> = []
afterEach(() => {
  for (const e of mounted.splice(0)) e.dispose()
})

/** every key: actuation 2.00 mm (raw 400), factory RT (raw 20) */
const rawOf = (p: MagnetParam) =>
  p === MagnetParam.RtTrigger || p === MagnetParam.RtRelease ? 20 : 400

describe('live presses from hardware reports', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('highlights the cap, follows the selection and trips the cutaway', () => {
    const m = mount(E) // start on E, then physically press A
    m.live.apply(0, boot(0, 4))
    expect(m.cap(A.slot).classList.contains('held')).toBe(true)
    expect(m.selected()).toBe(A)
    expect(m.chip.hidden).toBe(false)
    // the cutaway is driven past the actuation point: 2.00 mm + the 0.4 mm overshoot
    expect(m.pos()).toBe('2.40 мм')
    expect(m.state()).toBe('Сработала')
    m.live.apply(0, boot(0))
    expect(m.cap(A.slot).classList.contains('held')).toBe(false)
    expect(m.pos()).toBe('0.00 мм')
    expect(m.state()).toBe('Отпущена')
    expect(m.chip.hidden).toBe(true)
  })

  it('keeps a held modifier across the other interface (union, not last report)', () => {
    const m = mount(E)
    m.live.apply(0, boot(1 << 0)) // boot: left Ctrl down
    m.live.apply(1, bitmap(4)) // N-key: A down, and it knows nothing about Ctrl
    expect(m.cap(KEYMAP.find((k) => k.usage === LCTRL)!.slot).classList.contains('held')).toBe(true)
    expect(m.cap(A.slot).classList.contains('held')).toBe(true)

    m.live.apply(0, boot(0)) // boot: Ctrl released
    expect(m.cap(KEYMAP.find((k) => k.usage === LCTRL)!.slot).classList.contains('held')).toBe(false)
    expect(m.cap(A.slot).classList.contains('held')).toBe(true)

    m.live.apply(1, bitmap()) // N-key: A released
    expect(m.cap(A.slot).classList.contains('held')).toBe(false)
  })

  it('does not steal the selection while a value is being typed', () => {
    const m = mount(E)
    document.body.insertAdjacentHTML('beforeend', '<input id="field" value="2.4">')
    ;(document.getElementById('field') as HTMLInputElement).focus()
    m.live.apply(1, bitmap(4))
    expect(m.cap(A.slot).classList.contains('held')).toBe(true) // the press is still shown
    expect(m.selected()).toBe(E) // but the edit is not thrown away
    expect(m.chip.hidden).toBe(true)
    m.live.apply(1, bitmap())
  })

  it('releases everything when the link dies', () => {
    const m = mount(E)
    m.live.apply(1, bitmap(4, 8))
    expect(m.cap(A.slot).classList.contains('held')).toBe(true)
    m.live.clear()
    expect(document.querySelectorAll('#keyboard g.held')).toHaveLength(0)
    expect(m.chip.hidden).toBe(true)
  })
})

/** Vendor channel report: [0x1b][travel units lo][hi] (mm = units / 200). */
const travel = (mm: number, slot = 0) => {
  const units = Math.round(mm * 200)
  return new Uint8Array([0x1b, units & 0xff, (units >> 8) & 0xff, slot, ...Array(27).fill(0)])
}

describe('analog travel from the vendor channel', () => {
  it('stays below the threshold until travel actually reaches it', async () => {
    const calls: boolean[] = []
    const m = mount(E, async (on) => { calls.push(on) })
    expect(m.liveBox.disabled).toBe(false)

    m.liveBox.checked = true
    await m.liveBox.dispatchEvent(new Event('change'))
    await Promise.resolve()
    expect(calls).toEqual([true])

    // actuation is 2.00 mm: descending is visible, but the key has not fired
    m.live.apply(5, travel(0.8), 'vendor')
    expect(m.pos()).toBe('0.80 мм')
    expect(m.state()).toBe('Отпущена')
    m.live.apply(5, travel(1.95), 'vendor')
    expect(m.pos()).toBe('1.95 мм')
    expect(m.state()).toBe('Отпущена')

    m.live.apply(5, travel(2.0), 'vendor')
    expect(m.pos()).toBe('2.00 мм')
    expect(m.state()).toBe('Сработала')

    m.live.apply(5, travel(0), 'vendor')
    expect(m.pos()).toBe('0.00 мм')
    expect(m.state()).toBe('Отпущена')
    // analog samples never press a key cap
    expect(document.querySelectorAll('#keyboard g.held')).toHaveLength(0)
  })

  it('says what the switch is, instead of leaving a bare checkbox', async () => {
    const unwired = mount(E)
    expect(unwired.liveBox.disabled).toBe(true)
    expect(unwired.liveState()).toBe('Нужна клавиатура')

    const calls: boolean[] = []
    const m = mount(E, async (on) => { calls.push(on) })
    expect(m.liveState()).toBe('Выключен')

    m.liveBox.checked = true
    m.liveBox.dispatchEvent(new Event('change'))
    expect(m.liveState()).toBe('Переключаю') // the flight is visible, not silent
    await Promise.resolve()
    await Promise.resolve()
    expect(m.liveState()).toBe('Идёт ход')

    m.liveBox.checked = false
    m.liveBox.dispatchEvent(new Event('change'))
    await Promise.resolve()
    await Promise.resolve()
    expect(m.liveState()).toBe('Выключен')
    expect(calls).toEqual([true, false])
  })

  it('ignores travel reports while the channel is off', () => {
    const m = mount(E)
    m.live.apply(5, travel(2.4), 'vendor')
    expect(m.pos()).toBe('0.00 мм')
    expect(m.samples).toEqual([2.4]) // routed, just not painted
  })

  it('lets the hardware own the stem while streaming', async () => {
    const m = mount(E, async () => {})
    m.liveBox.checked = true
    await m.liveBox.dispatchEvent(new Event('change'))
    m.live.apply(0, boot(0, 8)) // a digital press of the selected key must not tween
    expect(m.pos()).toBe('0.00 мм')
    m.live.apply(5, travel(1.2), 'vendor')
    expect(m.pos()).toBe('1.20 мм')
  })

  it('scrolls through no key names when a bridge mislabels the channel', async () => {
    const m = mount(E, async () => {})
    m.liveBox.checked = true
    await m.liveBox.dispatchEvent(new Event('change'))
    // one bridge used to stamp 'kbd' on every frame it mirrored
    m.live.apply(5, travel(1.2, 37), 'kbd')
    expect(document.querySelectorAll('#keyboard g.held')).toHaveLength(0)
    expect(m.state()).toBe('Отпущена')
  })

  it('follows the key the analog frame belongs to', async () => {
    const m = mount(E, async () => {})
    m.liveBox.checked = true
    await m.liveBox.dispatchEvent(new Event('change'))
    const digit6 = KEYMAP.find((k) => k.slot === 37)!
    m.live.apply(5, travel(1.4, 37), 'vendor')
    expect(m.pos()).toBe('1.40 мм') // the stem moved...
    expect(m.selected()).toBe(digit6) // ...and it is the moving key that is shown
  })

  it('switches off when the board refuses', async () => {
    const m = mount(E, async () => { throw new Error('отказ') })
    m.liveBox.checked = true
    await m.liveBox.dispatchEvent(new Event('change'))
    await Promise.resolve()
    await Promise.resolve()
    expect(m.liveBox.checked).toBe(false)
    expect(m.liveState()).toBe('Выключен') // a refusal must not leave "Идёт ход" behind
    expect(document.querySelector('#editor [data-msg]')?.textContent).toMatch(/не включился/)
  })
})

describe('several interfaces of one board', () => {
  /* Chromium hands the same keyboard over as several HIDDevice objects, so an
     empty report from one of them must not wipe what another one still holds:
     that fight is what made a held key flicker between pressed and released. */
  it('keeps a key held while another interface reports nothing', () => {
    const m = mount(E)
    m.live.apply(1, bitmap(A.usage!), 'kbd', 'iface0:38ee:1')
    expect(m.cap(A.slot).classList.contains('held')).toBe(true)

    m.live.apply(1, bitmap(), 'kbd', 'iface1:38ee:1')
    expect(m.cap(A.slot).classList.contains('held')).toBe(true)
    expect(m.heldHas(A.usage!)).toBe(true)

    // the interface that claimed it is the one that lets go
    m.live.apply(1, bitmap(), 'kbd', 'iface0:38ee:1')
    expect(m.cap(A.slot).classList.contains('held')).toBe(false)
  })

  it('the last interface holding a key is the one that clears it', () => {
    const m = mount(E)
    m.live.apply(0, boot(0, E.usage!), 'kbd', 'iface0')
    m.live.apply(1, bitmap(E.usage!), 'kbd', 'iface1')
    expect(m.cap(E.slot).classList.contains('held')).toBe(true)

    m.live.apply(0, boot(0), 'kbd', 'iface0')
    expect(m.cap(E.slot).classList.contains('held')).toBe(true)
    m.live.apply(1, bitmap(), 'kbd', 'iface1')
    expect(m.cap(E.slot).classList.contains('held')).toBe(false)
  })

  /* The board keeps pushing frames for keys that are not moving. Following those
     would hop the cutaway to another key mid-press, where the same depth reads
     as pressed and then as released. */
  it('does not let an idle frame pick which key is shown', () => {
    const m = mount(E, async () => {})
    m.liveBox.checked = true
    void m.liveBox.dispatchEvent(new Event('change'))
    const digit6 = KEYMAP.find((k) => k.slot === 37)!

    m.live.apply(5, travel(0, digit6.slot), 'vendor')
    expect(m.selected()).toBe(E) // a beat that says "nothing moving" is not a finger
    m.live.apply(5, travel(0.02, digit6.slot), 'vendor')
    expect(m.selected()).toBe(E)

    m.live.apply(5, travel(1.4, digit6.slot), 'vendor')
    expect(m.selected()).toBe(digit6) // a real movement still moves the cutaway
  })
})

