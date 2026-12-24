// @vitest-environment jsdom
// Three things the macro tab promised but did not do: say how long a sequence
// takes, let steps be reordered by hand, and move a macro between slots
// without overwriting another slot by accident.
import { beforeEach, describe, expect, it } from 'vitest'
import type { Macro, MacroEvent } from '../src/protocol/macro'
import { createMacroPanel, type MacroHooks } from '../src/ui/macro'
import { KEYMAP } from '../src/ui/model'

const usage = (label: string) => KEYMAP.find((k) => k.label === label)!.usage!

/** [press A, wait a, release A, wait b] = two steps, one pass of a+b ms */
const macro = (a: number, b: number): Macro => ({
  repeatCount: 0,
  events: [
    { type: 'keyboard', action: 'down', value: usage('A') },
    { type: 'delay', value: a },
    { type: 'keyboard', action: 'up', value: usage('A') },
    { type: 'delay', value: b },
  ],
})
const three = (): Macro => ({
  repeatCount: 7,
  events: (['A', 'B', 'C'] as const).flatMap((k, i) => [
    { type: 'keyboard', action: 'down', value: usage(k) },
    { type: 'delay', value: 10 * (i + 1) },
  ] as MacroEvent[]),
})

interface Calls {
  loaded: number[]
  saved: Array<{ slot: number; events: MacroEvent[]; repeat: number }>
}

function mount(layers: Map<number, Macro>, ready = true) {
  document.body.innerHTML = '<section id="macro"></section>'
  const calls: Calls = { loaded: [], saved: [] }
  const hooks: MacroHooks = {
    ready: () => ready,
    load: async (slot) => {
      calls.loaded.push(slot)
      const m = layers.get(slot)
      if (!m) throw new Error(`no macro ${slot}`)
      return { repeatCount: m.repeatCount, events: [...m.events] }
    },
    save: async (slot, events, repeatCount) => {
      calls.saved.push({ slot, events, repeat: repeatCount })
      layers.set(slot, { repeatCount, events })
    },
    clear: async () => undefined,
  }
  const panel = createMacroPanel(document.getElementById('macro')!, hooks)
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`#macro ${sel}`)!
  const stepTexts = () => q('[data-steps]').querySelectorAll('div.step').length
  const firstStep = () => q('[data-steps]').querySelector('div.step')?.textContent ?? ''
  return { calls, panel, q, stepTexts, firstStep }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('sequence duration', () => {
  it('is silent while there are no steps', async () => {
    const { panel, q } = mount(new Map([[0, { repeatCount: 0, events: [] }]]))
    await panel.load()
    expect(q('[data-total]').textContent).toMatch(/появится с первыми шагами/)
  })

  it('sums the delays of one pass', async () => {
    const { panel, q } = mount(new Map([[0, macro(100, 50)]]))
    await panel.load()
    expect(q('[data-total]').textContent).toBe('Проход: 150 мс · без повторов')
  })

  it('multiplies by the repeats the moment the field changes', async () => {
    const { panel, q } = mount(new Map([[0, macro(100, 50)]]))
    await panel.load()
    const reps = q<HTMLInputElement>('[data-repeat]')
    reps.value = '3'
    reps.dispatchEvent(new Event('input', { bubbles: true }))
    expect(q('[data-total]').textContent).toBe('Проход: 150 мс · 3 повтора: 600 мс всего')
    reps.value = '11'
    reps.dispatchEvent(new Event('input', { bubbles: true }))
    expect(q('[data-total]').textContent).toBe('Проход: 150 мс · 11 повторов: 1,80 с всего')
  })

  it('does not pretend to know the length of a stepless pass', async () => {
    const { panel, q } = mount(new Map([[0, macro(0, 0)]]))
    await panel.load()
    expect(q('[data-total]').textContent).toMatch(/Задержек нет/)
  })
})

