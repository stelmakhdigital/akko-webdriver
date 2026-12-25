import { MagnetParam } from '../protocol/client'
import { createKeyGuard, type BoardPresence } from './keyguard'
import {
  KEYMAP,
  DEFAULT_RAW,
  fmtMmLabel,
  MEASURE_MAX_MM,
  RT_MAX_MM,
  RT_MIN_MM,
  TRAVEL_MAX_MM,
  TRAVEL_MIN_MM,
  type KeyDef,
  setHint,
} from './model'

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
  /** Switch the board's live magnetism channel (analog travel reports). */
  setLiveTravel?: (on: boolean) => Promise<void>
  /** A board, a mock, or nothing: decides whether page keys may be held back. */
  boardPresence?: () => BoardPresence
  /** The device still reports `slot` as pressed. Travel frames stop while a key is
   *  held at the bottom, and without this the stem would park at rest under a
   *  finger that never left - a held key looked pressed, released, pressed. */
  deviceHeld?: (slot: number) => boolean
}

interface Slider {
  input: HTMLInputElement
  out: HTMLElement
  param: MagnetParam
  minMm: number
  /** what the slider can express right now - see widenRange() */
  maxMm: number
  /** the ceiling from the card of model 3800, never lowered */
  cardMaxMm: number
  endMax: HTMLElement
}

/* --- keycap diagram geometry (SVG user units) -------------------------
 * The 0 of the travel ruler is pinned to the keycap skirt, so the cap
 * bottom edge always sits exactly on the current position cursor. */
const PX_PER_MM = 18
const ZERO_Y = 92
const AXIS_X = 232
const LABEL_X = 252
const VIEW_W = 360
const VIEW_H = 286
const yOf = (mm: number) => ZERO_Y + mm * PX_PER_MM
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Compression spring under the stem: a zigzag between two heights. */
const springPoints = (yTop: number, yBottom: number, coils = 7) => {
  const pts: string[] = []
  for (let i = 0; i <= coils; i++)
    pts.push(`${i % 2 ? 140 : 60},${(yTop + ((yBottom - yTop) * i) / coils).toFixed(1)}`)
  return pts.join(' ')
}

const TICKS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.4]
const axisTicks = TICKS.map((mm) => {
  const y = yOf(mm)
  const x1 = Number.isInteger(mm) ? 220 : 225
  const label = Number.isInteger(mm)
    ? `<text class="axis-num" x="214" y="${y + 4}">${mm.toFixed(0)}</text>`
    : ''
  return `<line class="axis-tick" x1="${x1}" y1="${y}" x2="${AXIS_X}" y2="${y}"/>${label}`
}).join('')

