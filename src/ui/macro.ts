import type { Macro, MacroEvent, MouseButton } from '../protocol/macro'
import { KEYMAP, plural, setHint } from './model'

export interface MacroHooks {
  ready: () => boolean
  load: (slot: number) => Promise<Macro>
  save: (slot: number, events: MacroEvent[], repeatCount: number) => Promise<void>
  clear: (slot: number) => Promise<void>
}

interface Step {
  kind: 'keyboard' | 'mouse_button' | 'mouse_move'
  /** HID usage for keyboard, MouseButton for mouse_button */
  value: number | MouseButton
  action: 'down' | 'up'
  delay: number
  dx: number
  dy: number
}

const MOUSE_BUTTONS: MouseButton[] = ['Left', 'Right', 'Middle', 'Back', 'Forward']
const MOUSE_LABEL: Record<MouseButton, string> = {
  Left: 'Левая', Right: 'Правая', Middle: 'Средняя', Back: 'Назад', Forward: 'Вперёд',
}
const keyOptions = [...new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k])).values()]

const stepLabel = (s: Step) => {
  const name =
    s.kind === 'keyboard'
      ? (keyOptions.find((k) => k.usage === s.value)?.label ?? `код ${s.value}`)
      : s.kind === 'mouse_button'
        ? `Мышь: ${MOUSE_LABEL[s.value as MouseButton]}`
        : `Движение мыши (${s.dx}, ${s.dy})`
  return s.kind === 'mouse_move'
    ? `${name} · задержка ${s.delay} мс`
    : `${name} · ${s.action === 'down' ? 'нажатие' : 'отпускание'} · задержка ${s.delay} мс`
}

const toEvents = (steps: Step[]): MacroEvent[] => {
  const out: MacroEvent[] = []
  for (const s of steps) {
    if (s.kind === 'mouse_move') {
      out.push({ type: 'mouse_move', dx: s.dx, dy: s.dy })
    } else if (s.kind === 'keyboard') {
      out.push({ type: 'keyboard', action: s.action, value: s.value as number })
    } else {
      out.push({ type: 'mouse_button', action: s.action, value: s.value as MouseButton })
    }
    out.push({ type: 'delay', value: s.delay })
  }
  return out
}

const fromEvents = (events: MacroEvent[]): Step[] => {
  const steps: Step[] = []
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!
    const next = events[i + 1]
    const delay = next?.type === 'delay' ? next.value : 0
    if (e.type === 'delay') continue
    if (e.type === 'mouse_move') steps.push({ kind: 'mouse_move', value: 0, action: 'down', delay, dx: e.dx, dy: e.dy })
    else steps.push({ kind: e.type, value: e.value, action: e.action, delay, dx: 0, dy: 0 })
    if (events[i + 1]?.type === 'delay') i++
  }
  return steps
}

