// @vitest-environment jsdom
// The review dialog is the last thing between a file and the keyboard's memory,
// so its markup lives in index.html (a human can read and style it) and this
// test drives THAT markup. Rewriting the dialog here would test a copy.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DiffSection, SnapshotFile } from '../src/protocol/snapshot'
import { createSnapshotPanel, type SnapshotHooks } from '../src/ui/snapshot'

/** The real dialog element, exactly as shipped. */
/** jsdom ships HTMLDialogElement without showModal/close; `open` already
 *  reflects the attribute, so two methods are all the dialog is missing here. */
beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as HTMLDialogElement & {
    showModal?: () => void
    show?: () => void
    close?: () => void
  }
  const open = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  if (typeof proto.showModal !== 'function') proto.showModal = open
  if (typeof proto.show !== 'function') proto.show = open
  if (typeof proto.close !== 'function')
    proto.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }
})

const DIALOG_MARKUP = (() => {
  // jsdom rewrites import.meta.url, so the repo root comes from cwd (vitest)
  const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
  const m = /<dialog id="snap-diff"[\s\S]*?<\/dialog>/.exec(html)
  if (!m) throw new Error('во frontend нет dialog#snap-diff — предпросмотр отличий не отрисуется')
  return m[0]
})()

const snap = {} as SnapshotFile

function mount(hooks: Partial<SnapshotHooks> = {}) {
  document.body.innerHTML = DIALOG_MARKUP
  const dialog = document.getElementById('snap-diff') as HTMLDialogElement
  const calls: Array<{ ids: string[] }> = []
  const panel = createSnapshotPanel(dialog, {
    ready: () => true,
    diffOf: () => ({ sections: [], notes: [] }),
    apply: async (ids) => {
      calls.push({ ids })
      return { applied: ids.length, total: ids.length }
    },
    report: () => {},
    ...hooks,
  })
  return { dialog, panel, calls }
}

