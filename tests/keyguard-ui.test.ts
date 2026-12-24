// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditor } from '../src/ui/editor'
import { KEYMAP } from '../src/ui/model'
import type { BoardPresence } from '../src/ui/keyguard'

const key = KEYMAP.find((k) => k.x !== null)!

/** The world the guard reads: a real board, the demo mock, or nothing. */
let presence: BoardPresence = 'none'

interface Mount {
  input: HTMLInputElement
  chip: HTMLElement
  sync: () => void
}

const mounted: Array<{ dispose: () => void }> = []

function mount(): Mount {
  document.body.innerHTML = '<section id="editor"></section>'
  const host = document.getElementById('editor')!
  const editor = createEditor(host, {
    ready: () => presence !== 'none',
    getRaw: () => 400,
    apply: async () => {},
    rtSupported: () => true,
    boardPresence: () => presence,
  })
  editor.show(key, 200)
  mounted.push(editor)
  return {
    input: host.querySelector<HTMLInputElement>('[data-keyguard-on]')!,
    chip: host.querySelector<HTMLElement>('[data-keyguard-state]')!,
    sync: () => editor.syncKeyGuard(),
  }
}

/** A keydown as the page sees it: from the focused element, bubbling, and the
 *  answer we care about is whether the browser's default action survived. */
function press(keyName: string, init: KeyboardEventInit = {}): boolean {
  const target = (document.activeElement ?? document.body) as Element
  const ev = new KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(ev)
  return ev.defaultPrevented
}

function focus(sel: string) {
  const el = document.querySelector<HTMLElement>(sel)
  el?.focus()
  return el
}

beforeEach(() => {
  localStorage.clear()
  presence = 'real'
  document.body.innerHTML = ''
})

afterEach(() => {
  for (const e of mounted.splice(0)) e.dispose()
  vi.useRealTimers()
})

describe('page-key guard', () => {
  it('says what it will do before a board is even plugged in', () => {
    presence = 'none'
    const m = mount()
    expect(m.input.disabled).toBe(true)
    expect(m.input.checked).toBe(true)
    expect(m.chip.textContent).toBe('Нужна клавиатура')
    expect(press('ArrowDown')).toBe(false)
  })

  it('does not hold the page for a mock board', () => {
    presence = 'demo'
    const m = mount()
    expect(m.input.disabled).toBe(true)
    expect(m.chip.textContent).toBe('Демо без железа')
    expect(press('F5')).toBe(false)
  })

  it('holds scroll and function keys once a board is here', () => {
    const m = mount()
    expect(m.input.disabled).toBe(false)
    expect(m.chip.textContent).toBe('Держим')
    for (const k of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'PageUp', 'PageDown', 'Home', 'End']) {
      expect(press(k)).toBe(true)
    }
    for (const k of ['F1', 'F3', 'F5', 'F7', 'F12']) expect(press(k)).toBe(true)
  })

  it('leaves typing, entering, confirming and tabbing alone', () => {
    mount()
    for (const k of ['a', 'F', 'Enter', 'Tab', 'Escape', 'Backspace', 'Shift']) {
      expect(press(k)).toBe(false)
    }
  })

  it('never eats a combination aimed at the browser', () => {
    mount()
    expect(press('r', { ctrlKey: true })).toBe(false)
    expect(press('F5', { metaKey: true })).toBe(false)
    expect(press('ArrowDown', { altKey: true })).toBe(false)
  })

  it('lets text fields keep their keys', () => {
    const m = mount()
    // mount() owns #editor, so the fields are added next to it
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input id="txt" type="text"><input id="num" type="number"><textarea id="ta"></textarea>',
    )
    focus('#txt')
    expect(press('ArrowLeft')).toBe(false)
    expect(press(' ')).toBe(false)
    focus('#num')
    expect(press('ArrowUp')).toBe(false)
    focus('#ta')
    expect(press('End')).toBe(false)
    expect(m.chip.textContent).toBe('Держим')
  })

  it('holds keys on the value pickers, where an arrow is a silent change', () => {
    const m = mount()
    document.body.insertAdjacentHTML('beforeend', '<select id="sel"><option>1</option><option>2</option></select>')
    focus('#sel')
    expect(press('ArrowDown')).toBe(true)
    expect(m.chip.textContent).toBe('Держим Down')
    // the colour well is a picker too, not a place to type
    focus('#editor input[type=color]')
    expect(press(' ')).toBe(true)
  })

  it('a focused slider is the dangerous one: an arrow must not move it', () => {
    mount()
    const range = document.querySelector<HTMLInputElement>('#editor input[type=range]')!
    range.focus()
    expect(press('ArrowLeft')).toBe(true)
    expect(press('ArrowRight')).toBe(true)
  })

  it('names the key it held, then returns to the plain state', () => {
    vi.useFakeTimers()
    const m = mount()
    expect(press('F5')).toBe(true)
    expect(m.chip.textContent).toBe('Держим F5')
    vi.advanceTimersByTime(2400)
    expect(m.chip.textContent).toBe('Держим')
  })

  it('a released guard stays released across a reconnect', () => {
    const m = mount()
    m.input.checked = false
    m.input.dispatchEvent(new Event('change'))
    expect(m.chip.textContent).toBe('Отпущены')
    expect(localStorage.getItem('akko.keyguard')).toBe('0')
    expect(press('ArrowDown')).toBe(false)

    presence = 'none'
    m.sync()
    expect(m.chip.textContent).toBe('Нужна клавиатура')
    presence = 'real'
    const again = mount()
    expect(again.input.checked).toBe(false)
    expect(again.chip.textContent).toBe('Отпущены')
    expect(press('F5')).toBe(false)
  })

  it('stops holding keys after teardown, so tests and reuse do not stack guards', () => {
    mount()
    expect(press('ArrowDown')).toBe(true)
    mounted.splice(0).forEach((e) => e.dispose())
    expect(press('ArrowDown')).toBe(false)
  })
})
