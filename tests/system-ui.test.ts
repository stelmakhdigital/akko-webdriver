// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createSystemPanel, type SystemHooks } from '../src/ui/system'

function mount(over: Partial<SystemHooks> & { ready?: () => boolean } = {}) {
  document.body.innerHTML = '<section id="system"></section>'
  const resets: number[] = []
  let ready = true
  const hooks: SystemHooks = {
    ready: () => (over.ready ? over.ready() : ready),
    option: () => ({ system: 'win', fnIndex: 0, winLock: false, rtStabMs: 0, wasdSwap: false }),
    sleep: () => ({ timeBt: 120, time24: 120, deepBt: 600, deep24: 600 }),
    rate: () => 8000,
    setOption: async () => undefined,
    setSleep: async () => undefined,
    setRate: async () => true,
    firmware: () => (over.ready ? over.ready() : ready) ? { main: 1298, rf: 1043 } : undefined,
    reset: async () => {
      resets.push(Date.now())
    },
    ...over,
  }
  const panel = createSystemPanel(document.getElementById('system')!, hooks)
  const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
    document.querySelector<T>(`#system ${sel}`)!
  return { q, panel, resets, goOffline: () => (ready = false) }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('system panel firmware readout', () => {
  it('shows both firmwares the board reported', () => {
    const { q } = mount()
    expect(q('[data-fw-main]').textContent).toBe('v1298')
    expect(q('[data-fw-rf]').textContent).toBe('v1043')
  })

  it('says there is no RF data rather than inventing a version', () => {
    const { q } = mount({ firmware: () => ({ main: 1298 }) })
    expect(q('[data-fw-rf]').textContent).toBe('нет данных')
  })

  it('keeps the snapshot warning where the button lives', () => {
    mount()
    expect(document.querySelector('#system .servicerow .hint')!.textContent).toMatch(/Снимок JSON/)
  })

  it('goes back to dashes when the board is gone', () => {
    const { q, panel, goOffline } = mount()
    goOffline()
    panel.show(undefined, undefined, undefined)
    expect(q('[data-fw-main]').textContent).toBe('—')
    expect(q('[data-fw-rf]').textContent).toBe('—')
  })
})

describe('factory reset control', () => {
  it('is not reachable without a board', () => {
    const { q } = mount({ ready: () => false })
    expect(q<HTMLButtonElement>('[data-reset]').disabled).toBe(true)
  })

  it('needs two clicks, and the first one says what burns', async () => {
    const { q, resets } = mount()
    const btn = q<HTMLButtonElement>('[data-reset]')!
    btn.click()
    await flush()
    expect(resets).toEqual([])
    expect(btn.hasAttribute('aria-confirm')).toBe(true)
    expect(btn.textContent).toMatch(/Подтвердите/)
    expect(q('[data-msg]').textContent).toMatch(/Второе нажатие/)
  })

  it('resets on the confirming click', async () => {
    const { q, resets } = mount()
    const btn = q<HTMLButtonElement>('[data-reset]')!
    btn.click()
    await flush()
    btn.click()
    await flush()
    expect(resets.length).toBe(1)
    expect(q('[data-msg]').textContent).toMatch(/сброшен/)
    expect(btn.hasAttribute('aria-confirm')).toBe(false)
  })

  it('lets go of the confirmation on its own', async () => {
    vi.useFakeTimers()
    try {
      const { q, resets } = mount()
      const btn = q<HTMLButtonElement>('[data-reset]')!
      btn.click()
      expect(btn.textContent).toMatch(/Подтвердите/)
      vi.advanceTimersByTime(6100)
      expect(btn.hasAttribute('aria-confirm')).toBe(false)
      expect(btn.textContent).toBe('Сбросить к заводским')
      btn.click()
      await Promise.resolve()
      expect(resets).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a reset that did not go through', async () => {
    const { q } = mount({ reset: async () => { throw new Error('device gone') } })
    const btn = q<HTMLButtonElement>('[data-reset]')!
    btn.click()
    await flush()
    btn.click()
    await flush()
    expect(q('[data-msg]').textContent).toMatch(/Сброс не дошёл/)
    expect(q('[data-msg]').textContent).toMatch(/device gone/)
  })
})
