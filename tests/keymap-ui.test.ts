// @vitest-environment jsdom
// The audit section of the layout panel is the only part of this tab that reads
// the board back and judges it, so it is driven here on the panel's own markup:
// conflict rows, the deck highlight they own, and the layer comparison.
import { describe, expect, it } from 'vitest'
import { bindingLabel, diffMatrices, FACTORY_MATRIX, type KeySystem } from '../src/protocol/keymap'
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
  loadedFn: Array<{ fnIndex: number; system: KeySystem }>
  focused: Array<number[] | null>
  /** every quad the panel asked the board to store, in write order */
  applied: Array<{ layer: number; slot: number; quad: number[] }>
  appliedFn: Array<{ fnIndex: number; system: KeySystem; slot: number; quad: number[] }>
  activated: number[]
  kbOptions: number
}

interface MountOptions {
  /** Omit active to use the editable defaults win/Fn 0. Provide it explicitly
   *  to test unknown and unsupported hardware values. */
  active?: { system: KeySystem | undefined; fnIndex: number | undefined }
  fnLayers?: Map<string, Uint8Array>
  load?: (layer: number) => Promise<Uint8Array>
  loadFn?: (fnIndex: number, system: KeySystem) => Promise<Uint8Array>
  apply?: (layer: number, slot: number, quad: [number, number, number, number]) => Promise<void>
  applyFn?: (fnIndex: number, system: KeySystem, slot: number, quad: [number, number, number, number]) => Promise<void>
}

const fnKey = (fnIndex: number, system: KeySystem) => `${fnIndex}:${system}`

function mount(layers: Map<number, Uint8Array>, ready = true, active = 0, options: MountOptions = {}) {
  document.body.innerHTML = '<section id="keymap"></section>'
  const calls: Calls = { loaded: [], loadedFn: [], focused: [], applied: [], appliedFn: [], activated: [], kbOptions: 0 }
  let running = active
  const activeValues = options.active ?? { system: 'win' as KeySystem, fnIndex: 0 }
  const fnLayers = options.fnLayers ?? new Map<string, Uint8Array>()
  const hooks: KeymapHooks & { setKbOption: () => Promise<void> } = {
    ready: () => ready,
    load: async (layer) => {
      calls.loaded.push(layer)
      if (options.load) return options.load(layer)
      const m = layers.get(layer)
      if (!m) throw new Error(`no layer ${layer}`)
      return new Uint8Array(m)
    },
    apply: async (layer, slot, quad) => {
      calls.applied.push({ layer, slot, quad: [...quad] })
      if (options.apply) return options.apply(layer, slot, quad)
    },
    loadFn: async (fnIndex, system) => {
      calls.loadedFn.push({ fnIndex, system })
      if (options.loadFn) return options.loadFn(fnIndex, system)
      const m = fnLayers.get(fnKey(fnIndex, system))
      if (!m) throw new Error(`no FN layer ${fnKey(fnIndex, system)}`)
      return new Uint8Array(m)
    },
    applyFn: async (fnIndex, system, slot, quad) => {
      calls.appliedFn.push({ fnIndex, system, slot, quad: [...quad] })
      if (options.applyFn) return options.applyFn(fnIndex, system, slot, quad)
    },
    focusGroup: (slots) => calls.focused.push(slots ? [...slots] : null),
    activeProfile: () => running,
    setActiveProfile: async (index) => {
      calls.activated.push(index)
      running = index
    },
    activeSystem: () => activeValues.system,
    activeFnIndex: () => activeValues.fnIndex,
    setKbOption: async () => {
      calls.kbOptions++
    },
  }
  const panel = createKeymapPanel(document.getElementById('keymap')!, hooks)
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`#keymap ${sel}`)!
  return { calls, panel, q, hooks }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

const matrixWithUsage = (usage: number): Uint8Array => {
  const matrix = new Uint8Array(FACTORY_MATRIX)
  matrix.set([0, 0, usage, 0], slotOf('Esc') * 4)
  return matrix
}

