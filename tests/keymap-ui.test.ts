// @vitest-environment jsdom
// The audit section of the layout panel is the only part of this tab that reads
// the board back and judges it, so it is driven here on the panel's own markup:
// conflict rows, the deck highlight they own, and the layer comparison.
import { describe, expect, it } from 'vitest'
import { FACTORY_MATRIX } from '../src/protocol/keymap'
import { createKeymapPanel, type KeymapHooks } from '../src/ui/keymap'
import { KEYMAP } from '../src/ui/model'

const slotOf = (label: string) => KEYMAP.find((k) => k.label === label)!.slot
const usageOf = (label: string) => KEYMAP.find((k) => k.label === label)!.usage!

/** factory layer 0 plus Esc on Tab, which is a real duplicate */
function conflicting(): Uint8Array {
  const m = new Uint8Array(FACTORY_MATRIX)
  m.set([0, 0, usageOf('Esc'), 0], slotOf('Tab') * 4)
  return m
}

/** layer 1 where Tab answers and F1 is silent */
function otherLayer(): Uint8Array {
  const m = new Uint8Array(FACTORY_MATRIX)
  m.set([0, 0, usageOf('Tab'), 0], slotOf('Esc') * 4)
  m.set([0, 0, 0, 0], slotOf('F1') * 4)
  return m
}

interface Calls {
  loaded: number[]
  focused: Array<number[] | null>
  /** every quad the panel asked the board to store, in write order */
  applied: Array<{ layer: number; slot: number; quad: number[] }>
  activated: number[]
}

function mount(layers: Map<number, Uint8Array>, ready = true, active = 0) {
  document.body.innerHTML = '<section id="keymap"></section>'
  const calls: Calls = { loaded: [], focused: [], applied: [], activated: [] }
  let running = active
  const hooks: KeymapHooks = {
    ready: () => ready,
    load: async (layer) => {
      calls.loaded.push(layer)
      const m = layers.get(layer)
      if (!m) throw new Error(`no layer ${layer}`)
      return new Uint8Array(m)
    },
    apply: async (layer, slot, quad) => {
      calls.applied.push({ layer, slot, quad: [...quad] })
    },
    focusGroup: (slots) => calls.focused.push(slots ? [...slots] : null),
    activeProfile: () => running,
    setActiveProfile: async (index) => {
      calls.activated.push(index)
      running = index
    },
  }
  const panel = createKeymapPanel(document.getElementById('keymap')!, hooks)
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`#keymap ${sel}`)!
  return { calls, panel, q }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('conflict rows', () => {
  it('waits for a read before judging anything', () => {
    const { calls, q } = mount(new Map([[0, conflicting()]]))
    expect(q('[data-conflicts]').textContent).toMatch(/после чтения/)
    expect(calls.loaded).toEqual([])
  })

  it('says so when the layer is clean', async () => {
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]))
    await panel.load()
    expect(q('[data-conflicts]').textContent).toMatch(/Конфликтов нет/)
    expect(q('[data-conflicts]').querySelectorAll('button')).toHaveLength(0)
  })

  it('lists the doubled function and points the deck at both keys', async () => {
    const { calls, panel, q } = mount(new Map([[0, conflicting()]]))
    await panel.load()
    const rows = q('[data-conflicts]').querySelectorAll<HTMLButtonElement>('button.audit-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toMatch(/Esc/)
    expect(rows[0]!.getAttribute('aria-pressed')).toBe('false')

    rows[0]!.click()
    expect(calls.focused.at(-1)).toEqual([slotOf('Esc'), slotOf('Tab')])
    const again = q('[data-conflicts]').querySelectorAll<HTMLButtonElement>('button.audit-row')
    expect(again[0]!.getAttribute('aria-pressed')).toBe('true')
  })

  it('gives the highlight back on a second click', async () => {
    const { calls, panel, q } = mount(new Map([[0, conflicting()]]))
    await panel.load()
    q<HTMLButtonElement>('[data-conflicts] button.audit-row')!.click()
    q<HTMLButtonElement>('[data-conflicts] button.audit-row')!.click()
    expect(calls.focused.at(-1)).toBeNull()
    expect(q<HTMLButtonElement>('[data-conflicts] button.audit-row')!.getAttribute('aria-pressed')).toBe('false')
  })

  it('hands the highlight over to the comparison, not to itself', async () => {
    const { calls, panel, q } = mount(new Map([[0, conflicting()], [1, otherLayer()]]))
    await panel.load()
    q<HTMLButtonElement>('[data-conflicts] button.audit-row')!.click()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(calls.focused.at(-1)).not.toEqual([slotOf('Esc'), slotOf('Tab')])
    const rows = q('[data-conflicts]').querySelectorAll<HTMLButtonElement>('button.audit-row')
    expect(rows[0]!.getAttribute('aria-pressed')).toBe('false')
  })

  it('replays the last highlight when the tab regains the deck', async () => {
    const { calls, panel, q } = mount(new Map([[0, conflicting()]]))
    await panel.load()
    q<HTMLButtonElement>('[data-conflicts] button.audit-row')!.click()
    calls.focused.length = 0
    panel.repaintFocus()
    expect(calls.focused).toEqual([[slotOf('Esc'), slotOf('Tab')]])
  })
})

