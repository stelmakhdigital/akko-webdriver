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
  /** what the board would answer to a read: the panel reads it through current() */
  const set = (s: LightSetting) => {
    stored = s
  }
  return { calls, panel, q, set, stored: () => stored }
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
    q<HTMLInputElement>('[data-rgb]').value = '#ff0000'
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
    expect(q('[data-msg]').textContent).toContain('Подключите клавиатуру')
  })

  it('offers black: that is how one key gets turned off', async () => {
    const { calls, panel, q } = mount()
    panel.paintGroup()
    const black = Array.from(document.querySelectorAll<HTMLButtonElement>('#light [data-swatches] button'))
      .find((b) => b.dataset.hex === '#000000')!
    black.click()
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(calls.painted[0]!.rgb).toBe(0x000000)
    expect(black.getAttribute('aria-pressed')).toBe('true')
  })

  it('points at «Своя картинка» when the board is in another mode', async () => {
    const { calls, panel, q, set } = mount()
    set({ ...LIGHT_DEFAULTS, type: 'LightAlwaysOn' })
    panel.show({ ...LIGHT_DEFAULTS, type: 'LightAlwaysOn' })
    panel.paintGroup()
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(q('[data-msg]').textContent).toMatch('включите «Своя картинка»')
    expect(q('[data-needpic]').hidden).toBe(false)
    q<HTMLButtonElement>('[data-showpic]').click()
    await flush()
    expect(calls.applied.at(-1)).toMatchObject({ type: 'LightUserPicture' })
    expect(q('[data-needpic]').hidden).toBe(true)
    // a clean write leaves nothing pending, even though the board normalises
    // colour and mode for «Своя картинка»
    expect(q('[data-dirty]').hidden).toBe(true)
  })

  it('stays quiet about the mode when the board already shows the picture', () => {
    const { panel, q } = mount()
    panel.show({ ...LIGHT_DEFAULTS, type: 'LightUserPicture' })
    expect(q('[data-needpic]').hidden).toBe(true)
  })

  it('names the key a colour could not be written to', async () => {
    document.body.innerHTML = '<section id="light"></section>'
    const { LightPicMismatch } = await import('../src/protocol/client')
    const panel = createLightPanel(document.getElementById('light')!, {
      ready: () => true,
      current: () => ({ ...LIGHT_DEFAULTS, type: 'LightUserPicture' }),
      apply: async () => {},
      selection: () => off,
      groupTarget: () => {},
      applyPicGroup: async () => {
        throw new LightPicMismatch(21, 0, 255)
      },
    })
    panel.paintGroup()
    document.querySelector<HTMLButtonElement>('#light [data-picfill]')!.click()
    await flush()
    const msg = document.querySelector('#light [data-msg]')!.textContent ?? ''
    expect(msg).toContain('борт вернул 0')
    expect(msg).not.toContain('byte 21')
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
    const msg = document.querySelector('#light [data-msg]')!.textContent ?? ''
    expect(msg).toContain('клавиатура не ответила')
    expect(msg).not.toContain('Залито')
  })
})

describe('one colour for both writes', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('echoes the shared colour in both action buttons', () => {
    const { q } = mount()
    const green = Array.from(document.querySelectorAll<HTMLButtonElement>('#light [data-swatches] button'))
      .find((b) => b.dataset.hex === '#ff0000')!
    green.click()
    expect(q<HTMLInputElement>('[data-rgb]').value).toBe('#ff0000')
    expect(q('[data-dot-effect]').getAttribute('style')).toContain('rgb(255, 0, 0)')
    expect(q('[data-dot-fill]').getAttribute('style')).toContain('rgb(255, 0, 0)')
  })

  it('keeps the palette alive while the board sits dark: a fill still stores colour', async () => {
    const { calls, panel, q } = mount()
    panel.show({ ...LIGHT_DEFAULTS, type: 'LightOff' })
    expect(q<HTMLInputElement>('[data-rgb]').disabled).toBe(false)
    expect(q<HTMLButtonElement>('[data-swatches] button:first-child').disabled).toBe(false)
    panel.paintGroup()
    q<HTMLButtonElement>('[data-picfill]').click()
    await flush()
    expect(calls.painted).toHaveLength(1)
  })

  it('says when the effect card is holding something the board has not heard', async () => {
    const { panel, q } = mount()
    panel.show({ ...LIGHT_DEFAULTS, bright: 2 })
    expect(q('[data-dirty]').hidden).toBe(true)
    const bright = q<HTMLInputElement>('[data-bright]')
    bright.value = '4'
    bright.dispatchEvent(new Event('input', { bubbles: true }))
    expect(q('[data-dirty]').hidden).toBe(false)
    q<HTMLButtonElement>('[data-apply]').click()
    await flush()
    expect(q('[data-dirty]').hidden).toBe(true)
  })
})
