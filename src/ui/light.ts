import {
  LIGHT_DEFAULTS,
  LIGHT_LAYOUT,
  type LightEffect,
  type LightMeta,
  type LightSetting,
} from '../protocol/light'
import { KEYMAP, setHint, type KeyDef } from './model'

/** The wire effect that means "no light at all". The official model list does
 *  not show it as an effect, so it is a switch here, not a select entry. */
const OFF: LightEffect = 'LightOff'

/** Keys that can carry a colour: drawn on the deck and addressable by HID. */
const PAINTABLE = KEYMAP.filter((k) => k.x !== null && k.usage !== null)

const HEXES = ['#00ff00', '#ff0000', '#0000ff', '#ffb000', '#ff00ff', '#00d4ff', '#ffffff', '#ff5500']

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
}

const metaOf = (type: string): LightMeta =>
  LIGHT_LAYOUT.find((m) => m.type === type) ?? LIGHT_LAYOUT[0]!

/** RGB lighting panel driven by the model lightLayout (effect options,
 *  per-effect speed limit, brightness, colour, dazzle). */
export function createLightPanel(host: HTMLElement, h: LightHooks) {
  host.innerHTML = `
    <h2>Подсветка</h2>
    <label class="chk master"><input type="checkbox" data-off><span>Подсветка выключена</span></label>
    <div class="cols">
      <div class="col">
        <label class="fld"><span>Эффект</span><select data-type></select></label>
        <label class="fld" data-optrow><span>Вариант</span><select data-option></select></label>
        <div class="colorline">
          <label class="fld" data-rgbrow><span>Цвет</span><input type="color" data-rgb value="#00ff00"></label>
          <div class="swatches" data-swatches aria-label="Готовые цвета"></div>
          <label class="chk" data-dazzlerow><input type="checkbox" data-dazzle><span>Радужный</span></label>
        </div>
        <div class="preview" data-preview aria-hidden="true"></div>
      </div>
      <div class="col">
        <div class="slider"><span>Скорость</span><output data-out-speed></output>
          <input type="range" min="0" max="4" step="1" data-speed aria-label="Скорость эффекта"></div>
        <div class="slider"><span>Яркость</span><output data-out-bright></output>
          <input type="range" min="0" max="4" step="1" data-bright aria-label="Яркость эффекта"></div>
        <div class="btns"><button class="primary" data-apply>Применить</button></div>
      </div>
    </div>
    <div class="hint" data-msg></div>
    <div class="picfill">
      <h3>Цвета клавиш</h3>
      <p class="note">Клавиши хранят собственный цвет (режим «Своя картинка»). Заливка меняет его только у тех, что под счётчиком.</p>
      <div class="colorline">
        <label class="fld"><span>Цвет</span><input type="color" data-pic value="#00ff00"></label>
        <div class="swatches" data-picswatch></div>
      </div>
      <div class="seg" role="group" aria-label="Что залить">
        <button data-scope="key" aria-pressed="true">Клавиша</button>
        <button data-scope="row" aria-pressed="false">Ряд</button>
        <button data-scope="all" aria-pressed="false">Все</button>
      </div>
      <p class="affect">Затронет: <b data-piccount>0</b> клавиш</p>
      <div class="btns"><button data-picfill>Залить</button></div>
      <div class="hint" data-picmsg></div>
    </div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const typeSel = q<HTMLSelectElement>('[data-type]')!
  const optSel = q<HTMLSelectElement>('[data-option]')!
  const optRow = q('[data-optrow]')!
  const speed = q<HTMLInputElement>('[data-speed]')!
  const bright = q<HTMLInputElement>('[data-bright]')!
  const rgb = q<HTMLInputElement>('[data-rgb]')!
  const rgbRow = q('[data-rgbrow]')!
  const dazzle = q<HTMLInputElement>('[data-dazzle]')!
  const dazzleRow = q('[data-dazzlerow]')!
  const outSpeed = q('[data-out-speed]')!
  const outBright = q('[data-out-bright]')!
  const msg = q('[data-msg]')!
  const preview = q('[data-preview]')!
  const swatchBox = q('[data-swatches]')!
  const applyBtn = q<HTMLButtonElement>('[data-apply]')!
  const offSwitch = q<HTMLInputElement>('[data-off]')!
  const picIn = q<HTMLInputElement>('[data-pic]')!
  const picSwatchBox = q('[data-picswatch]')!
  const picCount = q('[data-piccount]')!
  const picFillBtn = q<HTMLButtonElement>('[data-picfill]')!
  const picMsg = q('[data-picmsg]')!
  const scopeBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-scope]'))
  /** everything the effect switch owns: dark while the board is told to sit dark */
  const effectCtl: Array<HTMLButtonElement | HTMLInputElement | HTMLSelectElement> = [
    typeSel, optSel, speed, bright, rgb, dazzle, applyBtn,
  ]
  const markSwatches = (box: HTMLElement, value: string) =>
    box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.hex === value)))

  /** swatch row for a <input type=color>: picking one writes the field + syncs */
  const buildSwatches = (box: HTMLElement, target: HTMLInputElement, sync: () => void, extra: string[] = []) => {
    for (const hex of [...HEXES, ...extra]) {
      const b = document.createElement('button')
      b.style.background = hex
      b.dataset.hex = hex
      b.setAttribute('aria-label', `Цвет ${hex}`)
      b.addEventListener('click', () => { target.value = hex; sync() })
      box.append(b)
    }
  }

  const syncPreview = () => {
    preview.style.background = dazzle.checked ? 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' : rgb.value
    markSwatches(swatchBox, rgb.value)
  }
  buildSwatches(swatchBox, rgb, syncPreview)
  rgb.addEventListener('input', syncPreview)
  dazzle.addEventListener('change', syncPreview)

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

  const applyMeta = (meta: LightMeta) => {
    optRow.hidden = !meta.options
    speed.max = String(Math.max(1, meta.maxSpeed))
    speed.parentElement!.hidden = meta.maxSpeed <= 0
    rgbRow.hidden = !meta.rgb
    dazzleRow.hidden = !meta.dazzle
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
    swatchBox.hidden = !meta.rgb
    preview.hidden = !meta.rgb
    syncPreview()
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
    picFillBtn.disabled = slots.length === 0
    for (const b of scopeBtns) b.setAttribute('aria-pressed', String(b.dataset.scope === scope))
    h.groupTarget(slots)
  }

  /** Off is a switch, not a value in the select: it owns the whole effect row. */
  function setOff(off: boolean) {
    offSwitch.checked = off
    for (const el of effectCtl) el.disabled = off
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

  typeSel.addEventListener('change', () => {
    applyMeta(metaOf(typeSel.value))
    fillOptions(metaOf(typeSel.value), 0)
  })
  speed.addEventListener('input', () => { outSpeed.textContent = speed.value; speed.style.setProperty('--fill', `${(Number(speed.value) / 4) * 100}%`) })
  bright.addEventListener('input', () => { outBright.textContent = bright.value; bright.style.setProperty('--fill', `${(Number(bright.value) / 4) * 100}%`) })
  const syncPic = () => markSwatches(picSwatchBox, picIn.value)
  // black is a colour here: it is how a key gets turned off one by one
  buildSwatches(picSwatchBox, picIn, syncPic, ['#000000'])
  picIn.addEventListener('input', syncPic)

  for (const b of scopeBtns)
    b.addEventListener('click', () => {
      scope = b.dataset.scope as PicScope
      paintGroup()
    })

  offSwitch.addEventListener('change', async () => {
    if (!h.ready()) {
      offSwitch.checked = !offSwitch.checked
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    const want: LightSetting = { ...(h.current() ?? read()), type: offSwitch.checked ? OFF : lastType }
    setHint(msg, offSwitch.checked ? 'Выключаю…' : 'Включаю…', 'busy')
    try {
      await h.apply(want)
      // reflect the switch the user just moved at once; the read-back that
      // arrives through show() still has the last word if the board refused
      setOff(offSwitch.checked)
      if (!offSwitch.checked) lastType = want.type
      setHint(
        msg,
        offSwitch.checked ? 'Подсветка выключена ✓' : `Включено: ${metaOf(lastType).label} ✓`,
        'ok',
      )
    } catch (e) {
      offSwitch.checked = !offSwitch.checked
      setHint(msg, `Не переключилось: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })

  picFillBtn.addEventListener('click', async () => {
    const slots = groupSlots()
    if (!slots.length) return
    if (!h.ready()) {
      setHint(picMsg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(picMsg, `Заливаю ${slots.length}…`, 'busy')
    try {
      await h.applyPicGroup(slots, parseInt(picIn.value.slice(1), 16))
      setHint(picMsg, `Залито ✓ ${slots.length} клавиш`, 'ok')
    } catch (e) {
      setHint(picMsg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })

  applyBtn.addEventListener('click', async () => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(msg, 'Запись…', 'busy')
    try {
      await h.apply(read())
      setHint(msg, 'Применено ✓', 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })

  show(h.current() ?? LIGHT_DEFAULTS)
  syncPic()
  paintGroup()
  return { show, paintGroup }
}