const diagram = `
      <div class="switch-card">
        <svg viewBox="0 0 ${VIEW_W} ${VIEW_H}" class="switch-svg" role="button" tabindex="0">
          <defs>
            <linearGradient id="capTop" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#4b5b69"/><stop offset="100%" stop-color="#3a4854"/>
            </linearGradient>
            <linearGradient id="capFace" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#3b4a57"/><stop offset="72%" stop-color="#2a3641"/><stop offset="100%" stop-color="#222c35"/>
            </linearGradient>
            <linearGradient id="stemGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="#3f4752"/><stop offset="45%" stop-color="#8b95a1"/><stop offset="100%" stop-color="#3f4752"/>
            </linearGradient>
            <linearGradient id="fieldGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="rgba(242,184,75,0)"/><stop offset="100%" stop-color="rgba(242,184,75,.14)"/>
            </linearGradient>
          </defs>

          <!-- travel ruler: 0 mm is pinned to the keycap skirt -->
          <line class="axis-line" x1="${AXIS_X}" y1="${ZERO_Y - 8}" x2="${AXIS_X}" y2="${yOf(TRAVEL_MAX_MM) + 8}"/>
          ${axisTicks}
          <text class="axis-cap" x="${AXIS_X}" y="${ZERO_Y - 16}">ход, мм</text>
          <text class="axis-cap axis-end" x="${AXIS_X}" y="${yOf(TRAVEL_MAX_MM) + 26}">${fmtMmLabel(TRAVEL_MAX_MM)} мм</text>

          <!-- configured thresholds — device data, hidden until a key reads back -->
          <g class="thr-set" hidden>
            <rect class="rt-band" x="224" y="${ZERO_Y}" width="24" height="0"/>
            <line class="thr thr-act" x1="224" y1="${ZERO_Y}" x2="250" y2="${ZERO_Y}"/>
            <line class="thr thr-rel" x1="228" y1="${ZERO_Y}" x2="250" y2="${ZERO_Y}"/>
            <text class="thr-label lab-act" x="${LABEL_X}" y="${ZERO_Y}">Акт.</text>
            <text class="thr-label lab-rel" x="${LABEL_X}" y="${ZERO_Y}">Отп.</text>
            <text class="thr-label lab-rt" x="${LABEL_X}" y="${ZERO_Y}">RT</text>
          </g>

          <!-- switch housing cutaway: interior, sensor field, spring, stem -->
          <rect class="hsg-inner" x="52" y="118" width="96" height="138"/>
          <rect class="sensor-field" x="52" y="210" width="96" height="46"/>
          <polyline class="spring" points=""/>
          <g class="stem-asm">
            <rect class="stem" x="93" y="92" width="14" height="16"/>
            <rect class="cross" x="94" y="106" width="12" height="32" rx="2"/>
            <rect class="cross" x="80" y="114" width="40" height="16" rx="2"/>
            <rect class="magnet" x="76" y="138" width="48" height="18" rx="3"/>
            <text class="part-label" x="100" y="151">магнит</text>
          </g>
          <rect class="hsg-wall" x="40" y="118" width="12" height="150" rx="2"/>
          <rect class="hsg-wall" x="148" y="118" width="12" height="150" rx="2"/>
          <rect class="hsg-base" x="40" y="256" width="120" height="12" rx="2"/>
          <line class="hsg-seam" x1="40" y1="190" x2="52" y2="190"/>
          <line class="hsg-seam" x1="148" y1="190" x2="160" y2="190"/>
          <line class="sensor" x1="94" y1="258" x2="94" y2="254" stroke-width="2"/>
          <line class="sensor" x1="106" y1="258" x2="106" y2="254" stroke-width="2"/>
          <rect class="sensor" x="88" y="258" width="24" height="9" rx="1.5"/>
          <text class="part-label" x="100" y="282">датчик Холла</text>

          <!-- case plate the keycap protrudes through -->
          <rect class="plate" x="2" y="104" width="50" height="16"/>
          <rect class="plate" x="148" y="104" width="50" height="16"/>
          <line class="plate-line" x1="2" y1="106" x2="52" y2="106"/>
          <line class="plate-line" x1="148" y1="106" x2="198" y2="106"/>

          <!-- live position -->
          <line class="live-guide" x1="180" y1="${ZERO_Y}" x2="204" y2="${ZERO_Y}"/>
          <circle class="live-dot" cx="${AXIS_X}" cy="${ZERO_Y}" r="4.5"/>

          <!-- moving: keycap, drawn over the housing like on a real board -->
          <g class="cap-asm">
            <path class="cap-top" d="M37 41 L163 41 L152 21 Q151 19 148 19 L52 19 Q49 19 48 21 Z"/>
            <path class="cap-face" d="M39 40 L161 40 Q169 40 170 48 L175 84 Q176 92 168 92 L32 92 Q24 92 25 84 L30 48 Q31 40 39 40 Z"/>
            <path class="cap-skirt" d="M26 82 L174 82 L175 84 Q176 92 168 92 L32 92 Q24 92 25 84 Z"/>
            <text class="cap-legend" x="100" y="78"></text>
            <rect class="cap-hit" x="24" y="17" width="152" height="76" rx="10"/>
          </g>
        </svg>
        <p class="switch-live"><span class="pos" data-pos>0.00 мм</span><i class="state" data-state>Отпущена</i></p>
        <div class="switch-legend"><span><i class="sw-act"></i>Срабатывание</span><span><i class="sw-rel"></i>Отпускание</span><span><i class="sw-rt"></i>RT-зона</span></div>
      </div>
`

/** Per-key editor panel: actuation/release sliders + rapid-trigger pair,
 *  plus a live keycap cutaway that shows where the thresholds sit.
 *  Values are displayed in mm; raw = mm * stepMult (200 for fw >= 1280). */
