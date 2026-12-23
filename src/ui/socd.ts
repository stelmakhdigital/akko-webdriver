import type { KeyDef } from './model'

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
    <div class="cols">
      <div class="col">
        <div class="hint">Две клавиши «быстрой остановки» (A/D, W/S…): свежее нажатие
          гасит удерживаемое. Пары записываются в KEYMODE+SNAP, проверка чтением.</div>
        <div class="btns"><button data-add>Создать пару</button>
          <button data-cancel hidden>Отмена</button></div>
        <div class="hint" data-status></div>
      </div>
      <div class="col"><div data-pairs class="pairs"></div></div>
    </div>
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
      d.className = 'hint'
      d.textContent = 'Пар нет'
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
      rm.addEventListener('click', async () => {
        try {
          await h.unbind(p.a, p.b)
          status.textContent = 'Пара убрана ✓'
          h.onChanged()
        } catch (e) {
          status.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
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
    status.textContent = on ? 'Кликни первую клавишу' : ''
  }

  add.addEventListener('click', () => h.ready() && setPicking(true))
  cancel.addEventListener('click', () => setPicking(false))

  function handleKeyPick(key: KeyDef): boolean {
    if (picking === null) return false
    if (picking.length === 1 && key.slot === picking[0]) {
      status.textContent = 'Нужны две разные клавиши'
      return true
    }
    picking.push(key.slot)
    if (picking.length === 1) {
      status.textContent = `Первая: ${key.label}. Кликни вторую`
      return true
    }
    const [a, b] = picking as [number, number]
    status.textContent = 'Запись пары…'
    void (async () => {
      try {
        await h.bind(a, b)
        setPicking(false)
        status.textContent = 'Пара записана ✓'
        h.onChanged()
      } catch (e) {
        // Leave picking mode so the user is not stuck on a dead pair.
        setPicking(false)
        status.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
      }
    })()
    return true
  }

  return { handleKeyPick, refresh: renderList }
}