describe('step order', () => {
  it('moves a step down by dragging it below another one', async () => {
    const { panel, q, firstStep } = mount(new Map([[0, three()]]))
    await panel.load()
    const rows = () => Array.from(q('[data-steps]').querySelectorAll('div.step'))
    expect(rows()).toHaveLength(3)

    rows()[0]!.dispatchEvent(new Event('dragstart', { bubbles: true }))
    expect(rows()[0]!.classList.contains('dragging')).toBe(true)
    rows()[2]!.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientY: 10 }))
    expect(rows()[2]!.classList.contains('drop-after')).toBe(true)
    rows()[2]!.dispatchEvent(new MouseEvent('drop', { bubbles: true, clientY: 10 }))
    await flush()

    expect(firstStep()).toMatch(/B/)
    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining('B'),
      expect.stringContaining('C'),
      expect.stringContaining('A'),
    ])
    expect(q('[data-steps]').querySelectorAll('.dragging')).toHaveLength(0)
  })

  it('moves a step up when dropped above another one', async () => {
    const { panel, q, firstStep } = mount(new Map([[0, three()]]))
    await panel.load()
    const rows = () => Array.from(q('[data-steps]').querySelectorAll('div.step'))
    rows()[2]!.dispatchEvent(new Event('dragstart', { bubbles: true }))
    rows()[0]!.dispatchEvent(new MouseEvent('drop', { bubbles: true, clientY: 0 }))
    await flush()
    expect(firstStep()).toMatch(/C/)
  })

  it('keeps the arrow buttons as the keyboard way to reorder', async () => {
    const { panel, q, firstStep } = mount(new Map([[0, three()]]))
    await panel.load()
    const rows = () => Array.from(q('[data-steps]').querySelectorAll('div.step'))
    const down = rows()[0]!.querySelectorAll<HTMLButtonElement>('button.icon')[1]!
    down.click()
    expect(firstStep()).toMatch(/B/)
  })

  it('adds nothing when the drop lands on the dragged step itself', async () => {
    const { panel, q, firstStep } = mount(new Map([[0, three()]]))
    await panel.load()
    const rows = () => Array.from(q('[data-steps]').querySelectorAll('div.step'))
    rows()[1]!.dispatchEvent(new Event('dragstart', { bubbles: true }))
    rows()[1]!.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientY: 10 }))
    expect(rows()[1]!.classList.contains('drop-after')).toBe(false)
    rows()[1]!.dispatchEvent(new MouseEvent('drop', { bubbles: true, clientY: 10 }))
    await flush()
    expect(firstStep()).toMatch(/A/)
  })
})

describe('copying between slots', () => {
  it('reads another slot into the editor without writing anything', async () => {
    const { calls, panel, q, stepTexts } = mount(new Map([[0, macro(100, 50)], [2, three()]]))
    await panel.load()
    expect(stepTexts()).toBe(2)
    q<HTMLSelectElement>('[data-copyslot]').value = '2'
    q('[data-copy-in]').click()
    await flush()
    expect(stepTexts()).toBe(3)
    expect(calls.saved).toEqual([])
    expect(q<HTMLInputElement>('[data-repeat]').value).toBe('7')
    expect(q('[data-msg]').textContent).toMatch(/ещё не изменён/)
  })

  it('refuses to copy a slot onto itself', async () => {
    const { panel, q } = mount(new Map([[0, macro(100, 50)]]))
    await panel.load()
    q<HTMLSelectElement>('[data-copyslot]').value = '0'
    q('[data-copy-in]').click()
    await flush()
    expect(q('[data-msg]').textContent).toMatch(/текущий слот/)
  })

  it('asks twice before overwriting the target, and names what is there', async () => {
    const { calls, panel, q } = mount(new Map([[0, macro(100, 50)], [1, three()]]))
    await panel.load()
    q<HTMLSelectElement>('[data-copyslot]').value = '1'
    const out = q<HTMLButtonElement>('[data-copy-out]')

    out.click()
    await flush()
    expect(out.getAttribute('aria-confirm')).toBe('true')
    expect(out.textContent).toMatch(/В слоте 1 уже 3 шага/)
    expect(calls.saved).toEqual([])

    out.click()
    await flush()
    expect(out.getAttribute('aria-confirm')).toBeNull()
    expect(calls.saved).toHaveLength(1)
    expect(calls.saved[0]!.slot).toBe(1)
    expect(calls.saved[0]!.repeat).toBe(0)
    expect(calls.saved[0]!.events).toHaveLength(4)
    expect(q<HTMLSelectElement>('[data-slot]').value).toBe('1')
    expect(q('[data-msg]').textContent).toMatch(/Копия записана в макрос 1/)
  })

  it('says the target is empty instead of implying a loss', async () => {
    const { panel, q } = mount(new Map([[0, macro(100, 50)], [3, { repeatCount: 0, events: [] }]]))
    await panel.load()
    q<HTMLSelectElement>('[data-copyslot]').value = '3'
    q('[data-copy-out]').click()
    await flush()
    expect(q<HTMLButtonElement>('[data-copy-out]').textContent).toMatch(/Слот 3 пуст - записать 2 шага\?/)
  })

  it('releases the confirmation when the target changes', async () => {
    const { calls, panel, q } = mount(new Map([[0, macro(100, 50)], [1, three()], [4, three()]]))
    await panel.load()
    q<HTMLSelectElement>('[data-copyslot]').value = '1'
    const out = q<HTMLButtonElement>('[data-copy-out]')
    out.click()
    await flush()
    const sel = q<HTMLSelectElement>('[data-copyslot]')
    sel.value = '4'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    expect(out.getAttribute('aria-confirm')).toBeNull()
    expect(out.textContent).toBe('Записать копию туда')
    out.click()
    expect(calls.saved).toEqual([])
  })

  it('asks for a keyboard before touching either direction', async () => {
    const { calls, panel, q } = mount(new Map([[0, macro(100, 50)], [1, three()]]), false)
    await panel.load()
    q('[data-copy-in]').click()
    q('[data-copy-out]').click()
    await flush()
    expect(q('[data-msg]').textContent).toMatch(/Подключите клавиатуру/)
    expect(calls.saved).toEqual([])
    expect(calls.loaded).toEqual([])
  })
})
