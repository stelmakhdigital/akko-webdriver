import {
  LIGHT_DEFAULTS,
  LIGHT_LAYOUT,
  type LightEffect,
  type LightMeta,
  type LightSetting,
} from '../protocol/light'
import { LightPicMismatch } from '../protocol/client'
import { KEYMAP, keyLabel, setHint, type KeyDef } from './model'

/** The wire effect that means "no light at all". The official model list does
 *  not show it as an effect, so it is a switch here, not a select entry. */
const OFF: LightEffect = 'LightOff'
/** The only effect that actually shows the per-key colour store. */
const PICTURE: LightEffect = 'LightUserPicture'

/** Keys that can carry a colour: drawn on the deck and addressable by HID. */
const PAINTABLE = KEYMAP.filter((k) => k.x !== null && k.usage !== null)

const HEXES = ['#00ff00', '#ff0000', '#0000ff', '#ffb000', '#ff00ff', '#00d4ff', '#ffffff', '#ff5500']
/** Black is a colour here, and it means one specific thing: this key sits dark. */
const BLACK = '#000000'

export type PicScope = 'key' | 'row' | 'all'

export interface LightHooks {
  ready: () => boolean
  current: () => LightSetting | undefined
  apply: (s: LightSetting) => Promise<void>
  /** the key the deck points at: it decides the "key" and "row" fills */
  selection: () => KeyDef | null
  /** which keys a fill would touch, so the deck can point at them too */
  groupTarget: (slots: number[]) => void
  /** paint the stored colour of a whole group */
  applyPicGroup: (slots: number[], rgb: number) => Promise<void>
  /** ask the page for the deck view that shows stored colours (the picture view) */
  showPicture?: () => void
}

const metaOf = (type: string): LightMeta =>
  LIGHT_LAYOUT.find((m) => m.type === type) ?? LIGHT_LAYOUT[0]!

const same = (a: LightSetting, b: LightSetting) =>
  a.type === b.type &&
  a.speed === b.speed &&
  a.bright === b.bright &&
  a.option === b.option &&
  a.rgb === b.rgb &&
  a.dazzle === b.dazzle

/** The word after the counter, so "1" and "14" both read like Russian. */
const scopeWord = (scope: PicScope, count: number) =>
  count === 0 || scope === 'all'
    ? 'клавиш'
    : scope === 'row'
      ? 'клавиш в ряду'
      : 'клавишу'

/** The lighting panel. It owns two writes with different consequences, and the
 *  layout keeps them apart: the board's shared mode (0x07) and the colour each
 *  key stores for itself (0x0c). One colour picker feeds both. */
