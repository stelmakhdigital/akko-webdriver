import { MagnetParam } from '../protocol/client'
import { KEYMAP, DEFAULT_RAW, RT_MAX_MM, RT_MIN_MM, TRAVEL_MAX_MM, TRAVEL_MIN_MM, type KeyDef } from './model'

const ALL_DRAWN_SLOTS = KEYMAP.filter((k) => k.x !== null).map((k) => k.slot)

export interface EditorHooks {
  /** Current raw value of (slot, param) from the live device state. */
  getRaw: (slot: number, param: MagnetParam) => number
  /** Write raw values for `slot` (or every drawn slot when `all`), then refresh. */
  apply: (values: Array<{ slot: number; param: MagnetParam; raw: number }>) => Promise<void>
  rtSupported: () => boolean
  /** Per-key colour from the user picture (0 = off). */
  getPicColor?: (slot: number) => number
  /** Write the whole user picture with one slot recoloured. */
  applyPicColor?: (slot: number, rgb: number) => Promise<void>
}

interface Slider {
  input: HTMLInputElement
  out: HTMLElement
  param: MagnetParam
  minMm: number
  maxMm: number
}

/** Per-key editor panel: actuation/release sliders + rapid-trigger pair.
 *  Values are displayed in mm; raw = mm * stepMult (200 for fw >= 1280). */
