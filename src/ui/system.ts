import type { KbOption, SleepTime } from '../protocol/client'
import { setHint } from './model'
import { REPORT_RATES } from '../protocol/client'

export interface SystemHooks {
  ready: () => boolean
  option: () => KbOption | undefined
  sleep: () => SleepTime | undefined
  rate: () => number | undefined
  setOption: (o: KbOption) => Promise<void>
  setSleep: (s: SleepTime) => Promise<void>
  setRate: (hz: number) => Promise<boolean>
}

const opts = (from: number, to: number, step = 1) => {
  const out: number[] = []
  for (let v = from; v <= to; v += step) out.push(v)
  return out
}

function sleepRow(key: string, label: string, lo: number, hi: number) {
  let options = ''
  for (let m = lo; m <= hi; m++) options += `<option value="${m * 60}">${m} мин</option>`
  return `<label class="fld"><span>${label}</span><select data-${key}>${options}</select></label>`
}

/** System panel: polling rate, win-lock / RT stability / WASD swap (KBOPTION),
 *  sleep timers. Values verified by read-back in the client. */
export function createSystemPanel(host: HTMLElement, h: SystemHooks) {
  host.innerHTML = `
    <h2>Система</h2>
    <div class="cols">
      <div class="col">
        <div class="grp-title">Частота опроса</div>
        <label class="fld"><span>Частота</span><select data-rate></select></label>
        <div class="btns"><button data-rateapply>Применить частоту</button></div>
        <div class="grp-title">Поведение</div>
        <div class="chkrow">
          <label class="chk"><input type="checkbox" data-winlock><span>Блокировка Win</span></label>
          <label class="chk"><input type="checkbox" data-wasd><span>WASD ↔ стрелки</span></label>
        </div>
        <label class="fld"><span>Стабильность RT</span><select data-rtstab></select></label>
        <div class="btns"><button data-optapply>Применить опции</button></div>
      </div>
      <div class="col">
        <div class="grp-title">Сон</div>
        ${sleepRow('sleep24', 'Сон · провод', 1, 60)}
        ${sleepRow('sleepBt', 'Сон · BT', 1, 60)}
        ${sleepRow('deepBt', 'Глубокий сон · BT', 10, 60)}
        <div class="btns"><button data-sleepapply>Применить сон</button></div>
      </div>
    </div>
    <div class="hint" data-msg></div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const rateSel = q<HTMLSelectElement>('[data-rate]')!
  const winlock = q<HTMLInputElement>('[data-winlock]')!
  const wasd = q<HTMLInputElement>('[data-wasd]')!
  const rtstab = q<HTMLSelectElement>('[data-rtstab]')!
  const msg = q('[data-msg]')!
  const s24 = q<HTMLSelectElement>('[data-sleep24]')!
  const sBt = q<HTMLSelectElement>('[data-sleepBt]')!
  const sDeep = q<HTMLSelectElement>('[data-deepBt]')!

  for (const r of REPORT_RATES) {
    const o = document.createElement('option')
    o.value = String(r)
    o.textContent = `${r} Гц`
    rateSel.append(o)
  }
  for (const ms of [0, ...opts(25, 125, 25)]) {
    const o = document.createElement('option')
    o.value = String(ms)
    o.textContent = ms === 0 ? 'выкл' : `${ms} мс`
    rtstab.append(o)
  }

  const show = (o?: KbOption, s?: SleepTime, rate?: number) => {
    if (o) {
      winlock.checked = o.winLock
      wasd.checked = o.wasdSwap
      rtstab.value = String(o.rtStabMs)
    }
    if (s) {
      s24.value = String(Math.min(3600, Math.max(60, s.time24 || 120)))
      sBt.value = String(Math.min(3600, Math.max(60, s.timeBt || 120)))
      sDeep.value = String(Math.min(3600, Math.max(600, s.deepBt || 600)))
    }
    if (rate) rateSel.value = String(rate)
  }

  const guard = async (fn: () => Promise<void>, ok: string) => {
    if (!h.ready()) {
      setHint(msg, 'Подключите клавиатуру', 'warn')
      return
    }
    setHint(msg, 'Запись…', 'busy')
    try {
      await fn()
      // Rate sets its own message inside fn (ok is ''); don't erase it.
      if (ok) setHint(msg, ok, 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e}`, 'err')
    }
  }

  q('[data-rateapply]')!.addEventListener('click', () =>
    void guard(async () => {
      const hz = Number(rateSel.value)
      const ok = await h.setRate(hz)
      if (ok) setHint(msg, `Частота ${hz} Гц ✓`, 'ok')
      else setHint(msg, `Записано ${hz} Гц — устройство могло переподключиться, проверьте связь`, 'warn')
    }, ''),
  )
  q('[data-optapply]')!.addEventListener('click', () =>
    void guard(async () => {
      const cur = h.option()
      if (!cur) throw new Error('нет данных с устройства')
      await h.setOption({
        ...cur,
        winLock: winlock.checked,
        wasdSwap: wasd.checked,
        rtStabMs: Number(rtstab.value),
      })
    }, 'Опции записаны ✓'),
  )
  q('[data-sleepapply]')!.addEventListener('click', () =>
    void guard(async () => {
      const cur = h.sleep() ?? { timeBt: 120, time24: 120, deepBt: 600, deep24: 600 }
      await h.setSleep({ ...cur, time24: Number(s24.value), timeBt: Number(sBt.value), deepBt: Number(sDeep.value) })
    }, 'Таймеры сна записаны ✓'),
  )

  show(h.option(), h.sleep(), h.rate())
  return { show }
}
