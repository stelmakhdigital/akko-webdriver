// @vitest-environment jsdom
// The lighting panel now owns two writes with real consequences: the effect
// switch (which can leave the board dark) and a colour fill (which can repaint
// a whole row). Both are driven here against the panel's own markup.
import { beforeEach, describe, expect, it } from 'vitest'
import { LIGHT_DEFAULTS, type LightSetting } from '../src/protocol/light'
import { createLightPanel, type LightHooks } from '../src/ui/light'
import { KEYMAP, type KeyDef } from '../src/ui/model'

const PAINTABLE = KEYMAP.filter((k) => k.x !== null && k.usage !== null)
const off = PAINTABLE.find((k) => k.x! > 30)!

interface Calls {
  applied: LightSetting[]
  painted: Array<{ slots: number[]; rgb: number }>
  focused: Array<number[] | null>
}

function mount(opts: { selected?: KeyDef | null; ready?: boolean } = {}) {
  document.body.innerHTML = '<section id="light"></section>'
  const calls: Calls = { applied: [], painted: [], focused: [] }
  let stored: LightSetting | undefined
  const hooks: LightHooks = {
    ready: () => opts.ready ?? true,
    current: () => stored,
    apply: async (s) => {
      calls.applied.push(s)
      stored = s
    },
    selection: () => (opts.selected === undefined ? off : opts.selected),
    groupTarget: (slots) => calls.focused.push(slots),
    applyPicGroup: async (slots, rgb) => {
      calls.painted.push({ slots, rgb })
    },
  }
  const panel = createLightPanel(document.getElementById('light')!, hooks)
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`#light ${sel}`)!
  return { calls, panel, q, stored: () => stored }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('lighting master switch', () => {
  it('is off for a normal effect and leaves the controls alone', () => {
    const { q, panel } = mount()
    panel.show(LIGHT_DEFAULTS)
    expect(q<HTMLInputElement>('[data-off]').checked).toBe(false)
    expect(q<HTMLButtonElement>('[data-apply]').disabled).toBe(false)
    expect(q<HTMLSelectElement>('[data-type]').value).toBe(LIGHT_DEFAULTS.type)
  })

  it('writes LightOff and darkens the effect controls', async () => {
    const { calls, q, panel } = mount()
    panel.show(LIGHT_DEFAULTS)
    const sw = q<HTMLInputElement>('[data-off]')
    sw.checked = true
    sw.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(calls.applied[0]).toMatchObject({ type: 'LightOff' })
    expect(q<HTMLButtonElement>('[data-apply]').disabled).toBe(true)
    expect(q<HTMLSelectElement>('[data-type]').disabled).toBe(true)
    // the select still shows what the board would come back to
    expect(q<HTMLSelectElement>('[data-type]').value).toBe(LIGHT_DEFAULTS.type)
  })

  it('reads back as off without losing the effect it returns to', () => {
    const { panel, q } = mount()
    panel.show({ ...LIGHT_DEFAULTS, type: 'LightBreath' })
    panel.show({ ...LIGHT_DEFAULTS, type: 'LightOff' })
    expect(q<HTMLInputElement>('[data-off]').checked).toBe(true)
    expect(q<HTMLSelectElement>('[data-type]').value).toBe('LightBreath')
  })

  it('refuses to switch without a board and puts the switch back', async () => {
    const { calls, panel, q } = mount({ ready: false })
    panel.show(LIGHT_DEFAULTS)
    const sw = q<HTMLInputElement>('[data-off]')
    sw.checked = true
    sw.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(calls.applied).toHaveLength(0)
    expect(sw.checked).toBe(false)
    expect(q('[data-msg]').textContent).toContain('Подключите клавиатуру')
  })
})

describe('per-key colour fill', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('paints only the selected key in the default scope', async () => {
    const { calls, panel, q } = mount()
    panel.paintGroup()
    expect(q('[data-piccount]').textContent).toBe('1')
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(calls.painted[0]!.slots).toEqual([off.slot])
    expect(calls.focused.at(-1)).toEqual([off.slot])
  })

  it('paints the whole physical row and points the deck at it', async () => {
    const { calls, panel, q } = mount()
    panel.paintGroup()
    q<HTMLButtonElement>('[data-scope="row"]').click()
    const expected = PAINTABLE.filter((k) => k.y === off.y).map((k) => k.slot)
    expect(q('[data-piccount]').textContent).toBe(String(expected.length))
    expect(expected.length).toBeGreaterThan(2)
    expect(calls.focused.at(-1)).toEqual(expected)
    q<HTMLInputElement>('[data-pic]').value = '#ff0000'
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(calls.painted[0]).toEqual({ slots: expected, rgb: 0xff0000 })
  })

  it('paints every addressable key in the all scope', () => {
    const { calls, q } = mount()
    q<HTMLButtonElement>('[data-scope="all"]').click()
    expect(q('[data-piccount]').textContent).toBe(String(PAINTABLE.length))
    expect(calls.focused.at(-1)).toEqual(PAINTABLE.map((k) => k.slot))
  })

  it('has nothing to fill when no key is selected', () => {
    const { calls, panel, q } = mount({ selected: null })
    panel.paintGroup()
    expect(q('[data-piccount]').textContent).toBe('0')
    expect(q<HTMLButtonElement>('[data-picfill]').disabled).toBe(true)
    expect(calls.focused.at(-1)).toEqual([])
  })

  it('refuses a fill without a board', async () => {
    const { calls, panel, q } = mount({ ready: false })
    panel.paintGroup()
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(calls.painted).toHaveLength(0)
    expect(q('[data-picmsg]').textContent).toContain('Подключите клавиатуру')
  })

  it('offers black: that is how one key gets turned off', async () => {
    const { calls, panel, q } = mount()
    panel.paintGroup()
    const black = Array.from(document.querySelectorAll<HTMLButtonElement>('#light [data-picswatch] button'))
      .find((b) => b.dataset.hex === '#000000')!
    black.click()
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(calls.painted[0]!.rgb).toBe(0x000000)
    expect(black.getAttribute('aria-pressed')).toBe('true')
  })

  it('reports a failed write instead of claiming success', async () => {
    document.body.innerHTML = '<section id="light"></section>'
    const selection: KeyDef | null = off
    const panel = createLightPanel(document.getElementById('light')!, {
      ready: () => true,
      current: () => LIGHT_DEFAULTS,
      apply: async () => {},
      selection: () => selection,
      groupTarget: () => {},
      applyPicGroup: async () => {
        throw new Error('клавиатура не ответила')
      },
    })
    panel.paintGroup()
    document.querySelector<HTMLButtonElement>('#light [data-picfill]')!.click()
    await flush()
    const msg = document.querySelector('#light [data-picmsg]')!.textContent ?? ''
    expect(msg).toContain('клавиатура не ответила')
    expect(msg).not.toContain('Залито')
  })
})