export function createEditor(host: HTMLElement, h: EditorHooks) {
  host.innerHTML = `
    <h2>Ход клавиш</h2>
    <div class="ed-grid">
      ${diagram}
      <div class="ed-controls">
        <p class="affect">Изменение затронет: <b data-affect>—</b></p>
        <div class="livemode" data-livemode>
          <label class="livemode-row" title="Режим самой клавиатуры: она начинает слать реальный ход клавиши. Пороги не меняются, на запись это не влияет.">
            <input type="checkbox" data-live disabled aria-describedby="livemode-desc">
            <b class="livemode-title">Живой ход</b>
            <span class="livemode-state" data-live-state>Нужна клавиатура</span>
          </label>
          <p class="livemode-desc" id="livemode-desc">Включи и нажми клавишу: разрез опустится вместе с ней, и будет видно, сколько хода ещё до активации. Пока режим включён, клавиатура может не печатать - он снимается этим же переключателем.</p>
        </div>
        <div class="livemode" data-keyguard>
          <label class="livemode-row" title="Пока клавиатура подключена, эти клавиши не прокручивают страницу и не перезагружают вкладку">
            <input type="checkbox" data-keyguard-on disabled aria-describedby="keyguard-desc">
            <b class="livemode-title">Клавиши не управляют страницей</b>
            <span class="livemode-state" data-keyguard-state>Нужна клавиатура</span>
          </label>
          <p class="livemode-desc" id="keyguard-desc">Стрелки, Space, PgUp/PgDn, Home/End и F1-F12 не доходят до страницы: она не прокрутится, а F5 не перезагрузит вкладку посреди настройки. В полях ввода и с зажатым Ctrl/Cmd клавиши работают как обычно - системные сочетания браузер оставляет себе.</p>
        </div>
        <div class="sliders-grid">
          <div class="slider" data-s data-which="act"><span>Актуация</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
          <div class="slider" data-s data-which="rel"><span>Отпускание</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
          <div class="rt" data-rt>
            <div class="rt-head">Rapid Trigger</div>
            <div class="slider" data-s data-which="rtu"><span>RT вниз</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
            <div class="slider" data-s data-which="rtd"><span>RT вверх</span><output></output><div class="range-ends"><span data-min></span><span data-max></span></div></div>
          </div>
        </div>
        <div class="ed-foot">
          <div class="btns">
            <button class="primary" data-apply>Применить</button>
            <button data-reset>Сброс</button>
            <button data-all>На все клавиши</button>
          </div>
          <div class="colorrow" data-colorrow hidden>
            <span>Цвет подсветки</span>
            <input type="color" data-pic aria-label="Цвет подсветки клавиши">
            <button data-picapply>Записать</button>
          </div>
        </div>
        <div class="hint" data-msg aria-live="polite"></div>
      </div>
    </div>
  `
  const q = <T extends Element = HTMLElement>(s: string) => host.querySelector<T>(s)!
  const affect = q<HTMLElement>('[data-affect]')
  const msg = q<HTMLElement>('[data-msg]')
  const rtBox = q<HTMLElement>('[data-rt]')
  const colorRow = q<HTMLElement>('[data-colorrow]')
  const picInput = q('[data-pic]') as HTMLInputElement
  const liveIn = q<HTMLInputElement>('[data-live]')
  const liveState = q<HTMLElement>('[data-live-state]')
  const picApply = q<HTMLButtonElement>('[data-picapply]')
  const svg = host.querySelector<SVGSVGElement>('.switch-svg')!
  const thrSet = q<SVGGElement>('.thr-set')!
  const setHidden = (on: boolean) => thrSet.toggleAttribute('hidden', on)
  const applyBtn = q<HTMLButtonElement>('[data-apply]')
  const resetBtn = q<HTMLButtonElement>('[data-reset]')
  const allBtn = q<HTMLButtonElement>('[data-all]')
  const capAsm = host.querySelector<SVGGElement>('.cap-asm')!
  const stemAsm = host.querySelector<SVGGElement>('.stem-asm')!
  const capLegend = host.querySelector<SVGTextElement>('.cap-legend')!
  const guide = host.querySelector<SVGLineElement>('.live-guide')!
  const spring = host.querySelector<SVGPolylineElement>('.spring')!
  const dot = host.querySelector<SVGCircleElement>('.live-dot')!
  const posOut = q<HTMLElement>('[data-pos]')
  const stateOut = q<HTMLElement>('[data-state]')
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

  /* Pressing the same key over and over is the whole tuning workflow, and the
     browser is glad to join in: arrows scroll the dashboard away, F5 reloads the
     tab mid-read. Held in capture phase, so only the browser's default answer is
     cancelled and the panel's own press handlers keep running. */
  const guard = createKeyGuard(
    {
      input: q<HTMLInputElement>('[data-keyguard-on]'),
      state: q<HTMLElement>('[data-keyguard-state]'),
    },
    { board: () => h.boardPresence?.() ?? 'none' },
  )

  const isTravelParam = (p: MagnetParam) => p === MagnetParam.Trigger || p === MagnetParam.Release
  /** How far a slider may open. Actuation and release travel are things the stem
   *  physically does, so a board may report them past the card ceiling; rapid
   *  trigger is a configured delta, and a number above its card is a bad read,
   *  not a capability. */
  const widenCeiling = (p: MagnetParam) => (isTravelParam(p) ? MEASURE_MAX_MM : RT_MAX_MM)

  function makeSlider(which: string, param: MagnetParam, minMm: number, maxMm: number): Slider {
    const box = q<HTMLElement>(`[data-which="${which}"]`)
    const out = box.querySelector('output')!
    const input = document.createElement('input')
    input.type = 'range'
    input.setAttribute('aria-label', box.querySelector('span')!.textContent ?? which)
    input.min = String(minMm)
    input.max = String(maxMm)
    input.step = '0.005'
    box.append(input)
    const ends = box.querySelectorAll<HTMLElement>('.range-ends span')
    ends[0]!.textContent = `${fmtMmLabel(minMm)} мм`
    ends[1]!.textContent = `${fmtMmLabel(maxMm)} мм`
    const s: Slider = { input, out, param, minMm, maxMm, cardMaxMm: maxMm, endMax: ends[1]! }
    const syncFill = () => {
      const pct = ((Number(input.value) - s.minMm) / (s.maxMm - s.minMm)) * 100
      input.style.setProperty('--fill', `${pct}%`)
    }
    input.addEventListener('input', () => {
      syncFill()
      out.textContent = `${fmtMmLabel(Number(input.value))} мм · raw ${Math.round(Number(input.value) * stepMult)}`
      updateDiagram()
      setTravel(pos)
    })
    syncFill()
    return s
  }

  /** Open a slider up to what the board actually holds.
   *
   *  3.40 mm is the ceiling the official web app allows for model 3800, not a law
   *  of the hardware: a key tuned elsewhere, or a firmware that allows more,
   *  reports values above it. A slider that clamped those would show a number the
   *  key does not have and quietly write the clamped one back on the next commit.
   *  So the range opens to whatever the board reports (never past the physical
   *  envelope), and the ruler and the end labels follow it. */
  function widenRange(s: Slider, mm: number) {
    const ceiling = widenCeiling(s.param)
    if (mm > ceiling) return // an implausible reading stretches nothing
    const hi = Math.min(ceiling, Math.max(s.maxMm, Math.ceil(mm * 20) / 20))
    if (hi <= s.maxMm) return
    s.maxMm = hi
    s.input.max = String(hi)
    s.endMax.textContent = `${fmtMmLabel(hi)} мм`
    if (hi > s.cardMaxMm)
      s.endMax.title =
        `Обычно ход задают до ${fmtMmLabel(s.cardMaxMm)} мм, а эта клавиатура держит больше. ` +
        `Диапазон раскрыт до ${fmtMmLabel(hi)} мм, чтобы записывалось её значение, а не обрезанное.`
    s.input.style.setProperty('--fill', `${((Number(s.input.value) - s.minMm) / (hi - s.minMm)) * 100}%`)
    if (isTravelParam(s.param)) extendRuler(hi)
  }

  /** The travel ruler ends at the configurable limit; once a board reports travel
   *  past that limit, the ruler has to keep covering the cursor. */
  function extendRuler(mm: number) {
    const line = host.querySelector<SVGLineElement>('.axis-line')
    const end = host.querySelector<SVGTextElement>('.axis-end')
    if (!line || !end) return
    line.setAttribute('y2', String(yOf(mm) + 8))
    end.setAttribute('y', String(yOf(mm) + 26))
    end.textContent = `${fmtMmLabel(mm)} мм`
  }

  const sliders: Slider[] = [
    makeSlider('act', MagnetParam.Trigger, TRAVEL_MIN_MM, TRAVEL_MAX_MM),
    makeSlider('rel', MagnetParam.Release, TRAVEL_MIN_MM, TRAVEL_MAX_MM),
    makeSlider('rtu', MagnetParam.RtTrigger, RT_MIN_MM, RT_MAX_MM),
    makeSlider('rtd', MagnetParam.RtRelease, RT_MIN_MM, RT_MAX_MM),
  ]

  let current: KeyDef | null = null
  let stepMult = 200

  /** Factory value of a slider in mm — the neutral position when nothing read back. */
  const factoryMm = (s: Slider) =>
    (s.param === MagnetParam.RtTrigger || s.param === MagnetParam.RtRelease
      ? DEFAULT_RAW.rt
      : DEFAULT_RAW.travel) / stepMult

  const setSliderValue = (s: Slider, mm: number) => {
    const v = Math.min(s.maxMm, Math.max(s.minMm, mm))
    s.input.value = String(v)
    s.input.style.setProperty('--fill', `${((v - s.minMm) / (s.maxMm - s.minMm)) * 100}%`)
  }

  /** No device data: the cutaway keeps the physical travel scale, but the
   *  thresholds are device state — showing defaults for them would be a lie. */
  /** One word that says what the live-travel switch will do if you touch it:
   *  the panel can be offline, mid-flight, streaming or idle, and a bare
   *  checkbox says none of that. */
  function setLiveState(mode: 'device' | 'off' | 'on' | 'busy') {
    liveState.textContent = {
      device: 'Нужна клавиатура',
      off: 'Выключен',
      on: 'Идёт ход',
      busy: 'Переключаю',
    }[mode]
    liveState.dataset.mode = mode
  }

  function setOffline() {
    setHidden(true)
    for (const s of sliders) {
      setSliderValue(s, factoryMm(s))
      s.input.disabled = true
      s.out.textContent = '—'
    }
    for (const b of [applyBtn, resetBtn, allBtn, picApply]) b.disabled = true
    colorRow.hidden = true
    // no link, no live channel: the switch must not promise a travel feed
    if (streaming) setStreaming(false)
    liveIn.checked = false
    liveIn.disabled = true
    setLiveState('device')
    guard.sync()
    setHint(msg, 'Подключите клавиатуру', 'warn')
  }

  function setOnline() {
    setHidden(false)
    for (const s of sliders) s.input.disabled = false
    for (const b of [applyBtn, resetBtn, allBtn]) b.disabled = false
    picApply.disabled = false
    liveIn.disabled = !h.setLiveTravel
    setLiveState(!h.setLiveTravel ? 'device' : streaming ? 'on' : 'off')
    guard.sync()
  }


  /** Configured thresholds of the selected key, mm. */
  const thresholds = () => ({
    act: Number(sliders[0]!.input.value),
    rel: Number(sliders[1]!.input.value),
    rtDown: Number(sliders[2]!.input.value),
    rtUp: Number(sliders[3]!.input.value),
  })

  /* --- simulated key travel ------------------------------------------
   * pos is how far the cap is pressed, in mm of physical travel. */
  let pos = 0
  let active = false
  let raf = 0
  let holdTimer = 0
  let introTimer = 0
  let introPlayed = false
  let disposed = false

  /** The slider position plus the raw the board actually holds. When the two do
   *  not describe each other the value had to be clamped, and the row says so
   *  rather than dressing a stored outlier up as a working position. */
  function readout(s: Slider, raw: number) {
    const mm = Number(s.input.value)
    const clamped = Math.abs(Math.round(mm * stepMult) - raw) > 1
    return `${fmtMmLabel(mm)} мм · raw ${raw}${clamped ? ' · вне диапазона' : ''}`
  }

  function setTravel(mm: number) {
    // this is measured travel, not a configured threshold: the stem goes as far
    // as the switch physically does, which is past the 3.40 the app lets you set
    pos = clamp(mm, 0, MEASURE_MAX_MM)
    const shift = `translateY(${(pos * PX_PER_MM).toFixed(2)}px)`
    capAsm.style.transform = shift
    stemAsm.style.transform = shift
    // the spring sits between the stem bottom and the housing base
    spring.setAttribute('points', springPoints(156 + pos * PX_PER_MM, 256))
    const y = yOf(pos)
    guide.setAttribute('y1', String(y))
    guide.setAttribute('y2', String(y))
    dot.setAttribute('cy', String(y))
    const { act, rel, rtUp } = thresholds()
    if (!active && pos >= act) active = true
    else if (active) {
      // Below the configured release point, or rtUp above actuation (RT mode).
      const off = rel < act ? rel : act - rtUp
      if (pos <= off) active = false
    }
    svg.classList.toggle('active', active)
    posOut.textContent = `${fmtMmLabel(pos)} мм`
    stateOut.textContent = active ? 'Сработала' : 'Отпущена'
    stateOut.classList.toggle('on', active)
  }

  /* --- live travel from the device's analog channel ---------------------- */
  let streaming = false
  let lastSampleAt = 0
  let quietTimer = 0

  /** The hardware owns the stem while streaming: no tween may fight the board.
   *  A quiet channel parks the cutaway back at rest instead of leaving the key
   *  stuck half down - but only when the board itself has let the key go, because
   *  a key held at the bottom stops producing travel frames while it is not
   *  moving, and parking there is the flicker people call "the key is jumping". */
  function setStreaming(on: boolean) {
    streaming = on
    window.clearInterval(quietTimer)
    if (!on) {
      tweenTo(0, 220)
      return
    }
    lastSampleAt = performance.now()
    quietTimer = window.setInterval(() => {
      if (performance.now() - lastSampleAt <= 400) return
      const slot = current?.slot
      if (slot !== undefined && h.deviceHeld?.(slot)) {
        lastSampleAt = performance.now() // the finger is still down: hold what we saw
        return
      }
      setTravel(0)
    }, 120)
  }

  function liveTravel(mm: number) {
    if (!streaming) return
    lastSampleAt = performance.now()
    cancelAnimationFrame(raf)
    setTravel(mm)
  }

  function tweenTo(target: number, dur: number) {
    cancelAnimationFrame(raf)
    if (dur <= 0 || reduceMotion.matches) {
      setTravel(target)
      return
    }
    const from = pos
    const t0 = performance.now()
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / dur)
      setTravel(from + (target - from) * (1 - Math.pow(1 - k, 3)))
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
  }

  /** How deep a simulated press goes. A digital press report carries no depth, so
   *  the cutaway stops just past the actuation point; the ceiling is the travel the
   *  switch physically has, not the 3.40 the app lets you configure, or a key set
   *  past that would bottom out and still read "released". */
  const pressDepth = () => clamp(thresholds().act + 0.4, 0, MEASURE_MAX_MM)

  function demoPress(downFor = 240) {
    if (streaming || disposed) return // the device is talking; no scripted press on top of it
    window.clearTimeout(holdTimer)
    // the intro sweeps the whole card range, and far enough to cross a threshold
    tweenTo(Math.max(TRAVEL_MAX_MM, pressDepth()), 150)
    holdTimer = window.setTimeout(() => tweenTo(0, 320), reduceMotion.matches ? 0 : downFor)
  }

  /* --- press it with a pointer, a key, or the real hardware ----------- */
  let drag: { id: number; y0: number; mm0: number; anchor: boolean } | null = null
  svg.addEventListener('pointerdown', (e) => {
    const pe = e as PointerEvent
    if (!(pe.target instanceof Element) || !pe.target.classList.contains('cap-hit')) return
    pe.preventDefault()
    cancelAnimationFrame(raf)
    window.clearTimeout(holdTimer)
    svg.setPointerCapture(pe.pointerId)
    drag = { id: pe.pointerId, y0: pe.clientY, mm0: pos, anchor: true }
    svg.classList.add('dragging')
    tweenTo(TRAVEL_MAX_MM, 140)
  })
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return
    const pe = e as PointerEvent
    cancelAnimationFrame(raf)
    // the pointerdown press is still animating: re-anchor the drag to wherever
    // the cap actually is, so it follows the finger instead of snapping back
    if (drag.anchor) {
      drag.anchor = false
      drag.y0 = pe.clientY
      drag.mm0 = pos
    }
    const scale = svg.getBoundingClientRect().width / VIEW_W
    setTravel(drag.mm0 + (pe.clientY - drag.y0) / (PX_PER_MM * scale))
  })
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    drag = null
    svg.classList.remove('dragging')
    tweenTo(0, 260)
  }
  svg.addEventListener('pointerup', (e) => endDrag(e as PointerEvent))
  svg.addEventListener('pointercancel', (e) => endDrag(e as PointerEvent))
  svg.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    if (e.repeat) return
    cancelAnimationFrame(raf)
    window.clearTimeout(holdTimer)
    tweenTo(TRAVEL_MAX_MM, 140)
  })
  svg.addEventListener('keyup', (e) => {
    if (e.key === 'Enter' || e.key === ' ') tweenTo(0, 260)
  })

  /** Threshold lines, RT band and their annotation column. */
  function updateDiagram() {
    const { act, rel, rtDown, rtUp } = thresholds()
    /** the actuation ruler's current end: the card limit, or wider if a board
     *  reported travel past it (see widenRange) */
    const rulerTop = sliders[0]!.maxMm
    const setLine = (sel: string, mm: number) => {
      const el = host.querySelector<SVGLineElement>(sel)
      if (!el) return
      const y = String(yOf(mm))
      el.setAttribute('y1', y)
      el.setAttribute('y2', y)
    }
    setLine('.thr-act', act)
    setLine('.thr-rel', rel)
    const band = host.querySelector<SVGRectElement>('.rt-band')
    if (band) {
      const top = clamp(act - rtUp, 0, rulerTop)
      const bottom = clamp(act + rtDown, 0, rulerTop)
      band.setAttribute('y', String(yOf(top)))
      band.setAttribute('height', String(Math.max(5, yOf(bottom) - yOf(top))))
    }
    // Labels share one column and must never overlap, even when the
    // thresholds are equal (they usually are at factory defaults).
    const rows = [
      { sel: '.lab-act', mm: act, text: `Акт. ${fmtMmLabel(act)} мм` },
      { sel: '.lab-rel', mm: rel, text: `Отп. ${fmtMmLabel(rel)} мм` },
      { sel: '.lab-rt', mm: clamp(act + rtDown, 0, rulerTop), text: `RT ↓${fmtMmLabel(rtDown)} ↑${fmtMmLabel(rtUp)}` },
    ]
    const top = ZERO_Y + 4
    // above the ruler's own end label, or the two lines print over each other
    const bottom = yOf(rulerTop) + 8
    const placed = rows
      .map((r) => ({ ...r, y: clamp(yOf(r.mm) + 4, top, bottom) }))
      .sort((a, b) => a.y - b.y)
    for (let i = 1; i < placed.length; i++)
      placed[i]!.y = Math.max(placed[i]!.y, placed[i - 1]!.y + 17)
    const overflow = placed.at(-1)!.y - bottom
    if (overflow > 0) for (const r of placed) r.y -= overflow
    for (const r of placed) {
      const el = host.querySelector<SVGTextElement>(r.sel)
      if (!el) continue
      el.setAttribute('y', String(r.y))
      el.textContent = r.text
    }
  }

  function show(key: KeyDef, stepMultiplier: number) {
    current = key
    stepMult = stepMultiplier
    affect.textContent = `${key.label} · слот ${key.slot}`
    const label = key.label
    capLegend.textContent = label
    capLegend.setAttribute('font-size', String(label.length <= 3 ? 24 : label.length <= 6 ? 17 : 13))
    svg.setAttribute('aria-label', `Сымитировать нажатие клавиши ${label}`)
    rtBox.style.display = h.rtSupported() ? '' : 'none'
    const online = !h.ready || h.ready()
    if (online) setOnline()
    else setOffline()
    // offline: setOffline() already parked the sliders on factory values
    if (online)
      for (const s of sliders) {
        // the widest value the board holds anywhere sets how far the slider has to
        // reach: a range that stops at the card limit would silently rewrite that
        // key's real value on the next commit
        let reported = 0
        for (const slot of ALL_DRAWN_SLOTS) reported = Math.max(reported, h.getRaw(slot, s.param) / stepMult)
        widenRange(s, reported)
        const raw = h.getRaw(key.slot, s.param)
        setSliderValue(s, raw / stepMult)
        s.out.textContent = readout(s, raw)
      }
    updateDiagram()
    window.clearTimeout(holdTimer)
    // While the board streams travel it owns the stem: moving the selection to
    // the key under the finger must not park it at rest for a frame or two.
    if (streaming) lastSampleAt = performance.now()
    else setTravel(0)
    if (online) setHint(msg, '', 'info')
    if (!introPlayed) {
      introPlayed = true
      window.clearTimeout(introTimer)
      introTimer = window.setTimeout(() => demoPress(260), 450)
    }
    if (h.getPicColor && h.applyPicColor && key.usage !== null) {
      colorRow.hidden = false
      picInput.value = '#' + (h.getPicColor(key.slot) ?? 0).toString(16).padStart(6, '0')
    } else colorRow.hidden = true
  }

  async function commit(all: boolean) {
    if (!current) return
    if (h.ready && !h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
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
    setHint(msg, 'Запись…', 'busy')
    try {
      await h.apply(changes)
      setHint(msg, all ? 'Записано на все клавиши ✓' : 'Записано ✓', 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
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
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    for (const s of typed) {
      const mm = (s.kind === 'travel' ? DEFAULT_RAW.travel : DEFAULT_RAW.rt) / stepMult
      s.input.value = String(mm)
      s.input.style.setProperty('--fill', `${((mm - s.minMm) / (s.maxMm - s.minMm)) * 100}%`)
      s.out.textContent = `${fmtMmLabel(mm)} мм · raw ${s.kind === 'travel' ? DEFAULT_RAW.travel : DEFAULT_RAW.rt}`
    }
    updateDiagram()
    setTravel(pos)
    setHint(msg, 'Сброс…', 'busy')
    await commit(false)
  }

  svg.setAttribute('aria-label', 'Симуляция нажатия клавиши')
  setTravel(0)
  setOffline()

  applyBtn.addEventListener('click', () => void commit(false))
  resetBtn.addEventListener('click', () => void resetKey())
  allBtn.addEventListener('click', () => void commit(true))

  liveIn.addEventListener('change', async () => {
    const wanted = liveIn.checked
    liveIn.disabled = true // one switch flight at a time: the board needs a settle
    setLiveState('busy')
    try {
      await h.setLiveTravel?.(wanted)
      setStreaming(wanted)
      setLiveState(wanted ? 'on' : 'off')
      setHint(msg, wanted ? 'Клавиатура присылает аналоговый ход' : 'Живой ход выключен', 'info')
    } catch (e) {
      liveIn.checked = !wanted
      setStreaming(!wanted)
      setLiveState(!wanted ? 'on' : 'off')
      setHint(msg, `Живой ход не включился: ${e instanceof Error ? e.message : e}`, 'err')
    } finally {
      liveIn.disabled = !h.setLiveTravel || !h.ready?.()
    }
  })

  picApply.addEventListener('click', async () => {
    if (!current || !h.applyPicColor) return
    if (h.ready && !h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(msg, 'Запись цвета…', 'busy')
    try {
      await h.applyPicColor(current.slot, parseInt(picInput.value.slice(1), 16))
      setHint(msg, 'Цвет записан ✓', 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  })

  return {
    show,
    /** Mirror a physical press of the selected key (HID press report). */
    press(slot: number, down: boolean) {
      if (!current || slot !== current.slot) return
      if (streaming) return // the analog channel already shows the real depth
      if (down) tweenTo(pressDepth(), 120)
      else tweenTo(0, 260)
    },
    /** Analog travel (mm) of the key the board is moving. */
    liveTravel,
    /** Refresh the key-guard switch after the link changed. */
    syncKeyGuard() {
      guard.sync()
    },
    /** Reflect a live-travel switch that main.ts owns (connect/reconnect). */
    setLiveTravelUi(on: boolean) {
      liveIn.checked = on
      setStreaming(on)
      setLiveState(on ? 'on' : 'off')
    },
    /** Stop everything this panel scheduled. The environment can be pulled out
     *  from under it (tests, teardown): an intro press still in flight would
     *  otherwise fire into a window that no longer exists. */
    dispose() {
      disposed = true
      guard.dispose()
      streaming = false
      window.clearTimeout(holdTimer)
      window.clearTimeout(introTimer)
      window.clearInterval(quietTimer)
      holdTimer = 0
      introTimer = 0
      quietTimer = 0
      cancelAnimationFrame(raf)
    },
  }
}