export function createLightPanel(host: HTMLElement, h: LightHooks) {
  host.innerHTML = `
    <h2>Подсветка</h2>
    <p class="lede">Борт хранит две разные вещи: общий режим (эффект, скорость, яркость) и цвет каждой клавиши
    по отдельности. Они записываются раздельно, поэтому и кнопки у них свои.</p>
    <label class="chk master"><input type="checkbox" data-off><span>Подсветка выключена</span></label>

    <div class="palette">
      <div class="pal-text">
        <span class="pal-title">Цвет</span>
        <p class="note">Один цвет на два действия: он уйдёт и в эффект, и в заливку клавиш.
        Чёрный выключает отдельную клавишу.</p>
      </div>
      <div class="colorline">
        <input type="color" data-rgb value="#00ff00" aria-label="Цвет">
        <div class="swatches" data-swatches aria-label="Готовые цвета"></div>
      </div>
    </div>

    <div class="light-grid">
      <section class="lcard" data-card="effect">
        <h3>Эффект на всём борту</h3>
        <p class="note">Пока вы двигаете слайдеры, на клавиатуре ничего не меняется: режим, скорость
        и яркость уходят на борт по кнопке внизу.</p>
        <label class="fld"><span>Эффект</span><select data-type></select></label>
        <label class="fld" data-optrow><span>Вариант</span><select data-option></select></label>
        <div class="slider"><span>Скорость</span><output data-out-speed></output>
          <input type="range" min="0" max="4" step="1" data-speed aria-label="Скорость эффекта"></div>
        <div class="slider"><span>Яркость</span><output data-out-bright></output>
          <input type="range" min="0" max="4" step="1" data-bright aria-label="Яркость эффекта"></div>
        <label class="chk" data-dazzlerow><input type="checkbox" data-dazzle><span>Радужный по кругу</span></label>
        <div class="preview" data-preview aria-hidden="true"></div>
        <p class="note" data-nocolor hidden>Этот эффект цвет не использует: он задан самим режимом.</p>
        <div class="btns">
          <button class="primary" data-apply><i class="cdot" data-dot-effect aria-hidden="true"></i><span>Записать эффект</span></button>
          <span class="dirty" data-dirty hidden>Есть незаписанные изменения</span>
        </div>
      </section>

      <section class="lcard" data-card="keys">
        <h3>Цвет отдельных клавиш</h3>
        <p class="note">Каждая клавиша хранит свой цвет. Заливка меняет его только у тех, что под счётчиком,
        и показывает их на схеме сверху.</p>
        <div class="seg" role="group" aria-label="Что залить">
          <button data-scope="key" aria-pressed="true">Клавиша</button>
          <button data-scope="row" aria-pressed="false">Ряд</button>
          <button data-scope="all" aria-pressed="false">Все</button>
        </div>
        <p class="affect">Затронет: <b data-piccount>0</b> <span data-picword>клавиш</span></p>
        <div class="btns"><button data-picfill><i class="cdot" data-dot-fill aria-hidden="true"></i><span>Залить</span></button></div>
        <div class="modebox" data-needpic hidden>
          <p class="note">Эти цвета видно только в режиме «Своя картинка» — сейчас стоит другой эффект.</p>
          <button class="btn" data-showpic>Включить «Своя картинка»</button>
        </div>
      </section>
    </div>

    <div class="hint" data-msg aria-live="polite"></div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const typeSel = q<HTMLSelectElement>('[data-type]')!
  const optSel = q<HTMLSelectElement>('[data-option]')!
  const optRow = q('[data-optrow]')!
  const speed = q<HTMLInputElement>('[data-speed]')!
  const bright = q<HTMLInputElement>('[data-bright]')!
  const rgb = q<HTMLInputElement>('[data-rgb]')!
  const dazzle = q<HTMLInputElement>('[data-dazzle]')!
  const dazzleRow = q('[data-dazzlerow]')!
  const outSpeed = q('[data-out-speed]')!
  const outBright = q('[data-out-bright]')!
  const msg = q('[data-msg]')!
  const preview = q('[data-preview]')!
  const swatchBox = q('[data-swatches]')!
  const applyBtn = q<HTMLButtonElement>('[data-apply]')!
  const offSwitch = q<HTMLInputElement>('[data-off]')!
  const noColor = q('[data-nocolor]')!
  const dirty = q('[data-dirty]')!
  const dotEffect = q('[data-dot-effect]')!
  const dotFill = q('[data-dot-fill]')!
  const picCount = q('[data-piccount]')!
  const picWord = q('[data-picword]')!
  const picFillBtn = q<HTMLButtonElement>('[data-picfill]')!
  const needPic = q('[data-needpic]')!
  const showPicBtn = q<HTMLButtonElement>('[data-showpic]')!
  const scopeBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-scope]'))
  /** everything the effect switch owns: dark while the board is told to sit dark.
   *  The shared colour is deliberately not here — a fill still makes sense when
   *  the board is off, because it only writes to storage. */
  const effectCtl: Array<HTMLButtonElement | HTMLInputElement | HTMLSelectElement> = [
    typeSel, optSel, speed, bright, dazzle, applyBtn,
  ]
  const markSwatches = (value: string) =>
    swatchBox.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.hex === value)))

  /** the swatch row of the one shared colour; picking one writes the field + syncs */
  for (const hex of [...HEXES, BLACK]) {
    const b = document.createElement('button')
    b.style.background = hex
    b.dataset.hex = hex
    b.setAttribute('aria-label', hex === BLACK ? 'Чёрный — выключить клавишу' : `Цвет ${hex}`)
    b.title = hex === BLACK ? 'Выключить клавишу' : hex
    b.addEventListener('click', () => {
      rgb.value = hex
      syncColor()
    })
    swatchBox.append(b)
  }

  /** paint the shared colour everywhere it is echoed: preview and both buttons */
  function syncColor() {
    preview.style.background = dazzle.checked
      ? 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)'
      : rgb.value
    const color = rgb.value
    dotEffect.style.background = color
    dotFill.style.background = color
    markSwatches(color)
    markDirty()
  }
  rgb.addEventListener('input', syncColor)
  dazzle.addEventListener('change', syncColor)

  for (const m of LIGHT_LAYOUT) {
    const o = document.createElement('option')
    o.value = m.type
    o.textContent = m.label
    typeSel.append(o)
  }

  /** fill the option <select> for the current effect; keep wanted index if valid */
  const fillOptions = (meta: LightMeta, want: number) => {
    optSel.replaceChildren()
    if (!meta.options) return
    meta.options.forEach((label, idx) => {
      const o = document.createElement('option')
      o.value = String(idx)
      o.textContent = label ?? `— ${idx} —`
      o.disabled = label === null || label === undefined
      optSel.append(o)
    })
    const first = meta.options.findIndex((x) => x !== null && x !== undefined)
    const ok = meta.options[want] != null ? want : first >= 0 ? first : 0
    optSel.value = String(ok)
  }

  /** the effect the board comes back to when the switch is flipped on */
  let lastType: LightEffect = LIGHT_DEFAULTS.type
  let scope: PicScope = 'key'
  /** what the board has right now, as the panel rendered it: dirty compares to this */
  let pristine: LightSetting = LIGHT_DEFAULTS

  const applyMeta = (meta: LightMeta) => {
    optRow.hidden = !meta.options
    speed.max = String(Math.max(1, meta.maxSpeed))
    speed.parentElement!.hidden = meta.maxSpeed <= 0
    dazzleRow.hidden = !meta.dazzle
    noColor.hidden = meta.rgb
    // the colour strip only means something when the effect can be coloured
    preview.hidden = !meta.rgb
  }

  const show = (s: LightSetting) => {
    const off = s.type === OFF
    if (!off) lastType = s.type
    // the panel keeps showing the effect it would come back to, not "off"
    typeSel.value = lastType
    const meta = metaOf(lastType)
    applyMeta(meta)
    setOff(off)
    fillOptions(meta, s.option)
    const sp = Math.min(meta.maxSpeed, Math.max(0, s.speed))
    speed.value = String(sp)
    bright.value = String(Math.min(meta.maxValue, Math.max(0, s.bright)))
    rgb.value = '#' + s.rgb.toString(16).padStart(6, '0')
    dazzle.checked = s.dazzle
    outSpeed.textContent = String(sp)
    outBright.textContent = bright.value
    speed.style.setProperty('--fill', `${(sp / 4) * 100}%`)
    bright.style.setProperty('--fill', `${(Number(bright.value) / 4) * 100}%`)
    syncColor()
    pristine = read()
    markDirty()
    markPictureMode(s.type)
  }

  /** Group a fill would paint, for the current scope and deck selection. */
  function groupSlots(): number[] {
    if (scope === 'all') return PAINTABLE.map((k) => k.slot)
    const sel = h.selection()
    if (!sel) return []
    if (scope === 'row') {
      const row = PAINTABLE.find((k) => k.slot === sel.slot)
      if (row) return PAINTABLE.filter((k) => k.y === row.y).map((k) => k.slot)
    }
    return [sel.slot]
  }

  /** Repaint the counter, the scope buttons and the deck's point-at set. */
  function paintGroup() {
    const slots = groupSlots()
    picCount.textContent = String(slots.length)
    picWord.textContent = scopeWord(scope, slots.length)
    picFillBtn.disabled = slots.length === 0
    for (const b of scopeBtns) b.setAttribute('aria-pressed', String(b.dataset.scope === scope))
    h.groupTarget(slots)
  }

  /** Off is a switch, not a value in the select: it owns the effect card. */
  function setOff(off: boolean) {
    offSwitch.checked = off
    for (const el of effectCtl) el.disabled = off
    showPicBtn.disabled = off
  }

  /** "Своя картинка" is the only mode that shows the store a fill writes. */
  function markPictureMode(type: LightEffect) {
    needPic.hidden = type === PICTURE || type === OFF
  }

  const read = (): LightSetting => {
    const meta = metaOf(typeSel.value)
    return {
      type: meta.type,
      speed: Number(speed.value),
      bright: Number(bright.value),
      option: meta.options ? Number(optSel.value) : 0,
      rgb: parseInt(rgb.value.slice(1), 16),
      dazzle: dazzle.checked,
    }
  }

  /** Tell the user the effect card is holding something the board has not heard. */
  function markDirty() {
    const pending = !offSwitch.checked && !same(read(), pristine)
    dirty.hidden = !pending
    applyBtn.classList.toggle('pending', pending)
  }

  typeSel.addEventListener('change', () => {
    applyMeta(metaOf(typeSel.value))
    fillOptions(metaOf(typeSel.value), 0)
    markDirty()
  })
  optSel.addEventListener('change', markDirty)
  speed.addEventListener('input', () => {
    outSpeed.textContent = speed.value
    speed.style.setProperty('--fill', `${(Number(speed.value) / 4) * 100}%`)
    markDirty()
  })
  bright.addEventListener('input', () => {
    outBright.textContent = bright.value
    bright.style.setProperty('--fill', `${(Number(bright.value) / 4) * 100}%`)
    markDirty()
  })

  for (const b of scopeBtns)
    b.addEventListener('click', () => {
      scope = b.dataset.scope as PicScope
      paintGroup()
    })

  /** One write path for the two effect buttons, so both speak the same language. */
  async function writeEffect(want: LightSetting, busyText: string, okText: string) {
    setHint(msg, busyText, 'busy')
    try {
      await h.apply(want)
      if (want.type === PICTURE) h.showPicture?.()
      // the panel's own show() has already lined the controls up with what the
      // board answered (it normalises colour and mode); remember that, not what
      // we asked for, or the card would stay "dirty" forever on a clean write
      pristine = read()
      markPictureMode(want.type)
      setHint(msg, okText, 'ok')
    } catch (e) {
      setHint(msg, `Не записалось: ${describePicError(e)}`, 'err')
      throw e
    }
  }

  offSwitch.addEventListener('change', async () => {
    if (!h.ready()) {
      offSwitch.checked = !offSwitch.checked
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const want: LightSetting = { ...(h.current() ?? read()), type: offSwitch.checked ? OFF : lastType }
    // reflect the switch the user just moved at once; the read-back that
    // arrives through show() still has the last word if the board refused
    setOff(offSwitch.checked)
    if (!offSwitch.checked) lastType = want.type
    try {
      await writeEffect(
        want,
        offSwitch.checked ? 'Выключаю…' : 'Включаю…',
        offSwitch.checked ? 'Подсветка выключена ✓' : `Включено: ${metaOf(lastType).label} ✓`,
      )
    } catch {
      offSwitch.checked = !offSwitch.checked
      setOff(false)
    }
    markDirty()
  })

  showPicBtn.addEventListener('click', async () => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    try {
      await writeEffect(
        { ...(h.current() ?? read()), type: PICTURE },
        'Включаю «Своя картинка»…',
        'Своя картинка ✓ теперь видно цвета клавиш',
      )
    } catch {
      /* the message already says what failed */
    }
    markDirty()
  })

  picFillBtn.addEventListener('click', async () => {
    const slots = groupSlots()
    if (!slots.length) return
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const color = rgb.value
    setHint(msg, `Заливаю ${slots.length}…`, 'busy')
    try {
      await h.applyPicGroup(slots, parseInt(color.slice(1), 16))
      // the deck has two paint modes, and travel is the one showing by default:
      // without this the user paints colours they cannot see
      h.showPicture?.()
      const mode = h.current()?.type
      const tail =
        mode === OFF
          ? ': борт погашен, цвета вспыхнут, когда включите подсветку'
          : mode === PICTURE || mode === undefined
            ? ` · ${color}`
            : ': на клавиатуре включите «Своя картинка»'
      setHint(msg, `Залито ✓ ${slots.length} ${scopeWord(scope, slots.length)}${tail}`, 'ok')
    } catch (e) {
      setHint(msg, `Не залилось: ${describePicError(e)}`, 'err')
    }
  })

  applyBtn.addEventListener('click', async () => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const want = read()
    try {
      await writeEffect(want, 'Записываю эффект…', `Записано: ${metaOf(want.type).label} ✓`)
    } catch {
      /* the message already says what failed */
    }
    markDirty()
  })

  show(h.current() ?? LIGHT_DEFAULTS)
  syncColor()
  paintGroup()
  return { show, paintGroup }
}

/** A failed write talks about bytes and slots; the user knows keys. */
function describePicError(e: unknown): string {
  if (e instanceof LightPicMismatch)
    return `клавиша «${keyLabel(e.slot)}»: борт вернул ${e.got}, ждали ${e.want}`
  return e instanceof Error ? e.message : String(e)
}