describe('layer comparison', () => {
  it('counts the differences and lights the changed keys', async () => {
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)], [1, otherLayer()]]))
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(q('[data-cmpout]').querySelector('.audit-row.head')!.textContent).toMatch(/^2 клавиши отличаются от слоя 1$/)
    expect(q('[data-cmpout]').querySelectorAll('p.audit-row:not(.head)')).toHaveLength(2)
    expect(calls.focused.at(-1)).toEqual([slotOf('Esc'), slotOf('F1')].sort((a, b) => a - b))
  })

  it('gets the wording right for a single difference', async () => {
    const one = new Uint8Array(FACTORY_MATRIX)
    one.set([0, 0, 0, 0], slotOf('F1') * 4)
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)], [1, one]]))
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(q('[data-cmpout]').querySelector('.audit-row.head')!.textContent).toBe('1 клавиша отличается от слоя 1')
  })

  it('reports equality without a highlight', async () => {
    const same = new Uint8Array(FACTORY_MATRIX)
    const { calls, panel, q } = mount(new Map([[0, same], [1, same]]))
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(q('[data-cmpout]').querySelector('.audit-ok')!.textContent).toMatch(/совпадает со слоем 1/)
    expect(calls.focused.at(-1)).toBeNull()
  })

  it('says nothing when asked to compare a layer with itself', async () => {
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]))
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '0'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(q('[data-cmpout]').textContent).toBe('')
  })

  it('asks for a keyboard instead of inventing a second layer', async () => {
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), false)
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '2'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(q('[data-cmpout]').textContent).toMatch(/Подключите клавиатуру/)
    expect(calls.loaded).toEqual([])
  })

  it('cuts a long list at twelve rows and says how many are left', async () => {
    const many = new Uint8Array(FACTORY_MATRIX)
    for (const k of KEYMAP) {
      if (k.usage !== null && k.usage !== usageOf('Esc')) many.set([0, 0, usageOf('Esc'), 0], k.slot * 4)
    }
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)], [1, many]]))
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(q('[data-cmpout]').querySelectorAll('p.audit-row:not(.head)')).toHaveLength(12)
    expect(q('[data-cmpout]').textContent).toMatch(/и ещё \d+/)
  })
})

describe('active profile and knob presets', () => {
  it('names the profile the board is running', () => {
    const { q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 2)
    expect(q('[data-active]').textContent).toBe('Активный профиль: 2')
    expect(q('[data-active]').dataset.on).toBe('true')
  })

  it('warns that the matrix is edited in profile 0 while another one runs', () => {
    const { q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 2)
    expect(q('[data-profilehint]').textContent).toMatch(/Активен профиль 2/)
    expect(q('[data-profilehint]').textContent).toMatch(/в профиле 0/)
    expect(q('[data-profilehint]').className).toContain('is-warn')
  })

  it('says the edits land where they are visible when profile 0 runs', () => {
    const { q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0)
    expect(q('[data-profilehint]').className).not.toContain('is-warn') // info carries no tone
    expect(q('[data-profilehint]').textContent).toMatch(/профиле 0 - он сейчас и активен/)
  })

  it('switches the profile the select names, not the layer select', async () => {
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)], [1, new Uint8Array(FACTORY_MATRIX)]]), true, 0)
    await panel.load()
    const btn = q<HTMLButtonElement>('[data-activate]')!
    expect(btn.disabled).toBe(true) // the select already shows the running profile
    const profile = q<HTMLSelectElement>('[data-profile]')!
    profile.value = '2'
    profile.dispatchEvent(new Event('change'))
    expect(btn.disabled).toBe(false)
    expect(btn.textContent).toContain('Переключить на профиль 2')
    btn.click()
    await flush()
    expect(calls.activated).toEqual([2])
    expect(q('[data-msg]').textContent).toMatch(/отвечает профилем 2/)
    expect(q('[data-active]').textContent).toBe('Активный профиль: 2')
  })

  it('keeps a pending profile choice across a layer reload', async () => {
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)], [1, new Uint8Array(FACTORY_MATRIX)]]), true, 0)
    await panel.load()
    const profile = q<HTMLSelectElement>('[data-profile]')!
    profile.value = '3'
    profile.dispatchEvent(new Event('change'))
    await panel.load()
    expect(profile.value).toBe('3')
  })

  it('leaves the switch alone without a board', () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), false, 0)
    const btn = q<HTMLButtonElement>('[data-activate]')!
    expect(btn.disabled).toBe(true)
    btn.click()
    expect(calls.activated).toEqual([])
    expect(q('[data-msg]').textContent).toBe('')
  })

  it('writes the volume preset across the three knob slots', async () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]))
    const volume = Array.from(document.querySelectorAll<HTMLButtonElement>('#keymap [data-knobpresets] button'))
      .find((b) => b.textContent === 'Громкость')!
    volume.click()
    await flush()
    expect(calls.applied.map((a) => a.slot)).toEqual([90, 91, 92])
    expect(calls.applied.map((a) => a.quad)).toEqual([
      [3, 0, 234, 0],
      [3, 0, 233, 0],
      [3, 0, 232, 0],
    ])
    expect(q('[data-msg]').textContent).toMatch(/Крутилка: Громкость/)
  })

  it('writes the media transport preset', async () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]))
    const tracks = Array.from(document.querySelectorAll<HTMLButtonElement>('#keymap [data-knobpresets] button'))
      .find((b) => b.textContent === 'Треки')!
    tracks.click()
    await flush()
    expect(calls.applied.map((a) => a.quad)).toEqual([
      [3, 0, 198, 0],
      [3, 0, 197, 0],
      [3, 0, 205, 0],
    ])
    expect(q('[data-msg]').textContent).toMatch(/Треки/)
  })

  it('refuses a preset without a board', () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), false)
    const volume = document.querySelector<HTMLButtonElement>('#keymap [data-knobpresets] button')!
    volume.click()
    expect(calls.applied).toEqual([])
    expect(q('[data-msg]').textContent).toMatch(/Подключите/)
  })
})