export function createMacroPanel(host: HTMLElement, h: MacroHooks) {
  host.innerHTML = `
    <h2>Макросы</h2>
    <p class="lede">Последовательность нажатий в одном из 50 слотов. Соберите шаги, сохраните
      слот, затем назначьте его клавише во вкладке «Раскладка».</p>
    <div class="grp-title">Слот</div>
    <div class="toolrow">
      <div class="row2">
        <label class="fld"><span>Слот</span><select data-slot></select></label>
        <label class="fld"><span>Повторов</span><input type="number" min="0" max="65535" value="0" data-repeat></label>
      </div>
      <div class="btns">
        <button class="primary" data-save>Сохранить</button>
        <button data-clear>Очистить слот</button>
      </div>
    </div>
    <div class="copyrow">
      <label class="fld"><span>Другой слот</span><select data-copyslot></select></label>
      <div class="btns">
        <button data-copy-in>Взять шаги оттуда</button>
        <button data-copy-out>Записать копию туда</button>
      </div>
    </div>
    <p class="hint" data-copyhint>«Оттуда» только читает чужой слот в редактор, «туда» перезаписывает его.</p>
    <div class="grp-title">Шаг</div>
    <div class="stepform">
      <label class="fld"><span>Тип</span><select data-kind>
        <option value="keyboard">Клавиша</option>
        <option value="mouse_button">Кнопка мыши</option>
        <option value="mouse_move">Движение мыши</option>
      </select></label>
      <label class="fld" data-keyrow><span>Клавиша</span><select data-key></select></label>
      <label class="fld" data-btnrow hidden><span>Кнопка</span><select data-btn></select></label>
      <label class="fld" data-actrow><span>Действие</span><select data-act>
        <option value="down">Нажатие</option><option value="up">Отпускание</option>
      </select></label>
      <div class="fld" data-moverow hidden><span>Смещение DX / DY</span>
        <div class="moverow-inputs">
          <input type="number" value="0" data-dx aria-label="Смещение по X">
          <input type="number" value="0" data-dy aria-label="Смещение по Y">
        </div>
      </div>
      <label class="fld"><span>Задержка, мс</span><input type="number" min="0" value="30" data-delay></label>
      <button data-add>Добавить шаг</button>
    </div>
    <div class="steps-head">
      <h3>Шаги</h3>
      <p class="dur" data-total>Длительность появится с первыми шагами</p>
    </div>
    <div class="steps" data-steps></div>
    <div class="hint" data-msg aria-live="polite"></div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const slotSel = q<HTMLSelectElement>('[data-slot]')!
  const repeat = q<HTMLInputElement>('[data-repeat]')!
  const stepsBox = q('[data-steps]')!
  const kindSel = q<HTMLSelectElement>('[data-kind]')!
  const keySel = q<HTMLSelectElement>('[data-key]')!
  const btnSel = q<HTMLSelectElement>('[data-btn]')!
  const actSel = q<HTMLSelectElement>('[data-act]')!
  const dxIn = q<HTMLInputElement>('[data-dx]')!
  const dyIn = q<HTMLInputElement>('[data-dy]')!
  const delayIn = q<HTMLInputElement>('[data-delay]')!
  const msg = q('[data-msg]')!
  const totalOut = q('[data-total]')!
  const copySel = q<HTMLSelectElement>('[data-copyslot]')!
  const copyIn = q<HTMLButtonElement>('[data-copy-in]')!
  const copyOut = q<HTMLButtonElement>('[data-copy-out]')!

  for (let s = 0; s < 50; s++) {
    const o = document.createElement('option')
    o.value = String(s)
    o.textContent = `Макрос ${s}`
    slotSel.append(o)
    const c = document.createElement('option')
    c.value = String(s)
    c.textContent = `Макрос ${s}`
    copySel.append(c)
  }
  copySel.value = '1'
  for (const k of keyOptions) {
    const o = document.createElement('option')
    o.value = String(k.usage)
    o.textContent = `${k.label} (0x${k.usage!.toString(16)})`
    keySel.append(o)
  }
  for (const b of MOUSE_BUTTONS) {
    const o = document.createElement('option')
    o.value = b
    o.textContent = MOUSE_LABEL[b]
    btnSel.append(o)
  }

  let steps: Step[] = []
  /** slot being dragged, kept in the closure: jsdom and Firefox give no
   *  reliable dataTransfer during dragover, and we never need one */
  let dragFrom: number | null = null
  let copyTimer = 0

  const onePassMs = () => steps.reduce((n, s) => n + Math.max(0, s.delay), 0)
  const fmtMs = (ms: number) =>
    ms < 1000 ? `${ms} мс` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1).replace('.', ',')} с`

  /** Timing the board keeps is the delay after each event: repeats multiply
   *  the pass, nothing else adds time. */
  const renderTotal = () => {
    if (steps.length === 0) {
      totalOut.textContent = 'Длительность появится с первыми шагами'
      return
    }
    const pass = onePassMs()
    const reps = Math.max(0, Number(repeat.value) || 0)
    const head = `Проход: ${fmtMs(pass)}`
    totalOut.textContent = pass === 0
      ? `${head}. Задержек нет, так что время прохода назовёт только клавиатура`
      : reps > 0
        ? `${head} · ${reps} ${plural(reps, 'повтор', 'повтора', 'повторов')}: ${fmtMs(pass * (reps + 1))} всего`
        : `${head} · без повторов`
  }
  repeat.addEventListener('input', renderTotal)

  const render = () => {
    stepsBox.replaceChildren()
    cancelCopyConfirm()
    renderTotal()
    if (steps.length === 0) {
      const p = document.createElement('div')
      p.className = 'empty'
      p.textContent = 'Шагов нет. Соберите последовательность выше и сохраните слот.'
      stepsBox.append(p)
      return
    }
    steps.forEach((s, idx) => {
      const row = document.createElement('div')
      row.className = 'step'
      row.dataset.index = String(idx)
      row.draggable = true
      row.title = 'Перетащите, чтобы изменить порядок'
      row.addEventListener('dragstart', (e) => {
        dragFrom = idx
        row.classList.add('dragging')
        // a transfer object exists on real drags only; the closure holds the index
        e.dataTransfer?.setData('text/plain', String(idx))
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      })
      row.addEventListener('dragend', () => endDrag())
      row.addEventListener('dragover', (e) => {
        if (dragFrom === null || dragFrom === idx) return
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
        const box = row.getBoundingClientRect()
        const after = e instanceof MouseEvent && e.clientY > box.top + box.height / 2
        row.classList.toggle('drop-after', after)
        row.classList.toggle('drop-before', !after)
      })
      row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'))
      row.addEventListener('drop', (e) => {
        e.preventDefault()
        if (dragFrom === null) return
        const box = row.getBoundingClientRect()
        const after = e instanceof MouseEvent && e.clientY > box.top + box.height / 2
        // insertion point in the current array, corrected for the slot we remove
        const anchor = idx + (after ? 1 : 0)
        const to = dragFrom < anchor ? anchor - 1 : anchor
        const [moved] = steps.splice(dragFrom, 1)
        if (moved) steps.splice(Math.max(0, Math.min(steps.length, to)), 0, moved)
        endDrag()
        render()
      })
      const span = document.createElement('span')
      span.textContent = `${idx + 1}. ${stepLabel(s)}`

      const move = (dir: -1 | 1, title: string) => {
        const b = document.createElement('button')
        b.className = 'icon'
        b.textContent = dir < 0 ? '↑' : '↓'
        b.title = title
        b.setAttribute('aria-label', `${title}: ${stepLabel(s)}`)
        b.disabled = idx + dir < 0 || idx + dir >= steps.length
        b.addEventListener('click', () => {
          const to = idx + dir
          if (to < 0 || to >= steps.length) return
          ;[steps[idx], steps[to]] = [steps[to]!, steps[idx]!]
          render()
        })
        return b
      }

      const del = document.createElement('button')
      del.textContent = 'Убрать'
      del.setAttribute('aria-label', `Убрать шаг ${idx + 1}: ${stepLabel(s)}`)
      del.addEventListener('click', () => {
        steps.splice(idx, 1)
        render()
      })
      const acts = document.createElement('div')
      acts.className = 'step-acts'
      acts.append(move(-1, 'Выше'), move(1, 'Ниже'), del)
      row.append(span, acts)
      stepsBox.append(row)
    })
  }

  const endDrag = () => {
    dragFrom = null
    for (const el of Array.from(stepsBox.querySelectorAll('.step')))
      el.classList.remove('dragging', 'drop-before', 'drop-after')
  }

  const syncForm = () => {
    const k = kindSel.value
    q('[data-keyrow]')!.hidden = k !== 'keyboard'
    q('[data-btnrow]')!.hidden = k !== 'mouse_button'
    q('[data-actrow]')!.hidden = k === 'mouse_move'
    q('[data-moverow]')!.hidden = k !== 'mouse_move'
  }
  kindSel.addEventListener('change', syncForm)
  syncForm()

  const load = async (preserveMsg = false) => {
    if (!h.ready()) return
    if (!preserveMsg) setHint(msg, 'Чтение…', 'busy')
    try {
      const m = await h.load(Number(slotSel.value))
      steps = fromEvents(m.events)
      repeat.value = String(m.repeatCount)
      render()
      // After save/clear the caller already showed a success message.
      if (!preserveMsg) setHint(msg, '', 'info')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  }
  slotSel.addEventListener('change', () => void load())

  q('[data-add]')!.addEventListener('click', () => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const delay = Math.max(0, Number(delayIn.value) || 0)
    if (kindSel.value === 'keyboard')
      steps.push({ kind: 'keyboard', value: Number(keySel.value), action: actSel.value as 'down' | 'up', delay, dx: 0, dy: 0 })
    else if (kindSel.value === 'mouse_button')
      steps.push({ kind: 'mouse_button', value: btnSel.value as MouseButton, action: actSel.value as 'down' | 'up', delay, dx: 0, dy: 0 })
    else
      steps.push({ kind: 'mouse_move', value: 0, action: 'down', delay, dx: Number(dxIn.value) || 0, dy: Number(dyIn.value) || 0 })
    render()
  })

  const guard = async (fn: () => Promise<void>, ok: string) => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(msg, 'Запись…', 'busy')
    try {
      await fn()
      setHint(msg, ok, 'ok')
      await load(true)
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  }
  q('[data-save]')!.addEventListener('click', () =>
    void guard(
      () => h.save(Number(slotSel.value), toEvents(steps), Math.max(0, Number(repeat.value) || 0)),
      'Макрос сохранён ✓',
    ),
  )
  q('[data-clear]')!.addEventListener('click', () =>
    void guard(() => h.clear(Number(slotSel.value)), 'Слот очищен ✓'),
  )

  /** Copying has to be explicit about which slot ends up overwritten, so the
   *  write direction asks twice and names what sits on the target. */
  const cancelCopyConfirm = () => {
    window.clearTimeout(copyTimer)
    copyOut.removeAttribute('aria-confirm')
    copyOut.textContent = 'Записать копию туда'
  }
  const copyTarget = () => Number(copySel.value)

  copyIn.addEventListener('click', async () => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    cancelCopyConfirm()
    if (copyTarget() === Number(slotSel.value)) {
      setHint(msg, 'Это и есть текущий слот', 'warn')
      return
    }
    setHint(msg, 'Чтение…', 'busy')
    try {
      const src = await h.load(copyTarget())
      steps = fromEvents(src.events)
      repeat.value = String(src.repeatCount)
      render()
      setHint(msg, `Шаги макроса ${copyTarget()} взяты в редактор - слот ${slotSel.value} ещё не изменён`, 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })

  copyOut.addEventListener('click', async () => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const target = copyTarget()
    if (target === Number(slotSel.value)) {
      setHint(msg, 'Это и есть текущий слот - используйте «Сохранить»', 'warn')
      return
    }
    if (!copyOut.hasAttribute('aria-confirm')) {
      let about = `Слот ${target} будет перезаписан (${steps.length} ${plural(steps.length, 'шаг', 'шага', 'шагов')})`
      try {
        const cur = await h.load(target)
        const n = fromEvents(cur.events).length
        about = n
          ? `В слоте ${target} уже ${n} ${plural(n, 'шаг', 'шага', 'шагов')} - перезаписать?`
          : `Слот ${target} пуст - записать ${steps.length} ${plural(steps.length, 'шаг', 'шага', 'шагов')}?`
      } catch {
        // an unreadable target still asks, just without naming its contents
      }
      copyOut.setAttribute('aria-confirm', 'true')
      copyOut.textContent = about
      setHint(msg, 'Копия запишется в другой слот; текущий останется как есть. Кнопка отпустит через 6 с.', 'warn')
      window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(cancelCopyConfirm, 6000)
      return
    }
    cancelCopyConfirm()
    try {
      await h.save(target, toEvents(steps), Math.max(0, Number(repeat.value) || 0))
      slotSel.value = String(target)
      await load()
      setHint(msg, `Копия записана в макрос ${target} ✓`, 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })
  copySel.addEventListener('change', cancelCopyConfirm)
  slotSel.addEventListener('change', cancelCopyConfirm)

  render()
  return { load, render }
}
