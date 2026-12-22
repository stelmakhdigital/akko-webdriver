import { bindingLabel, bindingToQuad, CONSUMER_KEYS, decodeKeymap, FACTORY_MATRIX, KNOB_SLOTS, quadToBinding, type Binding } from '../protocol/keymap'
import { KEYMAP } from './model'

export interface KeymapHooks {
  ready: () => boolean
  load: (layer: number) => Promise<Uint8Array>
  apply: (layer: number, slot: number, quad: [number, number, number, number]) => Promise<void>
}

const keyOptions = [...new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k])).values()]

export function createKeymapPanel(host: HTMLElement, h: KeymapHooks) {
  host.innerHTML = `
    <h2>Раскладка</h2>
    <label class="fld"><span>Слой</span><select data-layer>
      <option value="0">Слой 0 (основной)</option>
      <option value="1">Слой 1</option>
      <option value="2">Слой 2 (Fn)</option>
      <option value="3">Слой 3</option>
    </select></label>
    <p class="hint" data-sel>Выберите клавишу на клавиатуре выше</p>
    <label class="fld"><span>Новое назначение</span><select data-kind>
      <option value="key">Клавиша</option>
      <option value="forbidden">Отключить</option>
      <option value="macro">Макрос</option>
    </select></label>
    <label class="fld" data-keyrow><span>Клавиша</span><select data-key></select></label>
    <div data-macrorow hidden>
      <label class="fld"><span>Макрос</span><select data-macro></select></label>
      <label class="fld"><span>Тип макроса</span><select data-mtype>
        <option value="repeat_times">Повтор при удержании</option>
        <option value="on_off">Вкл/выкл</option>
        <option value="touch_repeat">Повтор по касанию</option>
      </select></label>
    </div>
    <div class="btns">
      <button data-apply>Применить</button>
      <button data-restore>Вернуть заводское</button>
    </div>
    <h3>Крутилка</h3>
    <div class="knobrows" data-knob></div>
    <h3>Изменённые клавиши</h3>
    <div class="diffs" data-diffs></div>
    <div class="hint" data-msg></div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const layerSel = q<HTMLSelectElement>('[data-layer]')!
  const kindSel = q<HTMLSelectElement>('[data-kind]')!
  const keySel = q<HTMLSelectElement>('[data-key]')!
  const macroSel = q<HTMLSelectElement>('[data-macro]')!
  const mtypeSel = q<HTMLSelectElement>('[data-mtype]')!
  const selInfo = q('[data-sel]')!
  const diffsBox = q('[data-diffs]')!
  const msg = q('[data-msg]')!
  const cache = new Map<number, Uint8Array>()
  let selected: number | null = null

  for (const k of keyOptions) {
    const o = document.createElement('option')
    o.value = String(k.usage)
    o.textContent = `${k.label} (0x${k.usage!.toString(16)})`
    keySel.append(o)
  }
  for (let m = 0; m < 50; m++) {
    const o = document.createElement('option')
    o.value = String(m)
    o.textContent = `Макрос ${m}`
    macroSel.append(o)
  }

  const syncForm = () => {
    q('[data-keyrow]')!.hidden = kindSel.value !== 'key'
    q('[data-macrorow]')!.hidden = kindSel.value !== 'macro'
  }
  kindSel.addEventListener('change', syncForm)
  syncForm()

  const knobBox = q('[data-knob]')!

  const renderKnob = () => {
    const live = cache.get(Number(layerSel.value))
    knobBox.replaceChildren()
    for (const { slot, label } of KNOB_SLOTS) {
      const row = document.createElement('div')
      row.className = 'knobrow'
      const cur: Binding = live ? quadToBinding([...live.subarray(slot * 4, slot * 4 + 4)] as [number, number, number, number]) : { type: 'unknown', quad: [0, 0, 0, 0] }
      const head = document.createElement('span')
      head.textContent = `${label}: ${live ? bindingLabel(cur) : '—'}`
      const kind = document.createElement('select')
      kind.setAttribute('aria-label', `${label}: тип`)
      for (const [v, t] of [['consumer', 'Медиа'], ['key', 'Клавиша'], ['forbidden', 'Отключить']] as const) {
        const o = document.createElement('option')
        o.value = v; o.textContent = t
        kind.append(o)
      }
      kind.value = cur.type === 'key' ? 'key' : cur.type === 'consumer' ? 'consumer' : 'forbidden'
      const value = document.createElement('select')
      value.setAttribute('aria-label', `${label}: значение`)
      const fillValue = () => {
        value.replaceChildren()
        const list = kind.value === 'consumer' ? CONSUMER_KEYS.map((c) => ({ value: String(c.usage), text: c.label })) : keyOptions.map((k) => ({ value: String(k.usage), text: `${k.label} (0x${k.usage!.toString(16)})` }))
        for (const item of list) {
          const o = document.createElement('option')
          o.value = item.value; o.textContent = item.text
          value.append(o)
        }
        value.value = String((cur.type === 'consumer' || cur.type === 'key') && kind.value === cur.type ? cur.usage : list[0]?.value ?? '')
        value.hidden = kind.value === 'forbidden'
      }
      fillValue()
      kind.addEventListener('change', fillValue)
      const apply = document.createElement('button')
      apply.textContent = 'Записать'
      apply.addEventListener('click', () => {
        const b: Binding = kind.value === 'consumer' ? { type: 'consumer', usage: Number(value.value) } : kind.value === 'key' ? { type: 'key', usage: Number(value.value) } : { type: 'forbidden' }
        void doWrite(slot, bindingToQuad(b), `${label} обновлено ✓`)
      })
      row.append(head, kind, value, apply)
      knobBox.append(row)
    }
  }

  const render = () => {
    const layer = Number(layerSel.value)
    const live = cache.get(layer)
    diffsBox.replaceChildren()
    if (live) {
      const diffs = decodeKeymap(live)
      if (diffs.length === 0) {
        const p = document.createElement('p')
        p.className = 'hint'
        p.textContent = 'Изменений нет — заводская раскладка'
        diffsBox.append(p)
      }
      for (const d of diffs) {
        const row = document.createElement('div')
        row.className = 'step'
        const name = KEYMAP.find((k) => k.slot === d.slot)?.label ?? `слот ${d.slot}`
        row.textContent = `${name} → ${bindingLabel(d.binding)}`
        diffsBox.append(row)
      }
    }
    if (selected !== null) {
      const key = KEYMAP.find((k) => k.slot === selected)
      let cur: Binding = { type: 'key', usage: key?.usage ?? 0 }
      if (live) cur = quadToBinding([...live.subarray(selected * 4, selected * 4 + 4)] as [number, number, number, number])
      selInfo.textContent = `Выбрано: ${key?.label ?? `слот ${selected}`} · сейчас: ${bindingLabel(cur)}`
    }
    renderKnob()
  }

  const load = async () => {
    if (!h.ready()) return
    msg.textContent = 'Чтение слоя…'
    try {
      cache.set(Number(layerSel.value), await h.load(Number(layerSel.value)))
      render()
      msg.textContent = ''
    } catch (e) {
      msg.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
    }
  }
  layerSel.addEventListener('change', () => void load())

  const doWrite = async (slot: number, quad: [number, number, number, number], ok: string) => {
    if (!h.ready()) {
      msg.textContent = 'Подключите клавиатуру'
      return
    }
    msg.textContent = 'Запись…'
    try {
      await h.apply(Number(layerSel.value), slot, quad)
      cache.delete(Number(layerSel.value))
      await load()
      msg.textContent = ok
    } catch (e) {
      msg.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
    }
  }
  q('[data-apply]')!.addEventListener('click', () => {
    if (selected === null) {
      msg.textContent = 'Сначала выберите клавишу'
      return
    }
    const b: Binding =
      kindSel.value === 'forbidden'
        ? { type: 'forbidden' }
        : kindSel.value === 'macro'
          ? { type: 'macro' as const, macroType: mtypeSel.value as 'repeat_times' | 'on_off' | 'touch_repeat', macroIndex: Number(macroSel.value) }
          : { type: 'key', usage: Number(keySel.value) }
    void doWrite(selected ?? -1, bindingToQuad(b), 'Назначение записано ✓')
  })
  q('[data-restore]')!.addEventListener('click', () =>
    void doWrite(selected ?? -1, [...FACTORY_MATRIX.subarray(selected! * 4, selected! * 4 + 4)] as [number, number, number, number], 'Заводское назначение восстановлено ✓'),
  )

  render()
  return {
    load,
    select(slot: number) {
      selected = slot
      render()
    },
  }
}
