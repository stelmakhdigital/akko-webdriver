// @vitest-environment jsdom
// The header control for the profile the board answers with: what it claims
// while no board is here, what a press sends, and what it says when the board
// refuses the switch.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProfileSwitch, type ProfileHooks } from '../src/ui/profile'

const flush = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => vi.useRealTimers())

interface Calls {
  switched: number[]
}

function mount(opts: {
  profiles?: number
  ready?: boolean
  active?: number
  editable?: number
  /** what a switch resolves with; a rejected one stands for a board that did
   *  not take the write, which setActiveProfile() proves with a 0x84 read-back */
  refuse?: string
  /** hold the answer open so a repaint can be looked at while it is in flight */
  gate?: () => Promise<void>
}) {
  document.body.innerHTML = '<div id="profile-switch"></div>'
  const calls: Calls = { switched: [] }
  let running = opts.active ?? 0
  const hooks: ProfileHooks = {
    ready: () => opts.ready ?? true,
    activeProfile: () => running,
    editableProfile: () => opts.editable ?? 0,
    switchTo: async (index) => {
      calls.switched.push(index)
      if (opts.gate) await opts.gate()
      if (opts.refuse) throw new Error(opts.refuse)
      running = index
    },
  }
  const sw = createProfileSwitch(document.getElementById('profile-switch')!, opts.profiles ?? 4, hooks)
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`#profile-switch ${sel}`)!
  const at = (i: string) => q<HTMLButtonElement>(`[data-index="${i}"]`)!
  const pressed = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('[data-index]'))
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.textContent)
  return { calls, sw, q, at, pressed, running: () => running }
}

describe('profile switch', () => {
  it('offers one button per profile the board keeps', () => {
    const { q, at } = mount({})
    expect(q('[data-seg]').children).toHaveLength(4)
    expect(at('0').textContent).toBe('0')
    expect(at('3').textContent).toBe('3')
  })

  it('points at the profile the board answers with', () => {
    const { pressed, at } = mount({ active: 2 })
    expect(pressed()).toEqual(['2'])
    expect(at('2').disabled).toBe(true) // already what the board runs
    expect(at('1').disabled).toBe(false)
  })

  it('says so without a board and keeps every press away', () => {
    const { calls, q, at } = mount({ ready: false })
    expect(q('[data-note]').textContent).toBe('не подключено')
    expect(at('0').disabled).toBe(true)
    at('1').click()
    expect(calls.switched).toEqual([])
  })

  it('names the keyboard shortcut of a profile', () => {
    const { at } = mount({})
    expect(at('0').title).toContain('Fn + F9')
    expect(at('0').title).toContain('Profile1')
    expect(at('3').title).toContain('Fn + F12')
  })

  it('switches to the profile that was pressed', async () => {
    const { at, calls, q, pressed } = mount({ active: 0 })
    at('2').click()
    await flush()
    expect(calls.switched).toEqual([2])
    expect(pressed()).toEqual(['2'])
    expect(q('[data-note]').textContent).toMatch(/отвечает 2/)
    expect(q('[data-note]').className).toContain('is-ok')
  })

  it('ignores a press on the profile that already runs', async () => {
    const { calls, at } = mount({ active: 1 })
    at('1').click()
    await flush()
    expect(calls.switched).toEqual([])
  })

  it('holds the row still while the board is answering', async () => {
    let release: () => void = () => {}
    const gate = () => new Promise<void>((r) => (release = r))
    const { at, q } = mount({ active: 0, gate })
    at('3').click()
    await flush()
    expect(q('[data-note]').textContent).toBe('переключаю…')
    expect(q('[data-note]').className).toContain('is-busy')
    expect(at('0').disabled).toBe(true)
    expect(at('2').disabled).toBe(true)
    release()
    await flush()
    expect(at('2').disabled).toBe(false)
  })

  it('keeps the number the board really runs when it refuses', async () => {
    const { at, q, pressed } = mount({ active: 1, refuse: 'profile verify failed: board runs 1, wanted 3' })
    at('3').click()
    await flush()
    expect(pressed()).toEqual(['1'])
    expect(q('[data-note]').textContent).toMatch(/verify failed/)
    expect(q('[data-note]').className).toContain('is-err')
  })

  it('lets the standing line back after the switch has been read', async () => {
    vi.useFakeTimers()
    try {
      const { at, q } = mount({ active: 0, editable: 1 })
      at('1').click()
      await vi.advanceTimersByTimeAsync(0)
      expect(q('[data-note]').textContent).toMatch(/отвечает 1/)
      expect(q('[data-note]').className).toContain('is-ok')
      await vi.advanceTimersByTimeAsync(5000)
      // profile 1 runs and is the editable one: nothing left to warn about
      expect(q('[data-note]').textContent).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a refusal on screen while it is still the news', async () => {
    vi.useFakeTimers()
    try {
      const { at, q } = mount({ active: 0, editable: 0, refuse: 'board runs 0, wanted 2' })
      at('2').click()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(5000)
      expect(q('[data-note]').textContent).toMatch(/board runs 0/)
      expect(q('[data-note]').className).toContain('is-err')
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks the profile the layout editor can reach', () => {
    const { at, q } = mount({ active: 0, editable: 0 })
    expect(at('0').dataset.editable).toBe('true')
    expect(at('1').dataset.editable).toBe('false')
    expect(at('0').title).toContain('редактор раскладки')
    // the pressed digit already says "active", so the line keeps quiet
    expect(q('[data-note]').textContent).toBe('')
  })

  it('warns that the layout editor stays behind when another profile runs', () => {
    const { q } = mount({ active: 2, editable: 0 })
    expect(q('[data-note]').textContent).toBe('раскладка — в профиле 0')
    expect(q('[data-note]').className).toContain('is-warn')
  })
})
