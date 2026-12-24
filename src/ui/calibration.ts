import { plural, setHint } from './model'
import type { CalibrationState } from './keyboard'

export interface CalibrationHooks {
  ready: () => boolean
  /** raw travel value that counts as "pressed to the bottom" (calibrationDoneRaw) */
  doneRaw: () => number
  /** the slots the deck actually draws, so the counter cannot exceed the board */
  visible: () => number[]
  setMin: (on: boolean) => Promise<void>
  setMax: (on: boolean) => Promise<void>
  /** parameter 254: measured travel per slot */
  read: () => Promise<Uint16Array>
  paint: (cal: CalibrationState | null) => void
  /** hold of the min-travel pass, ms (the official driver waits 2000) */
  holdMs?: () => number
  /** how often the measurement is pulled while the pass runs */
  pollMs?: () => number
}

/**
 * Travel calibration (行程校准).
 *
 * The official driver arms a minimum-travel pass, waits, drops it, then arms the
 * maximum-travel pass; from then on the board records the deepest travel it sees
 * on every key and a plain parameter read publishes it. The recording only stops
 * when the maximum pass is turned off, so every exit from this panel goes through
 * `stop()` — a pass left armed keeps measuring after the tab is closed.
 */
export function createCalibrationPanel(host: HTMLElement, h: CalibrationHooks) {
  host.innerHTML = `
    <h2>Калибровка хода</h2>
    <p class="lede">Клавиатура замеряет, насколько глубоко реально опускается каждая
      клавиша. Нажмите все клавиши по одному разу до упора — схема выше закрасится по
      мере измерения. Работает только по проводу.</p>
    <div class="calib-meter" role="img" data-meter aria-label="Прогресс калибровки">
      <i data-bar></i>
    </div>
    <p class="calib-count" data-progress>Калибровка не запущена</p>
    <div class="btns"><button class="primary" data-toggle>Начать калибровку</button></div>
    <ul class="calib-legend">
      <li class="sw-todo">клавиша ещё не нажата</li>
      <li class="sw-part">нажата, но не до упора</li>
      <li class="sw-done">ход измерен</li>
    </ul>
    <div class="hint" data-msg></div>
  `
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel)
  const btn = q<HTMLButtonElement>('[data-toggle]')!
  const bar = q<HTMLElement>('[data-bar]')!
  const progress = q<HTMLElement>('[data-progress]')!
  const msg = q('[data-msg]')!

  let running = false
  let arming = false
  let timer: number | undefined
  /** last measurement, kept so re-entering the tab repaints without a read */
  let last: CalibrationState | null = null
  /** Deepest travel seen per slot since this pass was armed.
   *
   *  Parameter 254 publishes how far a key is down *right now*, so the moment a
   *  key is released the board reads 0 again. Counted from the raw read, the
   *  progress and the deck fell back toward zero on every release; the latch is
   *  what makes "эту клавишу я уже продавил" a fact that survives letting go. */
  let deepest = new Map<number, number>()

  const hold = () => h.holdMs?.() ?? 2000
  const poll = () => h.pollMs?.() ?? 350
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

  const draw = () => {
    const slots = h.visible()
    const done = last ? slots.filter((s) => (last!.values.get(s) ?? 0) >= h.doneRaw()).length : 0
    const part = last
      ? slots.filter((s) => {
          const v = last!.values.get(s) ?? 0
          return v > 0 && v < h.doneRaw()
        }).length
      : 0
    bar.style.width = slots.length ? `${Math.round((done / slots.length) * 100)}%` : '0%'
    progress.textContent = arming
      ? 'Включаю режим измерения…'
      : !running && !last
        ? 'Калибровка не запущена'
        : `${done} из ${slots.length} ${plural(slots.length, 'клавиши', 'клавиш', 'клавиш')} измерено` +
          (part ? `, ещё ${part} ${plural(part, 'клавиша', 'клавиши', 'клавиш')} не до упора` : '')
    q('[data-meter]')!.dataset.on = String(running)
  }

  const stopPolling = () => {
    window.clearInterval(timer)
    timer = undefined
  }

  const tick = async () => {
    if (!h.ready()) {
      // the board is gone: the poll is pointless and nothing can disarm it now
      stopPolling()
      running = false
      btn.textContent = 'Начать калибровку'
      btn.disabled = false
      setHint(msg, 'Клавиатура отключена — запись измерения осталась в клавиатуре', 'warn')
      draw()
      return
    }
    try {
      const raw = await h.read()
      for (let i = 0; i < raw.length; i++) {
        const v = raw[i]!
        if (v > (deepest.get(i) ?? 0)) deepest.set(i, v)
      }
      last = { values: new Map(deepest), doneRaw: h.doneRaw() }
      h.paint(last)
      draw()
    } catch (e) {
      stopPolling()
      running = false
      btn.textContent = 'Начать калибровку'
      btn.disabled = false
      setHint(msg, `Чтение сорвалось: ${e instanceof Error ? e.message : e} — режим ещё включён, нажмите «Завершить»`, 'err')
      draw()
    }
  }

  const start = async () => {
    deepest = new Map()
    arming = true
    btn.disabled = true
    setHint(msg, 'Включаю режим измерения…', 'busy')
    draw()
    try {
      await h.setMin(true)
      await wait(hold())
      await h.setMin(false)
      await h.setMax(true)
      running = true
      arming = false
      btn.textContent = 'Завершить калибровку'
      btn.disabled = false
      setHint(msg, 'Идите по клавишам до упора. Нажатия уходят и в систему — держите фокус на этой вкладке.', 'ok')
      await tick()
      stopPolling()
      timer = window.setInterval(() => void tick(), poll())
      draw()
    } catch (e) {
      arming = false
      running = false
      btn.textContent = 'Начать калибровку'
      btn.disabled = false
      // best effort: if the max pass never got armed, this is a harmless no-op
      await h.setMax(false).catch(() => undefined)
      setHint(msg, `Не включилось: ${e instanceof Error ? e.message : e}`, 'err')
      draw()
    }
  }

  const stop = async () => {
    stopPolling()
    btn.disabled = true
    setHint(msg, 'Выключаю режим измерения…', 'busy')
    try {
      await h.setMax(false)
      running = false
      btn.textContent = 'Начать калибровку'
      setHint(msg, last ? 'Калибровка выключена. Изменённые клавиши — на схеме.' : 'Калибровка выключена.', 'ok')
    } catch (e) {
      running = true
      btn.textContent = 'Завершить калибровку'
      setHint(msg, `Режим не выключился: ${e instanceof Error ? e.message : e} — попробуйте ещё раз`, 'err')
    } finally {
      btn.disabled = false
      draw()
    }
  }

  btn.addEventListener('click', () => void (running ? stop() : start()))

  draw()
  return {
    isRunning: () => running,
    /** true while the board is recording, including the arming sequence itself */
    isArmed: () => running || arming,
    /** repaint the deck from the last measurement (tab re-entry) */
    repaint: () => h.paint(last),
    /** what the measured keys look like, for the deck after a reconnect */
    hasMeasurement: () => last !== null,
    stop,
    /** the page is going away: stop the poll, the caller disarms the board */
    release: () => {
      running = false
      arming = false
      stopPolling()
    },
  }
}
