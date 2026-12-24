/** Restore path for the JSON snapshot: review the differences first, then write
 *  only what was chosen.
 *
 *  Writing a whole config back is the one action in this tool that can leave the
 *  keyboard in a state nobody asked for, so nothing is applied from a file on
 *  trust: the page shows every value it intends to change, grouped, and the user
 *  picks the groups. Sections the diff finds identical never appear at all.
 */
import type { DiffRow, DiffSection, SnapshotFile } from '../protocol/snapshot'
import { setHint } from './model'

export interface SnapshotHooks {
  ready: () => boolean
  /** device state belongs to main.ts; this only asks what would change */
  diffOf: (snap: SnapshotFile) => { sections: DiffSection[]; notes: string[] }
  /** write the chosen sections; stop at the first failure and say how far it got */
  apply: (
    ids: string[],
    onProgress: (text: string) => void,
  ) => Promise<{ applied: number; total: number; error?: string }>
  /** the review is closed by then, so the result has to land somewhere the user
   *  still looks at: main.ts puts it in the note beside the two buttons */
  report: (text: string, ok: boolean) => void
}

/** Long lists are reviewable only as a count plus a few examples. */
const MAX_ROWS = 6

const esc = (s: string) =>
  String(s).replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)

const rowLine = (r: DiffRow) => `<li><span>${esc(r.what)}</span><i>${esc(r.from)}</i><b>${esc(r.to)}</b></li>`

export function createSnapshotPanel(dialog: HTMLDialogElement, hooks: SnapshotHooks) {
  const q = <T extends HTMLElement>(sel: string) => dialog.querySelector<T>(sel)!
  const noteEl = q<HTMLElement>('[data-note]')
  const body = q<HTMLElement>('[data-sections]')
  const summary = q<HTMLElement>('[data-summary]')
  const applyBtn = q<HTMLButtonElement>('[data-apply]')
  const cancelBtn = q<HTMLButtonElement>('[data-cancel]')
  const msg = q<HTMLElement>('[data-msg]')
  const boxSel = 'input[data-sec]'
  let pending: SnapshotFile | null = null

  /** Counts what a write would change, not what the screen happens to show:
   *  a section lists six rows and hides the rest, but all of them get written. */
  function updateSummary() {
    const picked = Array.from(dialog.querySelectorAll<HTMLInputElement>(boxSel)).filter((i) => i.checked)
    const values = picked.reduce((n, i) => {
      const sec = i.closest<HTMLElement>('.diff-sec')
      return n + Number(sec?.dataset.values ?? 0)
    }, 0)
    summary.textContent = `Выбрано разделов: ${picked.length} · значений: ${values}`
    applyBtn.disabled = !picked.length
  }

  /** Renders the review. Returns false when there is nothing to write. */
  function show(snap: SnapshotFile) {
    const { sections, notes } = hooks.diffOf(snap)
    noteEl.textContent = notes.join('   ·   ')
    body.innerHTML = ''
    for (const s of sections) {
      const sec = document.createElement('section')
      sec.className = 'diff-sec'
      sec.dataset.values = String(s.rows.length)
      const rest = s.rows.length > MAX_ROWS ? `<li class="more">и ещё ${s.rows.length - MAX_ROWS}</li>` : ''
      sec.innerHTML = `
        <label class="check"><input type="checkbox" checked data-sec="${s.id}"><b>${esc(s.label)}</b>
          <span class="detail">${esc(s.detail)}</span></label>
        <ul class="diff-rows">
          <li class="head"><span>что</span><i>сейчас</i><b>станет</b></li>
          ${s.rows.slice(0, MAX_ROWS).map(rowLine).join('')}${rest}
        </ul>`
      body.appendChild(sec)
    }
    if (!sections.length) {
      body.innerHTML = '<p class="diff-empty">Отличий нет — на клавиатуре уже то, что в файле.</p>'
      applyBtn.disabled = true
      summary.textContent = ''
      return false
    }
    updateSummary()
    return true
  }

  const checkedIds = () =>
    Array.from(dialog.querySelectorAll<HTMLInputElement>(boxSel)).filter((i) => i.checked).map((i) => i.dataset.sec!)

  body.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).matches(boxSel)) updateSummary()
  })

  cancelBtn.addEventListener('click', () => dialog.close())

  applyBtn.addEventListener('click', () => {
    const ids = checkedIds()
    if (!ids.length || !pending) return
    const label = new Map(
      Array.from(dialog.querySelectorAll<HTMLInputElement>(boxSel)).map((i) => [
        i.dataset.sec!,
        i.closest('.diff-sec')?.querySelector('b')?.textContent ?? i.dataset.sec!,
      ]),
    )
    applyBtn.disabled = true
    cancelBtn.disabled = true
    setHint(msg, 'Записываю…', 'busy')
    void hooks
      .apply(ids, (t) => setHint(msg, t, 'busy'))
      .then((r) => {
        if (r.error) {
          // the review stays open: what it listed is no longer what the board holds
          const stuck = label.get(ids[Math.min(r.applied, ids.length - 1)] ?? '') ?? 'первого раздела'
          const text = `Остановлено на «${stuck}»: ${r.error}. Записано разделов: ${r.applied} из ${r.total} — перечитайте клавиатуру.`
          setHint(msg, text, 'err')
          hooks.report(text, false)
          return
        }
        const text = `Восстановлено из снимка ✓ Записано разделов: ${r.applied}.`
        dialog.close()
        hooks.report(text, true)
      })
      .catch((e) => setHint(msg, e instanceof Error ? e.message : String(e), 'err'))
      .finally(() => {
        applyBtn.disabled = false
        cancelBtn.disabled = false
      })
  })

  return {
    /** Open the difference review for a parsed snapshot. */
    open(snap: SnapshotFile) {
      pending = snap
      setHint(msg, '', 'info')
      show(snap)
      dialog.showModal()
    },
    close() {
      dialog.close()
    },
  }
}
