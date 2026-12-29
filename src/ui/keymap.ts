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
  type KeySystem,
} from '../protocol/keymap'
import { KEYMAP, type KeyDef, plural, setHint } from './model'

export interface KeymapHooks {
  ready: () => boolean
  load: (layer: number) => Promise<Uint8Array>
  apply: (layer: number, slot: number, quad: [number, number, number, number]) => Promise<void>
  loadFn: (fnIndex: number, system: KeySystem) => Promise<Uint8Array>
  applyFn: (fnIndex: number, system: KeySystem, slot: number, quad: [number, number, number, number]) => Promise<void>
  /** point the deck at a set of keys (null clears); one owner at a time */
  focusGroup: (slots: number[] | null) => void
  /** profile the board is running right now (0x84); -1 when unknown */
  activeProfile: () => number
  /** switch the running profile (0x04) */
  setActiveProfile: (index: number) => Promise<void>
  /** physical KBOPTION values; undefined means that no value was read */
  activeSystem: () => KeySystem | undefined
  activeFnIndex: () => number | undefined
}

type EditableSystem = 'win' | 'mac'
type MatrixContext =
  | { mode: 'normal'; layer: number }
  | { mode: 'fn'; fnIndex: number; system: EditableSystem }

const labelOf = (slot: number) => KEYMAP.find((k) => k.slot === slot)?.label ?? `слот ${slot}`

const keyOptions = [...new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k])).values()]

const FN_FACTORY_NOTE = 'Для Fn-слоёв сравнение, восстановление заводского назначения и diff с обычной заводской раскладкой отключены: заводские семантики Fn index 0/1 ещё не подтверждены.'
const FN_CONTEXT_HINT = 'Это только контекст редактирования: selectors не записывают KBOPTION и не переключают физический Mac/Win тумблер. Активные значения показаны отдельно.'

const isEditableSystem = (system: unknown): system is EditableSystem =>
  system === 'win' || system === 'mac'

const isSupportedFnIndex = (fnIndex: number | undefined): fnIndex is 0 | 1 =>
  fnIndex === 0 || fnIndex === 1

const activeSystemText = (system: unknown): string => {
  if (system === undefined || system === null || system === '') return 'неизвестен'
  if (system === 'win') return 'Win'
  if (system === 'mac') return 'Mac'
  if (system === 'ios') return 'iOS (не поддерживается для редактирования)'
  if (system === 'android') return 'Android (не поддерживается для редактирования)'
  return `неизвестен (${String(system)})`
}

const activeFnText = (fnIndex: unknown): string => {
  if (fnIndex === undefined || fnIndex === null || (typeof fnIndex === 'number' && Number.isNaN(fnIndex))) return 'неизвестен'
  if (typeof fnIndex === 'number' && isSupportedFnIndex(fnIndex)) return String(fnIndex)
  return `неподдерживается (${String(fnIndex)})`
}

