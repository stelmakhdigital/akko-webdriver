import { MagnetParam } from '../protocol/client'
import { KEYMAP, DEFAULT_RAW, RT_MAX_MM, RT_MIN_MM, TRAVEL_MAX_MM, TRAVEL_MIN_MM, type KeyDef } from './model'

const ALL_DRAWN_SLOTS = KEYMAP.filter((k) => k.x !== null).map((k) => k.slot)

export interface EditorHooks {
  /** Device connected; when present, commits are refused while disconnected. */
  ready?: () => boolean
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
    <h2>Ход клавиш</h2>
    <div class="ed-grid">
      <div class="switch-card" aria-hidden="true">
        <svg viewBox="0 0 190 270" class="switch-svg">
          <defs>
            <linearGradient id="stemGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#454c56"/><stop offset="45%" stop-color="#9aa3ae"/><stop offset="100%" stop-color="#454c56"/></linearGradient>
            <linearGradient id="houseGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#262b32"/><stop offset="100%" stop-color="#1a1e24"/></linearGradient>
          </defs>
          <rect x="58" y="196" width="54" height="52" rx="5" fill="url(#houseGrad)" stroke="#333a44"/>
          <path d="M70 196 v-14 a12 12 0 0 1 24 0 v14" fill="none" stroke="#6b7480" stroke-width="3"/>
          <path d="M64 236 q8 -8 16 0 q8 8 16 0 q8 -8 16 0" fill="none" stroke="#6b7480" stroke-width="3"/>
          <rect x="76" y="30" width="18" height="150" rx="4" fill="url(#stemGrad)" stroke="#2c3138"/>
          <rect x="66" y="20" width="38" height="16" rx="3" fill="#3a414b" stroke="#2c3138"/>
          <rect class="rt-band" x="58" y="40" width="54" height="10" fill="rgba(245,193,92,.18)"/>
          <line class="thr thr-act" x1="44" y1="40" x2="126" y2="40"/>
          <line class="thr thr-rel" x1="44" y1="40" x2="126" y2="40"/>
          <line class="thr thr-rt" x1="58" y1="40" x2="112" y2="40"/>
          <line class="thr thr-rt" x1="58" y1="40" x2="112" y2="40"/>
          <text class="switch-scale" x="14" y="44">0.10</text>
          <text class="switch-scale" x="14" y="224">3.40</text>
          <text class="thr-label lab-act" x="124" y="44">Press</text>
          <text class="thr-label lab-rel" x="124" y="44">Up</text>
          <text class="thr-label lab-rt" x="124" y="44">RT</text>
        </svg>
        <div class="switch-legend"><span><i class="sw-act"></i>Press</span><span><i class="sw-rel"></i>Up</span><span><i class="sw-rt"></i>RT</span></div>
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
        <div class="hint" data-msg aria-live="polite"></div>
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

  /** Switch diagram: mm -> stem y (0.10 at top, 3.40 at bottom). */
  function updateDiagram() {
    const y = (mm: number) => 40 + ((mm - TRAVEL_MIN_MM) / (TRAVEL_MAX_MM - TRAVEL_MIN_MM)) * 180
    const line = (sel: string, mm: number) => {
      const el = host.querySelector<SVGLineElement>(sel)
      if (el) {
        el.setAttribute('y1', String(y(mm)))
        el.setAttribute('y2', String(y(mm)))
      }
    }
    const lab = (sel: string, mm: number, text: string) => {
      const el = host.querySelector<SVGTextElement>(sel)
      if (el) {
        el.setAttribute('y', String(y(mm) + 4))
        el.textContent = text
      }
    }
    const act = Number(sliders[0]!.input.value)
    const rel = Number(sliders[1]!.input.value)
    const rtu = Number(sliders[2]!.input.value)
    const rtd = Number(sliders[3]!.input.value)
    line('.thr-act', act)
    line('.thr-rel', rel)
    const rtLines = host.querySelectorAll<SVGLineElement>('.thr-rt')
    rtLines[0]?.setAttribute('y1', String(y(rtu)))
    rtLines[0]?.setAttribute('y2', String(y(rtu)))
    rtLines[1]?.setAttribute('y1', String(y(rtd)))
    rtLines[1]?.setAttribute('y2', String(y(rtd)))
    const band = host.querySelector<SVGRectElement>('.rt-band')
    if (band) {
      band.setAttribute('y', String(Math.min(y(rtu), y(rtd))))
      band.setAttribute('height', String(Math.max(4, Math.abs(y(rtu) - y(rtd)))))
    }
    lab('.lab-act', act, `${act.toFixed(2)}`)
    // when Press == Up the lines coincide: show one label
    const relEl = host.querySelector<SVGTextElement>('.lab-rel')
    if (relEl) relEl.style.display = Math.abs(act - rel) < 0.001 ? 'none' : ''
    lab('.lab-rel', rel, `${rel.toFixed(2)}`)
    // RT label sits below its line when it would collide with the Press line
    const rtEl = host.querySelector<SVGTextElement>('.lab-rt')
    if (rtEl) {
      rtEl.setAttribute('y', String(y(rtu) + (Math.abs(y(rtu) - y(act)) < 14 ? 16 : 4)))
      rtEl.textContent = `RT ${rtu.toFixed(2)}`
    }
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
    if (h.ready && !h.ready()) {
      msg.textContent = 'Подключите клавиатуру'
      return
    }
    const changes: Array<{ slot: number; param: MagnetParam; raw: number }> = []
    const slots = all ? ALL_DRAWN_SLOTS : [current.slot]
    for (const slot of slots)
      for (const s of sliders) {
        // RT sliders are hidden when unsupported — never write them.
        if (!h.rtSupported() && (s.param === MagnetParam.RtTrigger || s.param === MagnetParam.RtRelease)) continue
        changes.push({
          slot,
          param: s.param,
          raw: Math.round(Number(s.input.value) * stepMult),
        })
      }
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
    if (h.ready && !h.ready()) {
      msg.textContent = 'Подключите клавиатуру'
      return
    }
    for (const s of typed) {
      const mm = (s.kind === 'travel' ? DEFAULT_RAW.travel : DEFAULT_RAW.rt) / stepMult
      s.input.value = String(mm)
      s.input.style.setProperty('--fill', `${((mm - s.minMm) / (s.maxMm - s.minMm)) * 100}%`)
      s.out.textContent = `${mm.toFixed(2)} мм · raw ${s.kind === 'travel' ? DEFAULT_RAW.travel : DEFAULT_RAW.rt}`
    }
    updateDiagram()
    msg.textContent = 'Сброс…'
    await commit(false)
  }

  q('[data-apply]').addEventListener('click', () => void commit(false))
  q('[data-reset]').addEventListener('click', () => void resetKey())
  q('[data-all]').addEventListener('click', () => void commit(true))

  picApply.addEventListener('click', async () => {
    if (!current || !h.applyPicColor) return
    if (h.ready && !h.ready()) {
      msg.textContent = 'Подключите клавиатуру'
      return
    }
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