const section = (id: string, label: string, rows: number): DiffSection => ({
  id,
  label,
  detail: `${rows} клавиш`,
  rows: Array.from({ length: rows }, (_, i) => ({ what: `K${i}`, from: '2.00 мм', to: '1.20 мм' })),
})

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('restore review dialog', () => {
  let appliedIds: string[] = []
  beforeEach(() => {
    appliedIds = []
  })

  it('lists the differences, all ticked, with a running count', () => {
    const { dialog, panel } = mount({
      diffOf: () => ({
        sections: [section('mag:trigger', 'Точка активации', 3), section('sleep', 'Таймеры сна', 1)],
        notes: ['снимок от 2026-12-20 08:30', 'прошивка 1298'],
      }),
      apply: async (ids) => {
        appliedIds = ids
        return { applied: ids.length, total: ids.length }
      },
    })
    panel.open(snap)
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('[data-note]')!.textContent).toContain('прошивка 1298')
    const boxes = Array.from(dialog.querySelectorAll<HTMLInputElement>('input[data-sec]'))
    expect(boxes.map((b) => b.dataset.sec)).toEqual(['mag:trigger', 'sleep'])
    expect(boxes.every((b) => b.checked)).toBe(true)
    expect(dialog.querySelector('[data-summary]')!.textContent).toBe('Выбрано разделов: 2 · значений: 4')

    boxes[0]!.checked = false
    boxes[0]!.dispatchEvent(new Event('change', { bubbles: true }))
    expect(dialog.querySelector('[data-summary]')!.textContent).toBe('Выбрано разделов: 1 · значений: 1')

    dialog.querySelector<HTMLButtonElement>('[data-apply]')!.click()
    expect(appliedIds).toEqual(['sleep'])
  })

  it('unticks a section and keeps the rest', () => {
    const { dialog, panel } = mount({ diffOf: () => ({ sections: [section('light', 'Эффект подсветки', 2)], notes: [] }) })
    panel.open(snap)
    const box = dialog.querySelector<HTMLInputElement>('input[data-sec]')!
    box.checked = false
    box.dispatchEvent(new Event('change', { bubbles: true }))
    expect(dialog.querySelector('[data-summary]')!.textContent).toBe('Выбрано разделов: 0 · значений: 0')
    expect(dialog.querySelector<HTMLButtonElement>('[data-apply]')!.disabled).toBe(true)
  })

  it('shows a few rows and counts the rest', () => {
    const { dialog, panel } = mount({ diffOf: () => ({ sections: [section('mag:release', 'Отпускание', 9)], notes: [] }) })
    panel.open(snap)
    const rows = Array.from(dialog.querySelectorAll('.diff-rows li'))
    expect(rows.filter((r) => !r.classList.contains('head'))).toHaveLength(7) // 6 + "и ещё 3"
    expect(dialog.querySelector('.more')!.textContent).toBe('и ещё 3')
    // the counter must still know the real size of the write
    expect(dialog.querySelector('[data-summary]')!.textContent).toBe('Выбрано разделов: 1 · значений: 9')
  })

  it('escapes what the device reported instead of trusting it', () => {
    const { dialog, panel } = mount({
      diffOf: () => ({
        sections: [{ id: 'x', label: '<img src=q>', detail: 'd', rows: [{ what: '<b>K1</b>', from: '<i>', to: '400' }] }],
        notes: [],
      }),
    })
    panel.open(snap)
    expect(dialog.querySelectorAll('img')).toHaveLength(0)
    expect(dialog.querySelector('.diff-rows li:not(.head) span')!.textContent).toBe('<b>K1</b>')
  })

  it('says there is nothing to write when the file matches the board', () => {
    const { dialog, panel } = mount({ diffOf: () => ({ sections: [], notes: [] }) })
    panel.open(snap)
    expect(dialog.querySelector('.diff-empty')!.textContent).toContain('Отличий нет')
    expect(dialog.querySelector<HTMLButtonElement>('[data-apply]')!.disabled).toBe(true)
    expect(dialog.querySelector('[data-summary]')!.textContent).toBe('')
  })

  it('closes after a full write and reports the result outside the dialog', async () => {
    const reported: Array<{ text: string; ok: boolean }> = []
    const { dialog, panel } = mount({
      diffOf: () => ({ sections: [section('snap', 'SOCD', 1)], notes: [] }),
      report: (text, ok) => reported.push({ text, ok }),
    })
    panel.open(snap)
    dialog.querySelector<HTMLButtonElement>('[data-apply]')!.click()
    await flush()
    expect(dialog.open).toBe(false)
    expect(reported[0]!.text).toContain('Восстановлено из снимка')
    expect(reported[0]!.ok).toBe(true)
  })

  it('stops at the first failure and says how far it got', async () => {
    const reported: Array<{ text: string; ok: boolean }> = []
    const { dialog, panel } = mount({
      diffOf: () => ({
        sections: [section('mag:trigger', 'Точка активации', 1), section('light', 'Эффект подсветки', 1)],
        notes: [],
      }),
      report: (text, ok) => reported.push({ text, ok }),
      apply: async (ids) => {
        void ids
        return { applied: 1, total: 2, error: 'клавиатура не ответила' }
      },
    })
    panel.open(snap)
    dialog.querySelector<HTMLButtonElement>('[data-apply]')!.click()
    await flush()
    expect(dialog.open).toBe(true) // the review stays open: nothing is hidden
    const msg = dialog.querySelector('[data-msg]')!
    expect(msg.textContent).toContain('Остановлено на «Эффект подсветки»')
    expect(msg.textContent).toContain('Записано разделов: 1 из 2')
    expect(msg.className).toContain('is-err')
    expect(reported).toHaveLength(1) // the same line reaches the sidebar note
  })

  it('closes on cancel without writing', () => {
    const { dialog, panel, calls } = mount({ diffOf: () => ({ sections: [section('sleep', 'Таймеры сна', 1)], notes: [] }) })
    panel.open(snap)
    dialog.querySelector<HTMLButtonElement>('[data-cancel]')!.click()
    expect(dialog.open).toBe(false)
    expect(calls).toHaveLength(0)
  })
})
