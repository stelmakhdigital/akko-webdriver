import {
  bindingLabel,
  bindingToQuad,
  CONSUMER_KEYS,
  decodeKeymap,
  diffMatrices,
  FACTORY_MATRIX,
  findConflicts,
  KNOB_SLOTS,
  MATRIX_PROFILE,
  quadToBinding,
  type Binding,
} from '../protocol/keymap'
import { KEYMAP, type KeyDef, plural, setHint } from './model'

export interface KeymapHooks {
  ready: () => boolean
  load: (layer: number) => Promise<Uint8Array>
  apply: (layer: number, slot: number, quad: [number, number, number, number]) => Promise<void>
  /** point the deck at a set of keys (null clears); one owner at a time */
  focusGroup: (slots: number[] | null) => void
  /** profile the board is running right now (0x84); -1 when unknown */
  activeProfile: () => number
  /** switch the running profile (0x04) */
  setActiveProfile: (index: number) => Promise<void>
}

const labelOf = (slot: number) => KEYMAP.find((k) => k.slot === slot)?.label ?? `слот ${slot}`

const keyOptions = [...new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k])).values()]

export function createKeymapPanel(host: HTMLElement, h: KeymapHooks) {
  host.innerHTML = `
    <h2>Раскладка</h2>
    <p class="lede">Что клавиша отправляет компьютеру. Выберите клавишу на схеме выше, затем
      один из способов ниже и «Записать».</p>
    <div class="layerrow">
      <label class="fld"><span>Слой</span><select data-layer>
        <option value="0">Слой 0 (основной)</option>
        <option value="1">Слой 1</option>
        <option value="2">Слой 2 (Fn)</option>
        <option value="3">Слой 3</option>
      </select></label>
      <div class="profilebox">
        <span class="profile-chip" data-active data-on="false">Активный профиль: —</span>
      </div>
    </div>
    <div class="profilerow">
      <label class="fld"><span>Профиль</span><select data-profile>
        <option value="0">Профиль 0</option>
        <option value="1">Профиль 1</option>
        <option value="2">Профиль 2</option>
        <option value="3">Профиль 3</option>
      </select></label>
      <button data-activate disabled>Переключить профиль</button>
    </div>
    <div class="hint" data-profilehint></div>
    <p class="hint" data-sel>Выберите клавишу на клавиатуре выше</p>
    <div class="remap-grid">
      <div class="remap-card">
        <h3>Клавиша</h3>
        <p class="hint">Отправить обычной клавишей: нажмите кнопку и вдавите клавишу-источник.</p>
        <button data-pick-key>Выбрать на клавиатуре</button>
        <p class="hint" data-pick-hint>Нажмите клавишу-источник</p>
      </div>
      <div class="remap-card">
        <h3>Медиа</h3>
        <p class="hint">Громкость, воспроизведение, сон: consumer-коды вместо клавиши.</p>
        <select data-cardmedia aria-label="Медиа-клавиша"></select>
        <button data-write-media>Записать</button>
      </div>
      <div class="remap-card">
        <h3>Макрос</h3>
        <p class="hint">Запустить последовательность из слота макросов.</p>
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
        <p class="hint">Клавиша перестаёт что-либо делать: полезно против случайных нажатий.</p>
        <button data-write-disable>Записать</button>
      </div>
    </div>
    <div class="btns">
      <button data-restore>Вернуть заводское</button>
    </div>
    <h3>Проверка</h3>
    <div class="audit" data-conflicts></div>
    <div class="cmp">
      <label class="fld"><span>Сравнить слой с</span><select data-cmp>
        <option value="-1">не сравнивать</option>
        <option value="0">слой 0</option>
        <option value="1">слой 1</option>
        <option value="2">слой 2</option>
        <option value="3">слой 3</option>
      </select></label>
      <div class="audit" data-cmpout></div>
    </div>
    <h3>Крутилка</h3>
    <div class="btns presets" data-knobpresets></div>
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
  const conflictsBox = q('[data-conflicts]')!
  const cmpSel = q<HTMLSelectElement>('[data-cmp]')!
  const cmpOut = q('[data-cmpout]')!
  const msg = q('[data-msg]')!
  const cache = new Map<number, Uint8Array>()
  let selected: number | null = null
  /** a clicked conflict points the deck at those keys, a layer comparison at the
   *  keys that differ. Only one of them is the owner at a time, and a re-render
   *  must not steal the highlight from the other one. */
  let focusSlots: number[] | null = null
  let focusSource: 'conflict' | 'compare' | null = null
  let focusConflictKey: string | null = null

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
  const presetBox = q('[data-knobpresets]')!
  const activeChip = q('[data-active]')!
  const activateBtn = q<HTMLButtonElement>('[data-activate]')!
  const profileSel = q<HTMLSelectElement>('[data-profile]')!
  const profileHint = q('[data-profilehint]')!
  /** a pending choice in the profile select must survive the repaints around it */
  let profileTouched = false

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

  /** Ready-made knob sets: the driver ships these three codes as the factory
   *  volume knob (AudioVolumeDown / Mute / Up), and media transport is the other
   *  thing nobody wants to pick off a 80-item list by hand. */
  const KNOB_PRESETS: ReadonlyArray<{ label: string; codes: [number, number, number] }> = [
    { label: 'Громкость', codes: [234, 233, 232] },
    { label: 'Треки', codes: [198, 197, 205] },
  ]

  const renderPresets = () => {
    presetBox.replaceChildren()
    for (const preset of KNOB_PRESETS) {
      const b = document.createElement('button')
      b.textContent = preset.label
      b.title = `${KNOB_SLOTS.map((k, i) => `${k.label}: ${preset.codes[i]}`).join(', ')}`
      b.addEventListener('click', () => void applyPreset(preset))
      presetBox.append(b)
    }
  }

  const applyPreset = async (preset: { label: string; codes: [number, number, number] }) => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const layer = Number(layerSel.value)
    setHint(msg, `Записываю «${preset.label}»…`, 'busy')
    try {
      for (const [i, { slot }] of KNOB_SLOTS.entries())
        await h.apply(layer, slot, bindingToQuad({ type: 'consumer', usage: preset.codes[i]! }))
      cache.delete(layer)
      await load()
      setHint(msg, `Крутилка: ${preset.label} ✓`, 'ok')
    } catch (e) {
      cache.delete(layer)
      void load()
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  }

  /** Which profile the board runs, and the way to change it.
   *
   *  A profile is one of the four configurations in the keyboard's memory. The layer
   *  select above is a matrix *inside* profile 0, because per-profile matrix access
   *  has never been verified on a live board. Reading the profile number off that
   *  select made two different things look like one, and profiles seemed missing.
   */
  const renderProfile = () => {
    const active = h.activeProfile()
    activeChip.textContent = active >= 0 ? `Активный профиль: ${active}` : 'Активный профиль: —'
    activeChip.dataset.on = String(active >= 0)
    if (active >= 0 && !profileTouched) profileSel.value = String(active)
    const want = Number(profileSel.value)
    activateBtn.disabled = !h.ready() || active === want
    activateBtn.textContent = active === want ? 'Уже активен' : `Переключить на профиль ${want}`
    setHint(
      profileHint,
      active < 0
        ? 'Профили - четыре конфигурации в памяти клавиатуры. Активный виден после подключения.'
        : active === MATRIX_PROFILE
          ? `Назначения ниже читаются и пишутся в профиле ${MATRIX_PROFILE} - он сейчас и активен.`
          : `Активен профиль ${active}, а назначения ниже читаются и пишутся в профиле ${MATRIX_PROFILE}. Пока клавиатура отвечает профилем ${active}, эти правки на неё не влияют.`,
      active > 0 ? 'warn' : 'info',
    )
  }

  const setFocus = (slots: number[] | null, source: 'conflict' | 'compare' | null = null) => {
    focusSlots = slots?.length ? slots : null
    focusSource = focusSlots ? source : null
    if (!focusSlots) focusConflictKey = null
    h.focusGroup(focusSlots)
  }

  /** Read the current layer without disturbing what is already on screen. */
  const layerMatrix = async (layer: number): Promise<Uint8Array | null> => {
    const hit = cache.get(layer)
    if (hit) return hit
    if (!h.ready()) return null
    try {
      const m = await h.load(layer)
      cache.set(layer, m)
      return m
    } catch {
      return null
    }
  }

  function renderConflicts(live: Uint8Array | undefined) {
    conflictsBox.replaceChildren()
    if (!live) {
      const p = document.createElement('p')
      p.className = 'hint'
      p.textContent = 'Конфликты видно после чтения слоя'
      conflictsBox.append(p)
      return
    }
    const found = findConflicts(live)
    if (!found.length) {
      const p = document.createElement('p')
      p.className = 'audit-ok'
      p.textContent = 'Конфликтов нет: каждая функция звучит с одной клавиши'
      conflictsBox.append(p)
      if (focusSource === 'conflict') setFocus(null)
      return
    }
    for (const g of found) {
      const key = `${bindingLabel(g.binding)}:${g.slots.join(',')}`
      const row = document.createElement('button')
      row.className = 'audit-row'
      row.setAttribute('aria-pressed', String(focusConflictKey === key))
      const what = document.createElement('b')
      what.textContent = bindingLabel(g.binding)
      const where = document.createElement('span')
      where.textContent = g.slots.map(labelOf).join(' · ')
      row.append(what, where)
      row.addEventListener('click', () => {
        if (focusSource === 'conflict' && focusConflictKey === key) {
          setFocus(null)
        } else {
          focusConflictKey = key
          setFocus(g.slots, 'conflict')
        }
        renderConflicts(cache.get(Number(layerSel.value)))
      })
      conflictsBox.append(row)
    }
    const note = document.createElement('p')
    note.className = 'hint'
    note.textContent = 'Нажми строку — клавиатура покажет эти клавиши. Крутилки не считаются, один макрос на нескольких клавишах — норма.'
    conflictsBox.append(note)
  }

  async function renderCompare(layer: number) {
    cmpOut.replaceChildren()
    const other = Number(cmpSel.value)
    if (other < 0 || other === layer) {
      if (focusSource === 'compare') setFocus(null)
      return
    }
    const mine = await layerMatrix(layer)
    const theirs = await layerMatrix(other)
    // the layer may have been read again meanwhile: do not paint over a newer choice
    if (other !== Number(cmpSel.value) || layer !== Number(layerSel.value)) return
    if (!mine || !theirs) {
      const p = document.createElement('p')
      p.className = 'hint'
      p.textContent = 'Подключите клавиатуру — нужно прочитать оба слоя'
      cmpOut.append(p)
      return
    }
    const diff = diffMatrices(mine, theirs)
    const head = document.createElement('p')
    head.className = diff.length ? 'audit-row head' : 'audit-ok'
    head.textContent = diff.length
      ? `${diff.length} ${plural(diff.length, 'клавиша отличается', 'клавиши отличаются', 'клавиш отличаются')} от слоя ${other}`
      : `Слой ${layer} совпадает со слоем ${other}`
    cmpOut.append(head)
    for (const d of diff.slice(0, 12)) {
      const row = document.createElement('p')
      row.className = 'audit-row'
      const what = document.createElement('b')
      what.textContent = labelOf(d.slot)
      const where = document.createElement('span')
      where.textContent = `сейчас: ${bindingLabel(d.a)} · слой ${other}: ${bindingLabel(d.b)}`
      row.append(what, where)
      cmpOut.append(row)
    }
    if (diff.length > 12) {
      const more = document.createElement('p')
      more.className = 'hint'
      more.textContent = `и ещё ${diff.length - 12}`
      cmpOut.append(more)
    }
    setFocus(diff.map((d) => d.slot), 'compare')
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
    renderConflicts(live)
    renderProfile()
    void renderCompare(layer)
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
  activateBtn.addEventListener('click', async () => {
    const index = Number(profileSel.value)
    profileTouched = true
    activateBtn.disabled = true
    setHint(msg, `Включаю профиль ${index}…`, 'busy')
    try {
      await h.setActiveProfile(index)
      renderProfile()
      cache.delete(Number(layerSel.value))
      await load()
      setHint(msg, `Клавиатура отвечает профилем ${index} ✓`, 'ok')
    } catch (e) {
      renderProfile()
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })
  profileSel.addEventListener('change', () => {
    profileTouched = true
    renderProfile()
  })
  layerSel.addEventListener('change', () => void load())
  cmpSel.addEventListener('change', () => {
    setFocus(null)
    render()
  })

  const doWrite = async (slot: number, quad: [number, number, number, number], ok: string) => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(msg, 'Запись…', 'busy')
    try {
      await h.apply(Number(layerSel.value), slot, quad)
      cache.delete(Number(layerSel.value))
      setFocus(null)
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

  renderPresets()
  render()
  return {
    load,
    /** the board's active layer changed elsewhere (a reconnect, a reset) */
    repaintProfile: renderProfile,
    /** called when the layout tab becomes the owner of the deck highlight */
    repaintFocus() {
      h.focusGroup(focusSlots)
    },
    isPickingSource: () => pickingSource,
    sourcePicked,
    select(slot: number) {
      selected = slot
      render()
    },
  }
}
