import { bindingLabel, bindingToQuad, CONSUMER_KEYS, decodeKeymap, FACTORY_MATRIX, KNOB_SLOTS, quadToBinding, type Binding } from '../protocol/keymap'
import { KEYMAP, type KeyDef , setHint} from './model'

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
    <div class="remap-grid">
      <div class="remap-card">
        <h3>Клавиша</h3>
        <button data-pick-key>Выбрать на клавиатуре</button>
        <p class="hint" data-pick-hint>Нажмите клавишу-источник</p>
      </div>
      <div class="remap-card">
        <h3>Медиа</h3>
        <select data-cardmedia aria-label="Медиа-клавиша"></select>
        <button data-write-media>Записать</button>
      </div>
      <div class="remap-card">
        <h3>Макрос</h3>
        <select data-cardmacro aria-label="Макрос"></select>
        <select data-cardmtype aria-label="Тип макроса">
          <option value="repeat_times">Повтор при удержании</option>
          <option value="on_off">Вкл/выкл</option>
          <option value="touch_repeat">Повтор по касанию</option>
        </select>
        <button data-write-macro>Записать</button>
      </div>
      <div class="remap-card">
        <h3>Отключить</h3>
        <p class="hint">Клавиша перестаёт что-либо делать</p>
        <button data-write-disable>Записать</button>
      </div>
    </div>
    <div class="btns">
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
  const mediaSel = q<HTMLSelectElement>('[data-cardmedia]')!
  const macroSel = q<HTMLSelectElement>('[data-cardmacro]')!
  const mtypeSel = q<HTMLSelectElement>('[data-cardmtype]')!
  const selInfo = q('[data-sel]')!
  const diffsBox = q('[data-diffs]')!
  const msg = q('[data-msg]')!
  const cache = new Map<number, Uint8Array>()
  let selected: number | null = null

  for (const c of CONSUMER_KEYS) {
    const o = document.createElement('option')
    o.value = String(c.usage)
    o.textContent = c.label
    mediaSel.append(o)
  }
  for (let m = 0; m < 50; m++) {
    const o = document.createElement('option')
    o.value = String(m)
    o.textContent = `Макрос ${m}`
    macroSel.append(o)
  }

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
    setHint(msg, 'Чтение слоя…', 'busy')
    try {
      cache.set(Number(layerSel.value), await h.load(Number(layerSel.value)))
      render()
      setHint(msg, '', 'info')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  }
  layerSel.addEventListener('change', () => void load())

  const doWrite = async (slot: number, quad: [number, number, number, number], ok: string) => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(msg, 'Запись…', 'busy')
    try {
      await h.apply(Number(layerSel.value), slot, quad)
      cache.delete(Number(layerSel.value))
      await load()
      setHint(msg, ok, 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  }
  const writeSelected = (b: Binding) => {
    if (selected === null) {
      setHint(msg, 'Сначала выберите клавишу', 'warn')
      return
    }
    void doWrite(selected, bindingToQuad(b), 'Назначение записано ✓')
  }
  // Capture mode: source key is picked by clicking it on the keyboard,
  // no 80-item dropdown. Target = previously selected slot.
  let pickingSource = false
  const pickHint = q('[data-pick-hint]')!
  q('[data-pick-key]')!.addEventListener('click', () => {
    if (selected === null) {
      setHint(msg, 'Сначала выберите целевую клавишу', 'warn')
      return
    }
    pickingSource = true
    pickHint.textContent = 'Теперь нажмите клавишу-источник на клавиатуре'
  })
  const sourcePicked = (key: KeyDef) => {
    pickingSource = false
    pickHint.textContent = 'Нажмите клавишу-источник'
    if (selected === null || key.usage === null) return
    void doWrite(selected, bindingToQuad({ type: 'key', usage: key.usage }), `${KEYMAP.find((k) => k.slot === selected)?.label} → ${key.label} ✓`)
  }
  q('[data-write-media]')!.addEventListener('click', () => writeSelected({ type: 'consumer', usage: Number(mediaSel.value) }))
  q('[data-write-macro]')!.addEventListener('click', () => writeSelected({ type: 'macro', macroType: mtypeSel.value as 'repeat_times' | 'on_off' | 'touch_repeat', macroIndex: Number(macroSel.value) }))
  q('[data-write-disable]')!.addEventListener('click', () => writeSelected({ type: 'forbidden' }))
  q('[data-restore]')!.addEventListener('click', () => {
    if (selected === null) {
      setHint(msg, 'Сначала выберите клавишу', 'warn')
      return
    }
    void doWrite(selected, [...FACTORY_MATRIX.subarray(selected * 4, selected * 4 + 4)] as [number, number, number, number], 'Заводское назначение восстановлено ✓')
  })

  render()
  return {
    load,
    isPickingSource: () => pickingSource,
    sourcePicked,
    select(slot: number) {
      selected = slot
      render()
    },
  }
}
