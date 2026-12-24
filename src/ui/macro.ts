import type { Macro, MacroEvent, MouseButton } from '../protocol/macro'
import { KEYMAP , setHint} from './model'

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

  for (let s = 0; s < 50; s++) {
    const o = document.createElement('option')
    o.value = String(s)
    o.textContent = `Макрос ${s}`
    slotSel.append(o)
  }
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

  const render = () => {
    stepsBox.replaceChildren()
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

  render()
  return { load, render }
}