const change = <T extends HTMLElement>(element: T, value: string) => {
  if (element instanceof HTMLSelectElement) element.value = value
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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

describe('async read ownership', () => {
  it('keeps an explicit load fresh when comparisons repaint while it is pending', async () => {
    const reads: Array<{ layer: number; resolve: (matrix: Uint8Array) => void }> = []
    const fresh = new Uint8Array(FACTORY_MATRIX)
    fresh.set([0, 0, usageOf('F2'), 0], slotOf('Esc') * 4)
    fresh.set([0, 0, usageOf('Esc'), 0], slotOf('Tab') * 4)
    fresh.set([0, 0, usageOf('Esc'), 0], slotOf('F1') * 4)
    fresh.set([0, 0, usageOf('F3'), 0], 92 * 4)
    const { calls, panel, q } = mount(new Map<number, Uint8Array>(), true, 0, {
      load: (layer) => {
        const read = deferred<Uint8Array>()
        reads.push({ layer, resolve: read.resolve })
        return read.promise
      },
    })

    const loading = panel.load()
    change(q<HTMLSelectElement>('[data-cmp]'), '1')
    panel.select(slotOf('Esc'))
    panel.repaintProfile()
    expect(reads.map((read) => read.layer)).toEqual([0, 0, 0, 0])

    // Let the newest comparison finish before the explicit load responds.
    reads[3]!.resolve(new Uint8Array(FACTORY_MATRIX))
    await flush()
    expect(reads).toHaveLength(5)
    expect(reads[4]!.layer).toBe(1)
    reads[4]!.resolve(otherLayer())
    await flush()
    expect(q('[data-cmpout]').textContent).toBe('')

    reads[0]!.resolve(fresh)
    await loading
    await flush()
    const freshOutput = q('[data-cmpout]').textContent
    const freshFocus = calls.focused.at(-1)
    expect(freshOutput).toMatch(/отличаются/)
    expect(freshFocus).not.toBeNull()

    reads[1]!.resolve(new Uint8Array(FACTORY_MATRIX))
    reads[2]!.resolve(new Uint8Array(FACTORY_MATRIX))
    await flush()

    expect(q('[data-cmpout]').textContent).toBe(freshOutput)
    expect(calls.focused.at(-1)).toEqual(freshFocus)
    expect(q('[data-sel]').textContent).toContain(`сейчас: ${bindingLabel({ type: 'key', usage: usageOf('F2') })}`)
    expect(q('[data-conflicts]').textContent).toMatch(/Esc/)
    expect(q('[data-knob]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F3') }))
  })

  it('keeps the fresh comparison when an older read finishes after a reload', async () => {
    const layers = new Map<number, Uint8Array>([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, otherLayer()],
    ])
    const reads: Array<{ layer: number; resolve: (matrix: Uint8Array) => void }> = []
    let defer = false
    const fresh = new Uint8Array(FACTORY_MATRIX)
    fresh.set([0, 0, usageOf('F2'), 0], slotOf('Esc') * 4)
    fresh.set([0, 0, usageOf('Esc'), 0], slotOf('Tab') * 4)
    fresh.set([0, 0, usageOf('Esc'), 0], slotOf('F1') * 4)
    fresh.set([0, 0, usageOf('F3'), 0], 92 * 4)
    const { calls, panel, q } = mount(layers, true, 0, {
      load: (layer) => {
        if (!defer) return Promise.resolve(new Uint8Array(layers.get(layer)!))
        const read = deferred<Uint8Array>()
        reads.push({ layer, resolve: read.resolve })
        return read.promise
      },
    })

    // Prime both normal layers, then leave the comparison selected.
    await panel.load()
    change(q<HTMLSelectElement>('[data-cmp]'), '1')
    await flush()
    await flush()
    expect(calls.loaded).toEqual([0, 1])

    // This comparison reads layer 0 while an explicit load owns it. A newer
    // explicit load and comparison then complete using the cached matrices.
    defer = true
    const oldLoading = panel.load()
    panel.repaintProfile()
    expect(reads.map((read) => read.layer)).toEqual([0, 0])
    const freshLoading = panel.load()
    expect(reads.map((read) => read.layer)).toEqual([0, 0, 0])
    reads[2]!.resolve(fresh)
    await freshLoading
    await flush()
    panel.select(slotOf('Esc'))
    await flush()

    const freshOutput = q('[data-cmpout]').textContent
    const freshFocus = calls.focused.at(-1)
    expect(freshOutput).toMatch(/отличаются/)
    expect(freshFocus).not.toBeNull()

    // Resolve the old comparison only now: it must not replace the fresh
    // comparison output or steal the highlight back.
    reads[1]!.resolve(new Uint8Array(otherLayer()))
    reads[0]!.resolve(new Uint8Array(FACTORY_MATRIX))
    await oldLoading
    await flush()

    expect(q('[data-cmpout]').textContent).toBe(freshOutput)
    expect(calls.focused.at(-1)).toEqual(freshFocus)
    expect(q('[data-sel]').textContent).toContain(`сейчас: ${bindingLabel({ type: 'key', usage: usageOf('F2') })}`)
    expect(q('[data-conflicts]').textContent).toMatch(/Esc/)
    expect(q('[data-knob]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F3') }))
  })

  it('refreshes a selected comparison when an abandoned reload settles', async () => {
    const layers = new Map<number, Uint8Array>([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, otherLayer()],
    ])
    const abandoned = deferred<Uint8Array>()
    let deferLayer0 = false
    const { calls, panel, q } = mount(layers, true, 0, {
      load: (layer) => {
        if (layer === 0 && deferLayer0) {
          deferLayer0 = false
          return abandoned.promise
        }
        return Promise.resolve(new Uint8Array(layers.get(layer)!))
      },
    })

    // Layer 0 is cached before its explicit reload is abandoned by a layer
    // switch. The comparison read made while that reload is pending cannot
    // paint, so settling the reload must revisit the current layer 1 context.
    await panel.load()
    deferLayer0 = true
    const loading = panel.load()
    change(q<HTMLSelectElement>('[data-layer]'), '1')
    await flush()
    change(q<HTMLSelectElement>('[data-cmp]'), '0')
    await flush()
    expect(q('[data-cmpout]').textContent).toBe('')
    expect(calls.focused.at(-1)).toBeNull()

    // This stale response must not be cached or rendered as layer 1. The fresh
    // comparison is layer 1 against the cached factory layer 0.
    abandoned.resolve(otherLayer())
    await loading
    await flush()

    expect(q('[data-cmpout]').querySelector('.audit-row.head')!.textContent)
      .toBe('2 клавиши отличаются от слоя 0')
    expect(calls.focused.at(-1)).toEqual([slotOf('Esc'), slotOf('F1')].sort((a, b) => a - b))
  })

  it('does not rerender an unrelated abandoned load or steal conflict focus', async () => {
    const layers = new Map<number, Uint8Array>([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, conflicting()],
      [2, otherLayer()],
    ])
    const abandoned = deferred<Uint8Array>()
    let deferLayer0 = false
    const { calls, panel, q } = mount(layers, true, 0, {
      load: (layer) => {
        if (layer === 0 && deferLayer0) {
          deferLayer0 = false
          return abandoned.promise
        }
        return Promise.resolve(new Uint8Array(layers.get(layer)!))
      },
    })

    await panel.load()
    deferLayer0 = true
    const oldLoading = panel.load()
    change(q<HTMLSelectElement>('[data-layer]'), '1')
    await flush()
    change(q<HTMLSelectElement>('[data-cmp]'), '2')
    await flush()
    const conflict = q<HTMLButtonElement>('[data-conflicts] button.audit-row')!
    conflict.click()
    const conflictFocus = [slotOf('Esc'), slotOf('Tab')]
    expect(calls.focused.at(-1)).toEqual(conflictFocus)
    const comparisonOutput = q('[data-cmpout]').textContent

    // Layer 0 is unrelated to the current 1↔2 comparison. Its late response
    // must not repaint that comparison or take the highlight from the conflict.
    abandoned.resolve(new Uint8Array(FACTORY_MATRIX))
    await oldLoading
    await flush()

    expect(calls.focused.at(-1)).toEqual(conflictFocus)
    expect(q('[data-cmpout]').textContent).toBe(comparisonOutput)
    expect(q<HTMLButtonElement>('[data-conflicts] button.audit-row')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('retires stale comparison output during a write and paints the deferred read-back', async () => {
    const layers = new Map<number, Uint8Array>([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, otherLayer()],
    ])
    const write = deferred<void>()
    const readBack = deferred<Uint8Array>()
    const fresh = matrixWithUsage(usageOf('F2'))
    let deferReadBack = false
    const { calls, panel, q } = mount(layers, true, 0, {
      load: (layer) => {
        if (layer === 0 && deferReadBack) return readBack.promise
        return Promise.resolve(new Uint8Array(layers.get(layer)!))
      },
      apply: () => write.promise,
    })

    await panel.load()
    panel.select(slotOf('Esc'))
    change(q<HTMLSelectElement>('[data-cmp]'), '1')
    await flush()
    await flush()
    const staleFocus = calls.focused.at(-1)
    expect(staleFocus).not.toBeNull()
    expect(q('[data-cmpout]').textContent).not.toBe('')

    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    expect(calls.applied).toHaveLength(1)
    expect(q('[data-cmpout]').textContent).toBe('')
    expect(calls.focused.at(-1)).not.toEqual(staleFocus)

    // A background repaint while the write is pending must not read and cache
    // the old layer as comparison data.
    panel.repaintProfile()
    await flush()
    expect(q('[data-cmpout]').textContent).toBe('')

    deferReadBack = true
    write.resolve(undefined)
    await flush()
    await flush()
    readBack.resolve(fresh)
    await flush()
    await flush()

    const expected = diffMatrices(fresh, otherLayer()).map((d) => d.slot).sort((a, b) => a - b)
    expect(q('[data-cmpout]').querySelector('.audit-row.head')!.textContent).toContain(`${expected.length}`)
    expect(calls.focused.at(-1)).toEqual(expected)
  })

  it('serializes overlapping writes and reloads the last queued value', async () => {
    const firstWrite = deferred<void>()
    const secondWrite = deferred<void>()
    const device = new Uint8Array(FACTORY_MATRIX)
    const { calls, panel, q } = mount(new Map([[0, device]]), true, 0, {
      load: () => Promise.resolve(new Uint8Array(device)),
      apply: async (_layer, _slot, quad) => {
        await (quad[2] === 232 ? firstWrite.promise : secondWrite.promise)
        device.set(quad, slotOf('Esc') * 4)
      },
    })

    await panel.load()
    panel.select(slotOf('Esc'))
    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    expect(calls.applied).toHaveLength(1)

    q<HTMLSelectElement>('[data-cardmedia]').value = '233'
    q<HTMLButtonElement>('[data-write-media]').click()
    expect(calls.applied).toHaveLength(1)

    // Resolve the queued write first: it still must not overtake the active
    // write, and the final read-back must contain the last queued quad.
    secondWrite.resolve(undefined)
    await flush()
    expect(calls.applied).toHaveLength(1)
    firstWrite.resolve(undefined)
    await flush()
    await flush()

    expect(calls.applied.map((write) => write.quad[2])).toEqual([232, 233])
    expect(calls.loaded).toEqual([0, 0, 0])
    expect([...device.subarray(slotOf('Esc') * 4, slotOf('Esc') * 4 + 4)]).toEqual([3, 0, 233, 0])
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'consumer', usage: 233 }))
  })

  it('keeps a deferred read for the current layer when a queued write targets another layer', async () => {
    const firstWrite = deferred<void>()
    const queuedWrite = deferred<void>()
    const layer2Read = deferred<Uint8Array>()
    const fresh = matrixWithUsage(usageOf('F3'))
    const layers = new Map<number, Uint8Array>([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, otherLayer()],
      [2, fresh],
    ])
    let deferLayer2 = false
    const { calls, panel, q } = mount(layers, true, 0, {
      load: (layer) => {
        if (layer === 2 && deferLayer2) return layer2Read.promise
        return Promise.resolve(new Uint8Array(layers.get(layer)!))
      },
      apply: (layer) => layer === 0 ? firstWrite.promise : queuedWrite.promise,
    })

    await expect(panel.load()).resolves.toBe(true)
    panel.select(slotOf('Esc'))
    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    expect(calls.applied.map((write) => write.layer)).toEqual([0])

    change(q<HTMLSelectElement>('[data-layer]'), '1')
    await flush()
    q<HTMLSelectElement>('[data-cardmedia]').value = '233'
    q<HTMLButtonElement>('[data-write-media]').click()
    expect(calls.applied.map((write) => write.layer)).toEqual([0])

    deferLayer2 = true
    change(q<HTMLSelectElement>('[data-layer]'), '2')
    await flush()
    expect(calls.loaded).toEqual([0, 1, 2])
    expect(q('[data-msg]').textContent).toContain('Чтение слоя…')

    firstWrite.resolve(undefined)
    await flush()
    await flush()
    expect(calls.applied.map((write) => write.layer)).toEqual([0, 1])
    queuedWrite.resolve(undefined)
    await flush()
    await flush()

    layer2Read.resolve(new Uint8Array(fresh))
    await flush()
    await flush()

    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F3') }))
    expect(q('[data-msg]').textContent).not.toContain('Чтение слоя…')
  })

  it('leaves a rejected post-write reload error visible', async () => {
    const reload = deferred<Uint8Array>()
    let deferReload = false
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      load: () => deferReload
        ? reload.promise
        : Promise.resolve(new Uint8Array(FACTORY_MATRIX)),
    })

    await expect(panel.load()).resolves.toBe(true)
    panel.select(slotOf('Esc'))
    deferReload = true
    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    await flush()
    expect(calls.loaded).toEqual([0, 0])

    reload.reject(new Error('reload refused'))
    await flush()
    await flush()

    expect(q('[data-msg]').textContent).toMatch(/Ошибка: reload refused/)
    expect(q('[data-msg]').textContent).not.toContain('Назначение записано ✓')
  })

  it('refreshes an affected comparison after a write whose original layer is no longer active', async () => {
    const layers = new Map<number, Uint8Array>([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, otherLayer()],
    ])
    const write = deferred<void>()
    const readBack = deferred<Uint8Array>()
    const fresh = matrixWithUsage(usageOf('F2'))
    let deferReadBack = false
    const { calls, panel, q } = mount(layers, true, 0, {
      load: (layer) => {
        if (layer === 0 && deferReadBack) return readBack.promise
        return Promise.resolve(new Uint8Array(layers.get(layer)!))
      },
      apply: () => write.promise,
    })

    await panel.load()
    panel.select(slotOf('Esc'))
    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    change(q<HTMLSelectElement>('[data-layer]'), '1')
    await flush()
    change(q<HTMLSelectElement>('[data-cmp]'), '0')
    await flush()
    await flush()
    expect(q('[data-cmpout]').textContent).toBe('')

    // The old implementation can paint the pre-write layer here. The fixed
    // panel waits for the write and then refreshes this affected 1↔0 comparison.
    deferReadBack = true
    write.resolve(undefined)
    await flush()
    await flush()
    readBack.resolve(fresh)
    await flush()
    await flush()

    const expected = diffMatrices(fresh, otherLayer()).map((d) => d.slot).sort((a, b) => a - b)
    expect(q('[data-cmpout]').querySelector('.audit-row.head')!.textContent).toContain(`${expected.length}`)
    expect(calls.focused.at(-1)).toEqual(expected)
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

  it('does not announce a profile switch when its reload is rejected', async () => {
    const reload = deferred<Uint8Array>()
    let deferReload = false
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      load: () => deferReload
        ? reload.promise
        : Promise.resolve(new Uint8Array(FACTORY_MATRIX)),
    })

    await expect(panel.load()).resolves.toBe(true)
    const profile = q<HTMLSelectElement>('[data-profile]')!
    profile.value = '2'
    profile.dispatchEvent(new Event('change'))
    deferReload = true
    q<HTMLButtonElement>('[data-activate]').click()
    await flush()
    expect(calls.activated).toEqual([2])
    expect(calls.loaded).toEqual([0, 0])

    reload.reject(new Error('profile reload refused'))
    await flush()
    await flush()

    expect(q('[data-msg]').textContent).toMatch(/Ошибка: profile reload refused/)
    expect(q('[data-msg]').textContent).not.toMatch(/отвечает профилем 2 ✓/)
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

  it('requires an explicit type choice for a canonical macro knob quad', async () => {
    const matrix = new Uint8Array(FACTORY_MATRIX)
    matrix.set([9, 0, 7, 0], 92 * 4)
    const { calls, panel, q } = mount(new Map([[0, matrix]]))
    await panel.load()
    const row = Array.from(q<HTMLElement>('[data-knob]').querySelectorAll<HTMLElement>('.knobrow'))
      .find((row) => row.querySelector('select')?.getAttribute('aria-label')?.includes('Нажатие крутилки'))!
    const kind = row.querySelector<HTMLSelectElement>('select[aria-label$="тип"]')!
    const value = row.querySelector<HTMLSelectElement>('select[aria-label$="значение"]')!
    const write = row.querySelector<HTMLButtonElement>('button')!
    expect(kind.value).toBe('')
    expect(value.value).toBe('')
    expect(write.disabled).toBe(true)
    write.click()
    expect(calls.applied).toEqual([])

    kind.value = 'key'
    kind.dispatchEvent(new Event('change'))
    value.value = ''
    value.dispatchEvent(new Event('change'))
    expect(write.disabled).toBe(true)
    write.click()
    expect(calls.applied).toEqual([])
  })

  it.each([
    { name: 'key', quad: [0, 0, 50, 0] as [number, number, number, number], kind: 'key', usage: 50 },
    { name: 'consumer', quad: [3, 0, 199, 0] as [number, number, number, number], kind: 'consumer', usage: 199 },
  ])('keeps the current unlisted $name usage and guards an empty value', async ({ quad, kind: kindValue, usage }) => {
    const matrix = new Uint8Array(FACTORY_MATRIX)
    matrix.set(quad, 92 * 4)
    const { calls, panel, q } = mount(new Map([[0, matrix]]))
    await panel.load()
    const row = Array.from(q<HTMLElement>('[data-knob]').querySelectorAll<HTMLElement>('.knobrow'))
      .find((row) => row.querySelector('select')?.getAttribute('aria-label')?.includes('Нажатие крутилки'))!
    const kind = row.querySelector<HTMLSelectElement>('select[aria-label$="тип"]')!
    const value = row.querySelector<HTMLSelectElement>('select[aria-label$="значение"]')!
    const write = row.querySelector<HTMLButtonElement>('button')!
    expect(kind.value).toBe(kindValue)
    expect(value.value).toBe(String(usage))
    expect(Array.from(value.options).some((option) => option.value === String(usage))).toBe(true)

    value.value = ''
    value.dispatchEvent(new Event('change'))
    expect(write.disabled).toBe(true)
    write.click()
    expect(calls.applied).toEqual([])
  })

  it('requires an explicit choice for an unknown knob quad', async () => {
    const matrix = new Uint8Array(FACTORY_MATRIX)
    matrix.set([10, 14, 0, 0], 92 * 4)
    const { calls, panel, q } = mount(new Map([[0, matrix]]))
    await panel.load()
    const row = Array.from(q<HTMLElement>('[data-knob]').querySelectorAll<HTMLElement>('.knobrow'))
      .find((row) => row.querySelector('select')?.getAttribute('aria-label')?.includes('Нажатие крутилки'))!
    const kind = row.querySelector<HTMLSelectElement>('select[aria-label$="тип"]')!
    const write = row.querySelector<HTMLButtonElement>('button')!
    expect(kind.value).toBe('')
    expect(kind.options[0]?.textContent).toBe('Выберите тип')
    expect(write.disabled).toBe(true)
    write.click()
    expect(calls.applied).toEqual([])

    kind.value = 'forbidden'
    kind.dispatchEvent(new Event('change'))
    expect(write.disabled).toBe(false)
    write.click()
    await flush()
    expect(calls.applied).toEqual([{ layer: 0, slot: 92, quad: [0, 0, 0, 0] }])
  })

  it.each([
    { name: 'noncanonical forbidden [0,0,3,0]', quad: [0, 0, 3, 0] as [number, number, number, number] },
    { name: 'noncanonical forbidden [255,255,255,255]', quad: [255, 255, 255, 255] as [number, number, number, number] },
    { name: 'noncanonical macro type', quad: [9, 3, 7, 0] as [number, number, number, number] },
    { name: 'noncanonical macro layer', quad: [9, 0, 7, 1] as [number, number, number, number] },
  ])('requires an explicit choice for $name', async ({ quad }) => {
    const matrix = new Uint8Array(FACTORY_MATRIX)
    matrix.set(quad, 92 * 4)
    const { calls, panel, q } = mount(new Map([[0, matrix]]))
    await panel.load()
    const row = Array.from(q<HTMLElement>('[data-knob]').querySelectorAll<HTMLElement>('.knobrow'))
      .find((row) => row.querySelector('select')?.getAttribute('aria-label')?.includes('Нажатие крутилки'))!
    const kind = row.querySelector<HTMLSelectElement>('select[aria-label$="тип"]')!
    const value = row.querySelector<HTMLSelectElement>('select[aria-label$="значение"]')!
    const write = row.querySelector<HTMLButtonElement>('button')!
    expect(kind.value).toBe('')
    expect(kind.options[0]?.textContent).toBe('Выберите тип')
    expect(write.disabled).toBe(true)
    write.click()
    expect(calls.applied).toEqual([])

    kind.value = 'key'
    kind.dispatchEvent(new Event('change'))
    value.value = String(usageOf('Esc'))
    expect(write.disabled).toBe(false)
    write.click()
    await flush()
    expect(calls.applied).toEqual([{ layer: 0, slot: 92, quad: [0, 0, usageOf('Esc'), 0] }])
  })
})