export function createKeymapPanel(host: HTMLElement, h: KeymapHooks) {
  host.innerHTML = `
    <h2>Раскладка</h2>
    <p class="lede">Что клавиша отправляет компьютеру. Выберите клавишу на схеме выше, затем
      один из способов ниже и «Записать».</p>
    <div class="layerrow">
      <label class="fld"><span>Режим</span><select data-mode>
        <option value="normal">Основные слои</option>
        <option value="fn">Fn-слои</option>
      </select></label>
      <label class="fld" data-normal-layer><span>Слой</span><select data-layer>
        <option value="0">Слой 0 (основной)</option>
        <option value="1">Слой 1</option>
        <option value="2">Слой 2</option>
        <option value="3">Слой 3</option>
      </select></label>
      <div class="profilebox" data-normal-profile>
        <span class="profile-chip" data-active data-on="false">Активный профиль: —</span>
      </div>
    </div>
    <div class="layerrow" data-fn-controls hidden>
      <label class="fld"><span>Fn-слой</span><select data-fn-index data-fn-layer>
        <option value="0">Fn 0</option>
        <option value="1">Fn 1</option>
      </select></label>
      <label class="fld"><span>Система Fn</span><select data-fn-system>
        <option value="win">Win</option>
        <option value="mac">Mac</option>
      </select></label>
      <div class="profilebox">
        <span class="profile-chip" data-active-system data-on="false">Активный режим: —</span>
        <span class="profile-chip" data-active-fn-index data-active-fn data-on="false">Активный Fn-слой: —</span>
      </div>
    </div>
    <p class="hint" data-fn-hint hidden></p>
    <p class="hint" data-fn-disabled hidden></p>
    <div class="profilerow" data-profile-controls>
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
  const modeSel = q<HTMLSelectElement>('[data-mode]')!
  const layerSel = q<HTMLSelectElement>('[data-layer]')!
  const fnIndexSel = q<HTMLSelectElement>('[data-fn-index]')!
  const fnSystemSel = q<HTMLSelectElement>('[data-fn-system]')!
  const mediaSel = q<HTMLSelectElement>('[data-cardmedia]')!
  const macroSel = q<HTMLSelectElement>('[data-cardmacro]')!
  const mtypeSel = q<HTMLSelectElement>('[data-cardmtype]')!
  const selInfo = q('[data-sel]')!
  const diffsBox = q('[data-diffs]')!
  const conflictsBox = q('[data-conflicts]')!
  const cmpSel = q<HTMLSelectElement>('[data-cmp]')!
  const cmpOut = q('[data-cmpout]')!
  const msg = q('[data-msg]')!
  const normalLayerField = q<HTMLElement>('[data-normal-layer]')!
  const normalProfile = q<HTMLElement>('[data-normal-profile]')!
  const profileControls = q<HTMLElement>('[data-profile-controls]')!
  const fnControls = q<HTMLElement>('[data-fn-controls]')!
  const fnHint = q('[data-fn-hint]')!
  const fnDisabled = q('[data-fn-disabled]')!
  const activeSystemChip = q('[data-active-system]')!
  const activeFnChip = q('[data-active-fn-index]')!
  const restoreBtn = q<HTMLButtonElement>('[data-restore]')!

  /** Normal layers and FN contexts never share a cache entry. */
  const normalCache = new Map<number, Uint8Array>()
  const fnCache = new Map<string, Uint8Array>()
  const readSerial = new Map<string, number>()
  /** Explicit loads have their own ownership of the cache and the screen. */
  const loadSerial = new Map<string, number>()
  const pendingLoads = new Set<string>()
  /** Writes invalidate both comparison reads and any cache they might fill. */
  const pendingWrites = new Set<string>()
  const writeSerial = new Map<string, number>()
  let contextGeneration = 0
  let comparisonGeneration = 0
  let lastContext: MatrixContext | null = null
  /** The last context committed by a selector change or active-value repaint.
   *  Passive renders must not hide a hardware change from repaintProfile. */
  let lastRepaintContext: MatrixContext | null | undefined
  let selected: number | null = null
  let fnIndexTouched = false
  let fnSystemTouched = false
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

  const fnKey = (ctx: Extract<MatrixContext, { mode: 'fn' }>) => `${ctx.fnIndex}:${ctx.system}`
  const contextKey = (ctx: MatrixContext) => ctx.mode === 'normal' ? `normal:${ctx.layer}` : `fn:${fnKey(ctx)}`
  const currentContext = (): MatrixContext | null => {
    if (modeSel.value === 'normal') return { mode: 'normal', layer: Number(layerSel.value) }
    if (modeSel.value !== 'fn') return null
    const rawFnIndex = fnIndexSel.value
    if (rawFnIndex === '') return null
    const fnIndex = Number(rawFnIndex)
    const system = fnSystemSel.value
    if (!isSupportedFnIndex(fnIndex) || !isEditableSystem(system)) return null
    return { mode: 'fn', fnIndex, system }
  }
  const comparisonLayerPair = (): [number, number] | null => {
    if (modeSel.value !== 'normal') return null
    const current = currentContext()
    if (current?.mode !== 'normal') return null
    const other = Number(cmpSel.value)
    if (other < 0 || other === current.layer) return null
    return [current.layer, other]
  }
  const comparisonIncludes = (ctx: MatrixContext): boolean => {
    if (ctx.mode !== 'normal') return false
    const pair = comparisonLayerPair()
    return pair !== null && (pair[0] === ctx.layer || pair[1] === ctx.layer)
  }
  const matrixFor = (ctx: MatrixContext): Uint8Array | undefined =>
    ctx.mode === 'normal' ? normalCache.get(ctx.layer) : fnCache.get(fnKey(ctx))
  const putMatrix = (ctx: MatrixContext, matrix: Uint8Array) => {
    if (ctx.mode === 'normal') normalCache.set(ctx.layer, matrix)
    else fnCache.set(fnKey(ctx), matrix)
  }
  const deleteMatrix = (ctx: MatrixContext) => {
    if (ctx.mode === 'normal') normalCache.delete(ctx.layer)
    else fnCache.delete(fnKey(ctx))
  }
  const beginRead = (key: string): number => {
    const serial = (readSerial.get(key) ?? 0) + 1
    readSerial.set(key, serial)
    return serial
  }
  const beginLoad = (key: string): number => {
    const serial = (loadSerial.get(key) ?? 0) + 1
    loadSerial.set(key, serial)
    pendingLoads.add(key)
    return serial
  }
  const finishLoad = (key: string, serial: number) => {
    if (loadSerial.get(key) === serial) pendingLoads.delete(key)
  }
  /** A normal comparison may read another normal layer. FN operations must
   *  still belong to the exact selected FN context. */
  const isOperationCurrent = (ctx: MatrixContext, generation: number): boolean => {
    if (generation !== contextGeneration) return false
    if (ctx.mode === 'normal') return modeSel.value === 'normal'
    const current = currentContext()
    return current?.mode === 'fn' && contextKey(current) === contextKey(ctx)
  }
  const isActiveContext = (ctx: MatrixContext, generation: number): boolean => {
    if (!isOperationCurrent(ctx, generation)) return false
    const current = currentContext()
    return current !== null && contextKey(current) === contextKey(ctx)
  }
  const readMatrix = (ctx: MatrixContext): Promise<Uint8Array> =>
    ctx.mode === 'normal' ? h.load(ctx.layer) : h.loadFn(ctx.fnIndex, ctx.system)
  const writeMatrix = async (
    ctx: MatrixContext,
    slot: number,
    quad: [number, number, number, number],
  ): Promise<void> => {
    if (ctx.mode === 'normal') await h.apply(ctx.layer, slot, quad)
    else await h.applyFn(ctx.fnIndex, ctx.system, slot, quad)
  }

  /** Active hardware values are read-only facts. Editable selectors start from
   *  supported values, but an unknown/unsupported value leaves them blank rather
   *  than silently turning it into Win or Fn 0. */
  const renderContext = () => {
    const activeSystem = h.activeSystem()
    const activeFnIndex = h.activeFnIndex()
    const fnMode = modeSel.value === 'fn'
    if (!fnIndexTouched)
      fnIndexSel.value = isSupportedFnIndex(activeFnIndex) ? String(activeFnIndex) : ''
    if (!fnSystemTouched)
      fnSystemSel.value = isEditableSystem(activeSystem) ? activeSystem : ''

    activeSystemChip.textContent = `Активный режим: ${activeSystemText(activeSystem)}`
    activeSystemChip.dataset.on = String(activeSystem !== undefined)
    activeFnChip.textContent = `Активный Fn-слой: ${activeFnText(activeFnIndex)}`
    activeFnChip.dataset.on = String(activeFnIndex !== undefined)
    normalLayerField.hidden = fnMode
    normalProfile.hidden = fnMode
    profileControls.hidden = fnMode
    profileHint.hidden = fnMode
    fnControls.hidden = !fnMode
    fnHint.hidden = !fnMode
    fnDisabled.hidden = !fnMode
    restoreBtn.disabled = fnMode
    cmpSel.disabled = fnMode
    host.dataset.mode = fnMode ? 'fn' : 'normal'
    fnHint.textContent = FN_CONTEXT_HINT
    fnDisabled.textContent = FN_FACTORY_NOTE
    if (fnMode && currentContext() === null)
      fnHint.textContent += ' Выберите доступные Fn-слой и систему вручную.'
    lastContext = currentContext()
  }

  const renderKnob = (ctx: MatrixContext | null, live: Uint8Array | undefined) => {
    knobBox.replaceChildren()
    if (!ctx) {
      const p = document.createElement('p')
      p.className = 'hint'
      p.textContent = 'Выберите Fn-слой и систему для чтения матрицы'
      knobBox.append(p)
      return
    }
    for (const { slot, label } of KNOB_SLOTS) {
      const row = document.createElement('div')
      row.className = 'knobrow'
      const cur: Binding = live ? quadToBinding([...live.subarray(slot * 4, slot * 4 + 4)] as [number, number, number, number]) : { type: 'unknown', quad: [0, 0, 0, 0] }
      const head = document.createElement('span')
      head.textContent = `${label}: ${live ? bindingLabel(cur) : '—'}`
      const kind = document.createElement('select')
      kind.setAttribute('aria-label', `${label}: тип`)
      const needsTypeChoice = cur.type === 'macro' || cur.type === 'unknown' ||
        (cur.type === 'forbidden' && cur.rawQuad !== undefined)
      if (needsTypeChoice) {
        const placeholder = document.createElement('option')
        placeholder.value = ''
        placeholder.textContent = 'Выберите тип'
        kind.append(placeholder)
      }
      for (const [v, t] of [['consumer', 'Медиа'], ['key', 'Клавиша'], ['forbidden', 'Отключить']] as const) {
        const o = document.createElement('option')
        o.value = v; o.textContent = t
        kind.append(o)
      }
      kind.value = needsTypeChoice ? '' : cur.type === 'key' ? 'key' : cur.type === 'consumer' ? 'consumer' : 'forbidden'
      const value = document.createElement('select')
      value.setAttribute('aria-label', `${label}: значение`)
      const fillValue = () => {
        value.replaceChildren()
        value.hidden = kind.value === 'forbidden' || kind.value === ''
        if (value.hidden) {
          value.value = ''
          return
        }
        const list = kind.value === 'consumer' ? CONSUMER_KEYS.map((c) => ({ value: String(c.usage), text: c.label })) : keyOptions.map((k) => ({ value: String(k.usage), text: `${k.label} (0x${k.usage!.toString(16)})` }))
        const currentUsage = (cur.type === 'consumer' || cur.type === 'key') && kind.value === cur.type
          ? String(cur.usage)
          : null
        // An unlisted usage is still device truth. Keep it as an explicit
        // option instead of letting the browser turn the missing value into ''.
        if (currentUsage !== null && !list.some((item) => item.value === currentUsage)) {
          const current = document.createElement('option')
          current.value = currentUsage
          current.textContent = `Текущая: ${bindingLabel(cur)}`
          value.append(current)
        }
        for (const item of list) {
          const o = document.createElement('option')
          o.value = item.value; o.textContent = item.text
          value.append(o)
        }
        value.value = currentUsage ?? list[0]?.value ?? ''
      }
      const apply = document.createElement('button')
      apply.textContent = 'Записать'
      const syncWriteState = () => {
        apply.disabled = kind.value === '' ||
          ((kind.value === 'consumer' || kind.value === 'key') && value.value === '')
      }
      fillValue()
      kind.addEventListener('change', () => {
        fillValue()
        syncWriteState()
      })
      value.addEventListener('change', syncWriteState)
      apply.addEventListener('click', () => {
        if (kind.value !== 'consumer' && kind.value !== 'key' && kind.value !== 'forbidden') return
        if (kind.value !== 'forbidden' && value.value === '') return
        const usage = Number(value.value)
        if (kind.value !== 'forbidden' && (!Number.isInteger(usage) || usage < 0 || usage > 255)) return
        const b: Binding = kind.value === 'consumer' ? { type: 'consumer', usage } : kind.value === 'key' ? { type: 'key', usage } : { type: 'forbidden' }
        // The rendered control belongs to this context, not to whichever
        // selector happens to be current when a stale control is clicked.
        void doWrite(ctx, slot, bindingToQuad(b), `${label} обновлено ✓`)
      })
      syncWriteState()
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
    const ctx = currentContext()
    if (!ctx) {
      setHint(msg, 'Выберите Fn-слой и систему', 'warn')
      return
    }
    setHint(msg, `Записываю «${preset.label}»…`, 'busy')
    await writeAndReload(ctx, async () => {
      for (const [i, { slot }] of KNOB_SLOTS.entries()) {
        // Finish the captured preset even if the selector changes; only the
        // post-write cache/render path is generation-guarded below.
        await writeMatrix(ctx, slot, bindingToQuad({ type: 'consumer', usage: preset.codes[i]! }))
      }
    }, `Крутилка: ${preset.label} ✓`)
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

  const retireComparison = (ctx: MatrixContext) => {
    if (!comparisonIncludes(ctx)) return
    comparisonGeneration++
    cmpOut.replaceChildren()
    if (focusSource === 'compare') setFocus(null)
  }
  /** A write owns its context until it settles. The serial changes at both
   *  ends so a read started during a write cannot resurrect a stale cache. */
  const beginWrite = (ctx: MatrixContext): number => {
    const key = contextKey(ctx)
    const serial = (writeSerial.get(key) ?? 0) + 1
    writeSerial.set(key, serial)
    pendingWrites.add(key)
    deleteMatrix(ctx)
    retireComparison(ctx)
    return serial
  }
  const finishWrite = (ctx: MatrixContext, serial: number): boolean => {
    const key = contextKey(ctx)
    if (writeSerial.get(key) !== serial) return false
    pendingWrites.delete(key)
    writeSerial.set(key, serial + 1)
    deleteMatrix(ctx)
    return true
  }

  const writeAndReloadNow = async (
    ctx: MatrixContext,
    write: () => Promise<void>,
    ok: string,
  ): Promise<void> => {
    const ticket = beginWrite(ctx)
    let generation = contextGeneration
    if (isActiveContext(ctx, generation)) {
      contextGeneration++
      generation = contextGeneration
    }
    let failed = false
    let failure: unknown
    try {
      await write()
    } catch (e) {
      failed = true
      failure = e
    }
    if (!finishWrite(ctx, ticket)) return
    retireComparison(ctx)

    const current = currentContext()
    const sameContext = current !== null && contextKey(current) === contextKey(ctx)
    if (!sameContext) {
      // The write may have finished after a layer switch. Refresh only if the
      // written layer is still one side of the current comparison.
      if (comparisonIncludes(ctx)) render()
      return
    }

    contextGeneration++
    deleteMatrix(ctx)
    if (focusSource === 'compare') setFocus(null)
    try {
      const loaded = await load()
      if (!loaded) return
    } catch (e) {
      if (isActiveContext(ctx, contextGeneration)) {
        setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
      }
      return
    }
    if (!isActiveContext(ctx, contextGeneration)) return
    if (failed) setHint(msg, `Ошибка: ${failure instanceof Error ? failure.message : failure}`, 'err')
    else setHint(msg, ok, 'ok')
  }

  // Keep the whole write/read-back operation in one FIFO queue. Starting the
  // first operation synchronously preserves the existing click behavior, while
  // later operations cannot invalidate its ticket or overtake its reload.
  const writeQueue: Array<{
    run: () => Promise<void>
    resolve: () => void
    reject: (reason: unknown) => void
  }> = []
  let writeRunning = false
  const pumpWriteQueue = () => {
    if (writeRunning) return
    const task = writeQueue.shift()
    if (!task) return
    writeRunning = true
    void task.run().then(
      () => {
        task.resolve()
        writeRunning = false
        pumpWriteQueue()
      },
      (error: unknown) => {
        task.reject(error)
        writeRunning = false
        pumpWriteQueue()
      },
    )
  }
  const writeAndReload = (
    ctx: MatrixContext,
    write: () => Promise<void>,
    ok: string,
  ): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      writeQueue.push({ run: () => writeAndReloadNow(ctx, write, ok), resolve, reject })
      pumpWriteQueue()
    })

  /** Read a matrix without disturbing what is already on screen. The context
   *  and generation are captured before the first await. */
  const layerMatrix = async (ctx: MatrixContext): Promise<Uint8Array | null> => {
    const key = contextKey(ctx)
    const loadPending = pendingLoads.has(key)
    const writePending = pendingWrites.has(key)
    const hit = loadPending || writePending ? undefined : matrixFor(ctx)
    if (hit) return hit
    if (!h.ready()) return null
    const generation = contextGeneration
    const loadVersion = loadSerial.get(key) ?? 0
    const writeVersion = writeSerial.get(key) ?? 0
    const serial = beginRead(key)
    try {
      const matrix = await readMatrix(ctx)
      if (!isOperationCurrent(ctx, generation) || readSerial.get(key) !== serial) return null
      // An explicit load owns the cache from the moment it starts. A comparison
      // may finish its own read, but must not populate or overwrite that cache,
      // or return a matrix that could paint stale comparison output.
      if (loadPending || pendingLoads.has(key) || (loadSerial.get(key) ?? 0) !== loadVersion ||
          pendingWrites.has(key) || (writeSerial.get(key) ?? 0) !== writeVersion) return null
      putMatrix(ctx, matrix)
      return matrix
    } catch {
      return null
    }
  }

  function renderConflicts(live: Uint8Array | undefined, ctx: MatrixContext | null) {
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
      if (focusSource === 'conflict' && ctx !== null && isActiveContext(ctx, contextGeneration)) setFocus(null)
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
        if (!ctx || !isActiveContext(ctx, contextGeneration)) return
        if (focusSource === 'conflict' && focusConflictKey === key) {
          setFocus(null)
        } else {
          focusConflictKey = key
          setFocus(g.slots, 'conflict')
        }
        renderConflicts(matrixFor(ctx), ctx)
      })
      conflictsBox.append(row)
    }
    const note = document.createElement('p')
    note.className = 'hint'
    note.textContent = 'Нажми строку — клавиатура покажет эти клавиши. Крутилки не считаются, один макрос на нескольких клавишах — норма.'
    conflictsBox.append(note)
  }

  async function renderCompare(layer: number, renderVersion: number) {
    cmpOut.replaceChildren()
    if (modeSel.value !== 'normal') {
      cmpOut.textContent = FN_FACTORY_NOTE
      return
    }
    const generation = contextGeneration
    const other = Number(cmpSel.value)
    if (other < 0 || other === layer) {
      if (focusSource === 'compare') setFocus(null)
      return
    }
    const currentKey = contextKey({ mode: 'normal', layer })
    const otherKey = contextKey({ mode: 'normal', layer: other })
    const currentLoad = {
      version: loadSerial.get(currentKey) ?? 0,
      pending: pendingLoads.has(currentKey),
    }
    const otherLoad = {
      version: loadSerial.get(otherKey) ?? 0,
      pending: pendingLoads.has(otherKey),
    }
    const currentWrite = {
      version: writeSerial.get(currentKey) ?? 0,
      pending: pendingWrites.has(currentKey),
    }
    const otherWrite = {
      version: writeSerial.get(otherKey) ?? 0,
      pending: pendingWrites.has(otherKey),
    }
    const compareCurrent = () =>
      renderVersion === comparisonGeneration &&
      generation === contextGeneration &&
      modeSel.value === 'normal' &&
      Number(layerSel.value) === layer &&
      Number(cmpSel.value) === other &&
      (loadSerial.get(currentKey) ?? 0) === currentLoad.version &&
      pendingLoads.has(currentKey) === currentLoad.pending &&
      (loadSerial.get(otherKey) ?? 0) === otherLoad.version &&
      pendingLoads.has(otherKey) === otherLoad.pending &&
      (writeSerial.get(currentKey) ?? 0) === currentWrite.version &&
      pendingWrites.has(currentKey) === currentWrite.pending &&
      (writeSerial.get(otherKey) ?? 0) === otherWrite.version &&
      pendingWrites.has(otherKey) === otherWrite.pending
    const mine = await layerMatrix({ mode: 'normal', layer })
    if (!compareCurrent()) return
    const theirs = await layerMatrix({ mode: 'normal', layer: other })
    if (!compareCurrent()) return
    if (!mine || !theirs) {
      // A pending explicit load will render a fresh comparison when it finishes.
      // Do not replace that ownership with a misleading fallback message.
      if (pendingLoads.has(currentKey) || pendingLoads.has(otherKey) ||
          pendingWrites.has(currentKey) || pendingWrites.has(otherKey)) return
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
    // A background comparison may refresh its text, but an explicitly clicked
    // conflict keeps ownership of the deck highlight.
    if (focusSource !== 'conflict') setFocus(diff.map((d) => d.slot), 'compare')
  }

  const render = (withCompare = true) => {
    const renderVersion = ++comparisonGeneration
    renderContext()
    const ctx = currentContext()
    const live = ctx ? matrixFor(ctx) : undefined
    const fnMode = modeSel.value === 'fn'
    diffsBox.replaceChildren()
    if (fnMode) {
      const p = document.createElement('p')
      p.className = 'hint'
      p.textContent = FN_FACTORY_NOTE
      diffsBox.append(p)
    } else if (live) {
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
      const current = live || !fnMode ? bindingLabel(cur) : '—'
      selInfo.textContent = `Выбрано: ${key?.label ?? `слот ${selected}`} · сейчас: ${current}`
    }
    renderKnob(ctx, live)
    renderConflicts(live, ctx)
    renderProfile()
    if (fnMode) {
      cmpOut.replaceChildren()
      cmpOut.textContent = FN_FACTORY_NOTE
      if (focusSource === 'compare') setFocus(null)
    } else if (ctx?.mode === 'normal') {
      if (withCompare) void renderCompare(ctx.layer, renderVersion)
      else cmpOut.replaceChildren()
    }
  }

  const load = async (): Promise<boolean> => {
    renderContext()
    const ctx = currentContext()
    if (!ctx) {
      render()
      setHint(msg, 'Выберите Fn-слой и систему', 'warn')
      return false
    }
    if (!h.ready()) return false
    // Starting an authoritative read immediately retires every older
    // comparison, including output and highlight it may already have painted.
    comparisonGeneration++
    if (modeSel.value === 'normal') {
      cmpOut.replaceChildren()
      if (focusSource === 'compare') setFocus(null)
    }
    const generation = contextGeneration
    const key = contextKey(ctx)
    const writeVersion = writeSerial.get(key) ?? 0
    const serial = beginLoad(key)
    setHint(msg, ctx.mode === 'fn' ? 'Чтение Fn-слоя…' : 'Чтение слоя…', 'busy')
    let rendered = false
    try {
      const matrix = await readMatrix(ctx)
      finishLoad(key, serial)
      if (!isActiveContext(ctx, generation) || loadSerial.get(key) !== serial ||
          pendingWrites.has(key) || (writeSerial.get(key) ?? 0) !== writeVersion) return false
      putMatrix(ctx, matrix)
      render()
      rendered = true
      if (!isActiveContext(ctx, generation)) return false
      setHint(msg, '', 'info')
      return true
    } catch (e) {
      finishLoad(key, serial)
      if (!isActiveContext(ctx, generation) || loadSerial.get(key) !== serial ||
          pendingWrites.has(key) || (writeSerial.get(key) ?? 0) !== writeVersion) return false
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
      return false
    } finally {
      // Only a load belonging to the current comparison may revisit it. An
      // abandoned load of any other layer must not rerender the screen or take
      // the highlight from a conflict that owns it.
      const pair = comparisonLayerPair()
      if (!rendered && ctx.mode === 'normal' && pair !== null &&
          (pair[0] === ctx.layer || pair[1] === ctx.layer)) render()
    }
  }

  let pickingSource = false
  let pickContext: MatrixContext | null = null
  let pickGeneration = -1
  const pickHint = q('[data-pick-hint]')!
  const cancelSourcePick = () => {
    pickingSource = false
    pickContext = null
    pickGeneration = -1
    pickHint.textContent = 'Нажмите клавишу-источник'
  }

  /** Invalidate only the FN context that was actually displayed before a
   *  selector change. Normal layers and other FN contexts stay cached. */
  const contextChanged = () => {
    cancelSourcePick()
    const previous = lastContext
    contextGeneration++
    if (previous?.mode === 'fn') deleteMatrix(previous)
    setFocus(null)
    render(false)
    lastRepaintContext = currentContext()
    void load()
  }

  activateBtn.addEventListener('click', async () => {
    if (modeSel.value !== 'normal') return
    const index = Number(profileSel.value)
    const layer = Number(layerSel.value)
    const ctx: MatrixContext = { mode: 'normal', layer }
    contextGeneration++
    let generation = contextGeneration
    profileTouched = true
    activateBtn.disabled = true
    setHint(msg, `Включаю профиль ${index}…`, 'busy')
    try {
      await h.setActiveProfile(index)
      if (!isActiveContext(ctx, generation)) return
      contextGeneration++
      generation = contextGeneration
      renderProfile()
      deleteMatrix(ctx)
      const loaded = await load()
      if (!loaded || !isActiveContext(ctx, generation)) return
      setHint(msg, `Клавиатура отвечает профилем ${index} ✓`, 'ok')
    } catch (e) {
      if (!isActiveContext(ctx, generation)) return
      renderProfile()
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })
  profileSel.addEventListener('change', () => {
    profileTouched = true
    renderProfile()
  })
  modeSel.addEventListener('change', contextChanged)
  layerSel.addEventListener('change', contextChanged)
  fnIndexSel.addEventListener('change', () => {
    fnIndexTouched = true
    contextChanged()
  })
  fnSystemSel.addEventListener('change', () => {
    fnSystemTouched = true
    contextChanged()
  })
  cmpSel.addEventListener('change', () => {
    setFocus(null)
    render()
  })

  async function doWrite(
    ctx: MatrixContext | null,
    slot: number,
    quad: [number, number, number, number],
    ok: string,
  ) {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    if (!ctx || !isActiveContext(ctx, contextGeneration)) {
      setHint(msg, 'Контекст изменился — повторите запись', 'warn')
      return
    }
    setHint(msg, 'Запись…', 'busy')
    await writeAndReload(ctx, () => writeMatrix(ctx, slot, quad), ok)
  }
  const writeSelected = (b: Binding) => {
    if (selected === null) {
      setHint(msg, 'Сначала выберите клавишу', 'warn')
      return
    }
    void doWrite(currentContext(), selected, bindingToQuad(b), 'Назначение записано ✓')
  }
  // Capture mode: source key is picked by clicking it on the keyboard,
  // no 80-item dropdown. Target = previously selected slot.
  q('[data-pick-key]')!.addEventListener('click', () => {
    if (selected === null) {
      setHint(msg, 'Сначала выберите целевую клавишу', 'warn')
      return
    }
    pickContext = currentContext()
    pickGeneration = contextGeneration
    pickingSource = true
    pickHint.textContent = 'Теперь нажмите клавишу-источник на клавиатуре'
  })
  const sourcePicked = (key: KeyDef) => {
    const ctx = pickContext
    const generation = pickGeneration
    cancelSourcePick()
    if (selected === null || key.usage === null || ctx === null || !isActiveContext(ctx, generation)) return
    void doWrite(ctx, selected, bindingToQuad({ type: 'key', usage: key.usage }), `${KEYMAP.find((k) => k.slot === selected)?.label} → ${key.label} ✓`)
  }
  q('[data-write-media]')!.addEventListener('click', () => writeSelected({ type: 'consumer', usage: Number(mediaSel.value) }))
  q('[data-write-macro]')!.addEventListener('click', () => writeSelected({ type: 'macro', macroType: mtypeSel.value as 'repeat_times' | 'on_off' | 'touch_repeat', macroIndex: Number(macroSel.value) }))
  q('[data-write-disable]')!.addEventListener('click', () => writeSelected({ type: 'forbidden' }))
  restoreBtn.addEventListener('click', () => {
    if (modeSel.value === 'fn') {
      setHint(msg, FN_FACTORY_NOTE, 'warn')
      return
    }
    if (selected === null) {
      setHint(msg, 'Сначала выберите клавишу', 'warn')
      return
    }
    void doWrite(currentContext(), selected, [...FACTORY_MATRIX.subarray(selected * 4, selected * 4 + 4)] as [number, number, number, number], 'Заводское назначение восстановлено ✓')
  })

  renderPresets()
  render()
  return {
    load,
    /** the board's active layer or KBOPTION context changed elsewhere */
    repaintProfile() {
      const previous = lastRepaintContext
      renderContext()
      const next = currentContext()
      lastRepaintContext = next
      if (modeSel.value === 'fn') {
        const previousKey = previous?.mode === 'fn' ? contextKey(previous) : null
        const nextKey = next?.mode === 'fn' ? contextKey(next) : null
        if (previousKey !== nextKey) {
          // Snapshot/system repaints can change the physical values without a
          // selector event. Do not leave the old FN matrix cached or displayed.
          if (previous?.mode === 'fn') deleteMatrix(previous)
          contextGeneration++
          cancelSourcePick()
          setFocus(null)
          render(false)
          // A null next context is intentional for unknown/unsupported values:
          // load() only asks for a warning and never calls the hardware.
          void load()
          return
        }
      }
      render()
    },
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
