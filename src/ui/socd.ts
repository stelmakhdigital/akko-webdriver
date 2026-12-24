import type { KeyDef } from './model'
import { setHint } from './model'

export interface SnapPair {
  a: number
  b: number
}

export interface SocdHooks {
  ready: () => boolean
  bind: (a: number, b: number) => Promise<void>
  unbind: (a: number, b: number) => Promise<void>
  pairs: () => SnapPair[]
  label: (slot: number) => string
  onChanged: () => void
}

export interface SocdPanel {
  /** True if the key click was consumed by pair picking. */
  handleKeyPick: (key: KeyDef) => boolean
  refresh: () => void
}

/** SOCD / Snap pair panel: bind two keys (fast-stop pairs like A/D or W/S).
 *  Wire semantics: KEYMODE=snap on both, SNAP array = cross partner index. */
export function createSocdPanel(host: HTMLElement, h: SocdHooks): SocdPanel {
  host.innerHTML = `
    <h2>SOCD / Snap-пара</h2>
    <div class="toolrow">
      <p class="lede">Свежее нажатие гасит удерживаемое — пары A/D или W/S. Пишется в KEYMODE+SNAP, проверка чтением.</p>
      <div class="btns"><button class="primary" data-add>Создать пару</button>
        <button data-cancel hidden>Отмена</button></div>
    </div>
    <div data-pairs class="pairs"></div>
    <div class="hint" data-status aria-live="polite"></div>
  `
  const q = (s: string) => host.querySelector<HTMLElement>(s)!
  const add = q('[data-add]') as HTMLButtonElement
  const cancel = q('[data-cancel]') as HTMLButtonElement
  const status = q('[data-status]')
  const list = q('[data-pairs]')

  /** null = not picking; [] = waiting for the first key; [a] = waiting for the second. */
  let picking: number[] | null = null

  function renderList() {
    const pairs = h.pairs()
    list.replaceChildren()
    if (pairs.length === 0) {
      const d = document.createElement('div')
      d.className = 'empty'
      d.textContent = 'Пар нет. Нажмите «Создать пару» и кликните две клавиши на схеме.'
      list.append(d)
      return
    }
    for (const p of pairs) {
      const row = document.createElement('div')
      row.className = 'pair'
      const name = document.createElement('span')
      name.textContent = `${h.label(p.a)} ↔ ${h.label(p.b)}`
      const rm = document.createElement('button')
      rm.textContent = 'Убрать'
      rm.setAttribute('aria-label', `Убрать пару ${h.label(p.a)} и ${h.label(p.b)}`)
      rm.addEventListener('click', async () => {
        try {
          await h.unbind(p.a, p.b)
          setHint(status, 'Пара убрана ✓', 'ok')
          h.onChanged()
        } catch (e) {
          setHint(status, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
        }
      })
      row.append(name, rm)
      list.append(row)
    }
  }

  function setPicking(on: boolean) {
    picking = on ? [] : null
    add.hidden = on
    cancel.hidden = !on
    setHint(status, on ? 'Кликните первую клавишу' : '', 'warn')
  }

  add.addEventListener('click', () => h.ready() && setPicking(true))
  cancel.addEventListener('click', () => setPicking(false))

  function handleKeyPick(key: KeyDef): boolean {
    if (picking === null) return false
    if (picking.length === 1 && key.slot === picking[0]) {
      setHint(status, 'Нужны две разные клавиши', 'warn')
      return true
    }
    picking.push(key.slot)
    if (picking.length === 1) {
      setHint(status, `Первая: ${key.label}. Кликните вторую`, 'warn')
      return true
    }
    const [a, b] = picking as [number, number]
    setHint(status, 'Запись пары…', 'busy')
    void (async () => {
      try {
        await h.bind(a, b)
        setPicking(false)
        setHint(status, 'Пара записана ✓', 'ok')
        h.onChanged()
      } catch (e) {
        // Leave picking mode so the user is not stuck on a dead pair.
        setPicking(false)
        setHint(status, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
      }
    })()
    return true
  }

  return { handleKeyPick, refresh: renderList }
}