describe('normal and FN editing contexts', () => {
  it('adds one mode selector and keeps the normal layer 2 label distinct', async () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      active: { system: 'mac', fnIndex: 1 },
    })
    expect(q<HTMLSelectElement>('[data-mode]').options).toHaveLength(2)
    expect(q<HTMLSelectElement>('[data-layer] option[value="2"]').textContent).toBe('Слой 2')
    expect(q<HTMLElement>('[data-profile-controls]').hidden).toBe(false)

    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(q<HTMLElement>('[data-fn-controls]').hidden).toBe(false)
    expect(q<HTMLElement>('[data-normal-layer]').hidden).toBe(true)
    expect(q<HTMLElement>('[data-profile-controls]').hidden).toBe(true)
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('1')
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('mac')
    expect(q('[data-active-system]').textContent).toContain('Mac')
    expect(q('[data-active-fn-index]').textContent).toContain('1')
    expect(q('[data-fn-hint]').textContent).toMatch(/KBOPTION/)
    expect(q('[data-fn-hint]').textContent).toMatch(/физический/)
    expect(calls.kbOptions).toBe(0)
    expect(calls.loadedFn).toEqual([{ fnIndex: 1, system: 'mac' }])
  })

  it('keeps normal and FN matrices isolated while routing reads by context', async () => {
    const normal0 = matrixWithUsage(usageOf('Esc'))
    const normal1 = matrixWithUsage(usageOf('Tab'))
    const win0 = matrixWithUsage(usageOf('F1'))
    const mac0 = matrixWithUsage(usageOf('F2'))
    const win1 = matrixWithUsage(usageOf('F3'))
    const fnLayers = new Map([
      [fnKey(0, 'win'), win0],
      [fnKey(0, 'mac'), mac0],
      [fnKey(1, 'win'), win1],
    ])
    const { calls, panel, q } = mount(new Map([[0, normal0], [1, normal1]]), true, 0, { fnLayers })
    await panel.load()
    panel.select(slotOf('Esc'))
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('Esc') }))

    change(q<HTMLSelectElement>('[data-layer]'), '1')
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('Tab') }))

    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F1') }))
    change(q<HTMLSelectElement>('[data-fn-system]'), 'mac')
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))
    change(q<HTMLSelectElement>('[data-fn-index]'), '1')
    await flush()
    // Fn 1 has no Mac matrix in this fixture; the old Mac 0 value must not be
    // presented as the new context.
    expect(q('[data-sel]').textContent).not.toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))
    change(q<HTMLSelectElement>('[data-fn-system]'), 'win')
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F3') }))
    expect(calls.loadedFn).toEqual([
      { fnIndex: 0, system: 'win' },
      { fnIndex: 0, system: 'mac' },
      { fnIndex: 1, system: 'mac' },
      { fnIndex: 1, system: 'win' },
    ])
    expect(calls.loaded).toEqual([0, 1])
  })

  it('does not invalidate a cached normal comparison layer in FN mode', async () => {
    const { calls, panel, q } = mount(new Map([
      [0, new Uint8Array(FACTORY_MATRIX)],
      [1, otherLayer()],
    ]), true, 0, {
      fnLayers: new Map([[fnKey(0, 'win'), new Uint8Array(FACTORY_MATRIX)]]),
    })
    await panel.load()
    const cmp = q<HTMLSelectElement>('[data-cmp]')
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    await flush()
    expect(calls.loaded.filter((layer) => layer === 1)).toHaveLength(1)

    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    change(q<HTMLSelectElement>('[data-mode]'), 'normal')
    await flush()
    await flush()
    cmp.value = '-1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    cmp.value = '1'
    cmp.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    await flush()
    expect(calls.loaded.filter((layer) => layer === 1)).toHaveLength(1)
  })

  it('routes selected-key writes and knob presets to the captured FN context', async () => {
    const fnLayers = new Map([[fnKey(1, 'mac'), matrixWithUsage(usageOf('F1'))]])
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      active: { system: 'mac', fnIndex: 1 },
      fnLayers,
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    panel.select(slotOf('Esc'))
    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    await flush()
    await flush()
    expect(calls.appliedFn[0]).toMatchObject({ fnIndex: 1, system: 'mac', slot: slotOf('Esc') })
    expect(calls.applied).toEqual([])

    const volume = Array.from(q<HTMLElement>('[data-knobpresets]').querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent === 'Громкость')!
    volume.click()
    await flush()
    await flush()
    expect(calls.appliedFn.slice(1).map((write) => write.slot)).toEqual([90, 91, 92])
    expect(calls.appliedFn.slice(1).every((write) => write.fnIndex === 1 && write.system === 'mac')).toBe(true)
    expect(calls.applied).toEqual([])
  })

  it('preserves touched FN choices across a background reload', async () => {
    const active: { system: KeySystem | undefined; fnIndex: number | undefined } = { system: 'win', fnIndex: 0 }
    const fnLayers = new Map([
      [fnKey(0, 'win'), matrixWithUsage(usageOf('F1'))],
      [fnKey(1, 'mac'), matrixWithUsage(usageOf('F2'))],
    ])
    const { calls, q, panel } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, { active, fnLayers })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    change(q<HTMLSelectElement>('[data-fn-system]'), 'mac')
    await flush()
    change(q<HTMLSelectElement>('[data-fn-index]'), '1')
    await flush()
    active.system = 'win'
    active.fnIndex = 0
    await panel.load()
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('mac')
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('1')
    const reads = calls.loadedFn.length
    panel.repaintProfile()
    await flush()
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('mac')
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('1')
    expect(calls.loadedFn).toHaveLength(reads)
  })

  it('detects an active FN change after a passive render', async () => {
    const active: { system: KeySystem | undefined; fnIndex: number | undefined } = { system: 'win', fnIndex: 0 }
    const win = matrixWithUsage(usageOf('F1'))
    const mac = matrixWithUsage(usageOf('F2'))
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      active,
      fnLayers: new Map([
        [fnKey(0, 'win'), win],
        [fnKey(0, 'mac'), mac],
      ]),
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(calls.loadedFn).toEqual([{ fnIndex: 0, system: 'win' }])

    active.system = 'mac'
    panel.select(slotOf('Esc'))
    panel.repaintProfile()
    await flush()
    await flush()

    expect(calls.loadedFn).toEqual([
      { fnIndex: 0, system: 'win' },
      { fnIndex: 0, system: 'mac' },
    ])
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('mac')
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))
  })

  it('reloads an untouched FN context after a snapshot-style active-value repaint', async () => {
    const active: { system: KeySystem | undefined; fnIndex: number | undefined } = { system: 'win', fnIndex: 0 }
    const fnLayers = new Map([
      [fnKey(0, 'win'), matrixWithUsage(usageOf('F1'))],
      [fnKey(1, 'mac'), matrixWithUsage(usageOf('F2'))],
    ])
    const { calls, q, panel } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, { active, fnLayers })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    panel.select(slotOf('Esc'))
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F1') }))

    active.system = 'mac'
    active.fnIndex = 1
    panel.repaintProfile()
    await flush()
    await flush()
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('mac')
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('1')
    expect(calls.loadedFn).toEqual([
      { fnIndex: 0, system: 'win' },
      { fnIndex: 1, system: 'mac' },
    ])
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))

    active.system = 'ios'
    active.fnIndex = 2
    const reads = calls.loadedFn.length
    panel.repaintProfile()
    await flush()
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('')
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('')
    expect(calls.loadedFn).toHaveLength(reads)
  })

  it('ignores a pending FN response after the context changes', async () => {
    const first = deferred<Uint8Array>()
    let firstWinRead = true
    const win0 = matrixWithUsage(usageOf('F1'))
    const mac0 = matrixWithUsage(usageOf('F2'))
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      active: { system: 'win', fnIndex: 0 },
      fnLayers: new Map([[fnKey(0, 'win'), win0], [fnKey(0, 'mac'), mac0]]),
      loadFn: (fnIndex, system) => {
        if (firstWinRead && fnIndex === 0 && system === 'win') {
          firstWinRead = false
          return first.promise
        }
        return Promise.resolve(new Uint8Array(fnKey(fnIndex, system) === fnKey(0, 'mac') ? mac0 : win0))
      },
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    change(q<HTMLSelectElement>('[data-fn-system]'), 'mac')
    await flush()
    await flush()
    panel.select(slotOf('Esc'))
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))

    first.resolve(win0)
    await flush()
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))
    expect(q('[data-sel]').textContent).not.toContain(bindingLabel({ type: 'key', usage: usageOf('F1') }))
  })

  it('does not reload another FN context when a write finishes late', async () => {
    const write = deferred<void>()
    const fnLayers = new Map([
      [fnKey(0, 'win'), matrixWithUsage(usageOf('F1'))],
      [fnKey(0, 'mac'), matrixWithUsage(usageOf('F2'))],
    ])
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      fnLayers,
      applyFn: () => write.promise,
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    panel.select(slotOf('Esc'))
    q<HTMLButtonElement>('[data-write-media]').click()
    change(q<HTMLSelectElement>('[data-fn-system]'), 'mac')
    await flush()
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))

    write.resolve(undefined)
    await flush()
    await flush()
    expect(calls.appliedFn[0]).toMatchObject({ fnIndex: 0, system: 'win' })
    expect(calls.loadedFn).toEqual([
      { fnIndex: 0, system: 'win' },
      { fnIndex: 0, system: 'mac' },
    ])
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))
  })

  it('reloads the written FN context when Win → Mac → Win returns before the write settles', async () => {
    const write = deferred<void>()
    const replacementWinRead = deferred<Uint8Array>()
    const initialWin = matrixWithUsage(usageOf('F1'))
    const mac = matrixWithUsage(usageOf('F2'))
    const freshWin = matrixWithUsage(usageOf('F3'))
    let winReads = 0
    let writeSettled = false
    const loadsAfterSettle: Array<{ fnIndex: number; system: KeySystem }> = []
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      loadFn: (fnIndex, system) => {
        if (writeSettled) loadsAfterSettle.push({ fnIndex, system })
        if (fnIndex === 0 && system === 'win') {
          winReads++
          if (winReads === 2) return replacementWinRead.promise
          if (winReads >= 3) return Promise.resolve(new Uint8Array(freshWin))
        }
        return Promise.resolve(new Uint8Array(system === 'mac' ? mac : initialWin))
      },
      applyFn: async () => {
        await write.promise
        writeSettled = true
      },
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    panel.select(slotOf('Esc'))
    q<HTMLSelectElement>('[data-cardmedia]').value = '232'
    q<HTMLButtonElement>('[data-write-media]').click()
    change(q<HTMLSelectElement>('[data-fn-system]'), 'mac')
    await flush()
    await flush()
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))

    // Return to the written context while its write is still pending. This
    // replacement read must not own the cache after the write settles.
    change(q<HTMLSelectElement>('[data-fn-system]'), 'win')
    await flush()
    expect(calls.loadedFn).toEqual([
      { fnIndex: 0, system: 'win' },
      { fnIndex: 0, system: 'mac' },
      { fnIndex: 0, system: 'win' },
    ])
    expect(q('[data-msg]').textContent).toContain('Чтение Fn-слоя…')

    write.resolve(undefined)
    await flush()
    await flush()
    replacementWinRead.resolve(new Uint8Array(initialWin))
    await flush()
    await flush()

    expect(loadsAfterSettle).toEqual([{ fnIndex: 0, system: 'win' }])
    expect(calls.loadedFn).toEqual([
      { fnIndex: 0, system: 'win' },
      { fnIndex: 0, system: 'mac' },
      { fnIndex: 0, system: 'win' },
      { fnIndex: 0, system: 'win' },
    ])
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F3') }))
    expect(q('[data-msg]').textContent).not.toContain('Чтение Fn-слоя…')
  })

  it('shows unknown and unsupported active values without choosing Win or Fn 0', async () => {
    const active: { system: KeySystem | undefined; fnIndex: number | undefined } = { system: undefined, fnIndex: undefined }
    const { calls, q, panel } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, { active })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(q('[data-active-system]').textContent).toMatch(/неизвестен/)
    expect(q('[data-active-fn-index]').textContent).toMatch(/неизвестен/)
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('')
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('')
    expect(calls.loadedFn).toEqual([])

    active.system = 'ios'
    active.fnIndex = 2
    panel.repaintProfile()
    expect(q('[data-active-system]').textContent).toMatch(/iOS.*не поддерживается/)
    expect(q('[data-active-fn-index]').textContent).toMatch(/неподдерживается.*2/)
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('')
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('')
  })

  it('does not treat a blank Fn index as Fn 0 when the active system is valid', async () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      active: { system: 'win', fnIndex: 2 },
      fnLayers: new Map([[fnKey(0, 'win'), new Uint8Array(FACTORY_MATRIX)]]),
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(q<HTMLSelectElement>('[data-fn-index]').value).toBe('')
    expect(q<HTMLSelectElement>('[data-fn-system]').value).toBe('win')
    expect(calls.loadedFn).toEqual([])
  })

  it('hides the profile hint in FN mode and restores it in normal mode', async () => {
    const { q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 2)
    const hint = q<HTMLElement>('[data-profilehint]')
    expect(hint.hidden).toBe(false)
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(hint.hidden).toBe(true)
    change(q<HTMLSelectElement>('[data-mode]'), 'normal')
    await flush()
    expect(hint.hidden).toBe(false)
  })

  it('cancels source picking when the context changes', async () => {
    const { panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      fnLayers: new Map([[fnKey(0, 'win'), new Uint8Array(FACTORY_MATRIX)]]),
    })
    await panel.load()
    panel.select(slotOf('Esc'))
    q<HTMLButtonElement>('[data-pick-key]').click()
    expect(panel.isPickingSource()).toBe(true)
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(panel.isPickingSource()).toBe(false)
    expect(q('[data-pick-hint]').textContent).toBe('Нажмите клавишу-источник')
  })

  it('ignores a source key picked after the target context changed', async () => {
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      fnLayers: new Map([[fnKey(0, 'win'), new Uint8Array(FACTORY_MATRIX)]]),
    })
    await panel.load()
    panel.select(slotOf('Esc'))
    q<HTMLButtonElement>('[data-pick-key]').click()
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    panel.sourcePicked(KEYMAP.find((key) => key.label === 'F1')!)
    await flush()
    expect(calls.applied).toEqual([])
    expect(calls.appliedFn).toEqual([])
  })

  it('re-reads device truth after a failed write before showing the error', async () => {
    let reads = 0
    const initial = matrixWithUsage(usageOf('F1'))
    const device = matrixWithUsage(usageOf('F2'))
    const { calls, panel, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      active: { system: 'mac', fnIndex: 1 },
      loadFn: () => Promise.resolve(++reads === 1 ? initial : device),
      applyFn: () => Promise.reject(new Error('write refused')),
    })
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    panel.select(slotOf('Esc'))
    q<HTMLButtonElement>('[data-write-media]').click()
    await flush()
    await flush()
    expect(calls.appliedFn).toHaveLength(1)
    expect(calls.loadedFn).toEqual([
      { fnIndex: 1, system: 'mac' },
      { fnIndex: 1, system: 'mac' },
    ])
    expect(q('[data-sel]').textContent).toContain(bindingLabel({ type: 'key', usage: usageOf('F2') }))
    expect(q('[data-msg]').textContent).toMatch(/Ошибка: write refused/)
  })

  it('disables FN comparison, factory restore, and factory diff with an explanation', async () => {
    const { calls, q } = mount(new Map([[0, new Uint8Array(FACTORY_MATRIX)]]), true, 0, {
      fnLayers: new Map([[fnKey(0, 'win'), new Uint8Array(FACTORY_MATRIX)]]),
    })
    expect(q<HTMLButtonElement>('[data-restore]').disabled).toBe(false)
    change(q<HTMLSelectElement>('[data-mode]'), 'fn')
    await flush()
    expect(q<HTMLButtonElement>('[data-restore]').disabled).toBe(true)
    expect(q<HTMLSelectElement>('[data-cmp]').disabled).toBe(true)
    expect(q('[data-fn-disabled]').textContent).toMatch(/сравнение/)
    expect(q('[data-fn-disabled]').textContent).toMatch(/восстановление/)
    expect(q('[data-fn-disabled]').textContent).toMatch(/diff/)
    expect(q('[data-diffs]').textContent).toMatch(/отключены/)
    change(q<HTMLSelectElement>('[data-cmp]'), '1')
    await flush()
    expect(q('[data-cmpout]').textContent).toMatch(/отключены/)
    q<HTMLButtonElement>('[data-restore]').dispatchEvent(new Event('click'))
    expect(calls.applied).toEqual([])
    expect(calls.appliedFn).toEqual([])
    expect(calls.loaded).toEqual([])
  })
})
