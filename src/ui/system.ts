import type { KbOption, SleepTime } from '../protocol/client'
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

function sleepSelect(host: HTMLElement, key: string, label: string, lo: number, hi: number) {
  const row = document.createElement('label')
  row.className = 'fld'
  row.innerHTML = `<span>${label}</span><select data-${key}></select>`
  const sel = row.querySelector('select')!
  for (const m of opts(lo, hi)) {
    const o = document.createElement('option')
    o.value = String(m * 60)
    o.textContent = `${m} мин`
    sel.append(o)
  }
  host.append(row)
  return sel
}

/** System panel: polling rate, win-lock / RT stability / WASD swap (KBOPTION),
 *  sleep timers. Values verified by read-back in the client. */
export function createSystemPanel(host: HTMLElement, h: SystemHooks) {
  host.innerHTML = `
    <h2>Система</h2>
    <div class="cols">
      <div class="col">
        <label class="fld"><span>Частота опроса</span><select data-rate></select></label>
        <div class="btns"><button data-rateapply>Применить частоту</button></div>
        <div class="chkrow">
          <label class="chk"><input type="checkbox" data-winlock><span>Блокировка Win</span></label>
          <label class="chk"><input type="checkbox" data-wasd><span>WASD ↔ стрелки</span></label>
        </div>
        <label class="fld"><span>Стабильность RT</span><select data-rtstab></select></label>
        <div class="btns"><button data-optapply>Применить опции</button></div>
      </div>
      <div class="col">
        <div class="hint" data-msg></div>
      </div>
    </div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const rateSel = q<HTMLSelectElement>('[data-rate]')!
  const winlock = q<HTMLInputElement>('[data-winlock]')!
  const wasd = q<HTMLInputElement>('[data-wasd]')!
  const rtstab = q<HTMLSelectElement>('[data-rtstab]')!
  const msg = q('[data-msg]')!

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

  const sleepBox = document.createElement('div')
  sleepBox.className = 'sleepbox'
  msg.parentElement!.insertBefore(sleepBox, msg)
  const s24 = sleepSelect(sleepBox, 'sleep24', 'Сон · провод', 1, 60)
  const sBt = sleepSelect(sleepBox, 'sleepBt', 'Сон · BT', 1, 60)
  const sDeep = sleepSelect(sleepBox, 'deepBt', 'Глубокий сон · BT', 10, 60)
  const sleepApply = document.createElement('div')
  sleepApply.className = 'btns'
  sleepApply.innerHTML = '<button data-sleepapply>Применить сон</button>'
  sleepBox.append(sleepApply)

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
      msg.textContent = 'Подключите клавиатуру'
      return
    }
    msg.textContent = 'Запись…'
    try {
      await fn()
      msg.textContent = ok
    } catch (e) {
      msg.textContent = `Ошибка: ${e instanceof Error ? e.message : e}`
    }
  }

  q('[data-rateapply]')!.addEventListener('click', () =>
    void guard(async () => {
      const hz = Number(rateSel.value)
      const ok = await h.setRate(hz)
      msg.textContent = ok
        ? `Частота ${hz} Гц ✓`
        : `Записано ${hz} Гц — устройство могло переподключиться, проверьте связь`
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