export function createEditor(host: HTMLElement, h: EditorHooks) {
  host.innerHTML = `
    <div class="ed-grid">
      <div class="switch-card" aria-hidden="true">
        <svg viewBox="0 0 120 220" class="switch-svg">
          <defs><linearGradient id="stemGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#4a5058"/><stop offset="50%" stop-color="#8a929c"/><stop offset="100%" stop-color="#4a5058"/></linearGradient></defs>
          <rect x="45" y="18" width="30" height="14" rx="3" fill="#2c3138"/>
          <rect x="52" y="32" width="16" height="120" rx="3" fill="url(#stemGrad)"/>
          <rect x="30" y="152" width="60" height="10" rx="2" fill="#2c3138"/>
          <rect x="20" y="162" width="80" height="8" rx="2" fill="#23272d"/>
          <line x1="15" y1="28" x2="105" y2="28" class="switch-line"/>
          <text x="15" y="24" class="switch-scale">0.10</text>
          <text x="15" y="168" class="switch-scale">3.40</text>
          <circle class="mk mk-act" r="6"/>
          <circle class="mk mk-rel" r="6"/>
          <circle class="mk mk-rtu" r="4"/>
          <circle class="mk mk-rtd" r="4"/>
        </svg>
        <div class="switch-legend"><span><i class="sw-act"></i>Press</span><span><i class="sw-rel"></i>Up</span></div>
      </div>
      <div class="ed-controls">
        <p class="affect">Изменение затронет: <b data-affect>—</b></p>
        <div class="sliders-grid">
          <div class="slider" data-s data-which="act"><span>Актуация</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
          <div class="slider" data-s data-which="rel"><span>Отпускание</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
          <div class="rt" data-rt>
            <div class="rt-head">Rapid Trigger</div>
            <div class="slider" data-s data-which="rtu"><span>RT вниз</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
            <div class="slider" data-s data-which="rtd"><span>RT вверх</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
          </div>
        </div>
        <div class="btns">
          <button data-apply>Применить</button>
          <button data-reset>Сброс</button>
          <button data-all>На все клавиши</button>
        </div>
        <div class="colorrow" data-colorrow hidden>
          <span>Цвет подсветки</span>
          <input type="color" data-pic aria-label="Цвет подсветки клавиши">
          <button data-picapply>Записать</button>
        </div>
        <div class="hint" data-msg></div>
      </div>
    </div>
  `
  const q = (s: string) => host.querySelector<HTMLElement>(s)!
  const affect = q('[data-affect]')
  const msg = q('[data-msg]')
  const rtBox = q('[data-rt]')
  const colorRow = q('[data-colorrow]')
  const picInput = q('[data-pic]') as HTMLInputElement
  const picApply = q('[data-picapply]')

  function makeSlider(which: string, param: MagnetParam, minMm: number, maxMm: number): Slider {
    const box = q(`[data-which="${which}"]`)
    const out = box.querySelector('output')!
    const input = document.createElement('input')
    input.type = 'range'
    input.setAttribute('aria-label', box.querySelector('span')!.textContent ?? which)
    input.min = String(minMm)
    input.max = String(maxMm)
    input.step = '0.005'
    box.append(input)
    const ends = box.querySelectorAll('.range-ends span')
    ends[0]!.textContent = `${minMm.toFixed(2)} мм`
    ends[1]!.textContent = `${maxMm.toFixed(2)} мм`
    const syncFill = () => {
      const pct = ((Number(input.value) - minMm) / (maxMm - minMm)) * 100
      input.style.setProperty('--fill', `${pct}%`)
    }
    input.addEventListener('input', () => {
      syncFill()
      out.textContent = `${Number(input.value).toFixed(2)} мм · raw ${Math.round(Number(input.value) * stepMult)}`
      updateDiagram()
    })
    syncFill()
    return { input, out, param, minMm, maxMm }
  }

  const sliders: Slider[] = [
    makeSlider('act', MagnetParam.Trigger, TRAVEL_MIN_MM, TRAVEL_MAX_MM),
    makeSlider('rel', MagnetParam.Release, TRAVEL_MIN_MM, TRAVEL_MAX_MM),
    makeSlider('rtu', MagnetParam.RtTrigger, RT_MIN_MM, RT_MAX_MM),
    makeSlider('rtd', MagnetParam.RtRelease, RT_MIN_MM, RT_MAX_MM),
  ]

  let current: KeyDef | null = null
  let stepMult = 200

  /** Switch diagram markers: mm -> stem y (0.10 at top, 3.40 at bottom). */
  function updateDiagram() {
    const y = (mm: number) => 32 + ((mm - TRAVEL_MIN_MM) / (TRAVEL_MAX_MM - TRAVEL_MIN_MM)) * 120
    const set = (cls: string, mm: number) => {
      const el = host.querySelector<SVGCircleElement>(`.${cls}`)
      if (el) {
        el.setAttribute('cx', '60')
        el.setAttribute('cy', String(y(mm)))
      }
    }
    set('mk-act', Number(sliders[0]!.input.value))
    set('mk-rel', Number(sliders[1]!.input.value))
    set('mk-rtu', Number(sliders[2]!.input.value))
    set('mk-rtd', Number(sliders[3]!.input.value))
  }

  function show(key: KeyDef, stepMultiplier: number) {
    current = key
    stepMult = stepMultiplier
    affect.textContent = `${key.label} · слот ${key.slot}`
    rtBox.style.display = h.rtSupported() ? '' : 'none'
    for (const s of sliders) {
      const raw = h.getRaw(key.slot, s.param)
      const mm = raw / stepMult
      const v = Math.min(s.maxMm, Math.max(s.minMm, mm))
      s.input.value = String(v)
      s.input.style.setProperty('--fill', `${((v - s.minMm) / (s.maxMm - s.minMm)) * 100}%`)
      s.out.textContent = `${v.toFixed(2)} мм · raw ${raw}`
    }
    updateDiagram()
    msg.textContent = ''
    if (h.getPicColor && h.applyPicColor && key.usage !== null) {
      colorRow.hidden = false
      picInput.value = '#' + (h.getPicColor(key.slot) ?? 0).toString(16).padStart(6, '0')
    } else colorRow.hidden = true
  }

  async function commit(all: boolean) {
    if (!current) return
    const changes: Array<{ slot: number; param: MagnetParam; raw: number }> = []
    const slots = all ? ALL_DRAWN_SLOTS : [current.slot]
    for (const slot of slots)
      for (const s of sliders)
        changes.push({
          slot,
          param: s.param,
          raw: Math.round(Number(s.input.value) * stepMult),
        })
    msg.textContent = 'Запись…'
    try {
      await h.apply(changes)
      msg.textContent = all ? 'Записано на все клавиши ✓' : 'Записано ✓'
    } catch (e) {
      msg.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
    }
  }

  interface TravelSlider extends Slider { kind: 'travel' | 'rt' }
  const typed: TravelSlider[] = [
    { ...sliders[0]!, kind: 'travel' },
    { ...sliders[1]!, kind: 'travel' },
    { ...sliders[2]!, kind: 'rt' },
    { ...sliders[3]!, kind: 'rt' },
  ]

  /** Reset the selected key: sliders to factory defaults, then write. */
  async function resetKey() {
    if (!current) return
    for (const s of typed) {
      const mm = (s.kind === 'travel' ? DEFAULT_RAW.travel : DEFAULT_RAW.rt) / stepMult
      s.input.value = String(mm)
      s.out.textContent = `${mm.toFixed(2)} мм · raw ${s.kind === 'travel' ? DEFAULT_RAW.travel : DEFAULT_RAW.rt}`
    }
    msg.textContent = 'Сброс…'
    await commit(false)
  }

  q('[data-apply]').addEventListener('click', () => void commit(false))
  q('[data-reset]').addEventListener('click', () => void resetKey())
  q('[data-all]').addEventListener('click', () => void commit(true))

  picApply.addEventListener('click', async () => {
    if (!current || !h.applyPicColor) return
    msg.textContent = 'Запись цвета…'
    try {
      await h.applyPicColor(current.slot, parseInt(picInput.value.slice(1), 16))
      msg.textContent = 'Цвет записан ✓'
    } catch (e) {
      msg.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
    }
  })

  return { show }
}
