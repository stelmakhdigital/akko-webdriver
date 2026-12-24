import {
  LIGHT_DEFAULTS,
  LIGHT_LAYOUT,
  type LightMeta,
  type LightSetting,
} from '../protocol/light'
import { setHint } from './model'

export interface LightHooks {
  ready: () => boolean
  current: () => LightSetting | undefined
  apply: (s: LightSetting) => Promise<void>
}

const metaOf = (type: string): LightMeta =>
  LIGHT_LAYOUT.find((m) => m.type === type) ?? LIGHT_LAYOUT[0]!

/** RGB lighting panel driven by the model lightLayout (effect options,
 *  per-effect speed limit, brightness, colour, dazzle). */
export function createLightPanel(host: HTMLElement, h: LightHooks) {
  host.innerHTML = `
    <h2>Подсветка</h2>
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
  const syncPreview = () => {
    preview.style.background = dazzle.checked ? 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' : rgb.value
    swatchBox.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.hex === rgb.value)))
  }
  for (const hex of ['#00ff00', '#ff0000', '#0000ff', '#ffb000', '#ff00ff', '#00d4ff', '#ffffff', '#ff5500']) {
    const b = document.createElement('button')
    b.style.background = hex
    b.dataset.hex = hex
    b.setAttribute('aria-label', `Цвет ${hex}`)
    b.addEventListener('click', () => { rgb.value = hex; syncPreview() })
    swatchBox.append(b)
  }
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

  const applyMeta = (meta: LightMeta) => {
    optRow.hidden = !meta.options
    speed.max = String(Math.max(1, meta.maxSpeed))
    speed.parentElement!.hidden = meta.maxSpeed <= 0
    rgbRow.hidden = !meta.rgb
    dazzleRow.hidden = !meta.dazzle
  }

  const show = (s: LightSetting) => {
    typeSel.value = s.type
    const meta = metaOf(s.type)
    applyMeta(meta)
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
  q('[data-apply]')!.addEventListener('click', async () => {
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
  return { show }
}
