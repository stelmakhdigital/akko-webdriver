import { setHint } from './model'
export interface FirmwareHooks {
  ready: () => boolean
  currentFw: () => string
  flash: (file: Uint8Array, name: string, onProgress: (done: number) => void) => Promise<void>
}

export function createFirmwarePanel(host: HTMLElement, h: FirmwareHooks) {
  host.innerHTML = `
    <h2>Прошивка</h2>
    <p class="hint" data-fw></p>
    <p class="warn">Обновление перепрограммирует клавиатуру. Прерывание (закрытие вкладки,
      выдергивание кабеля) может вывести устройство из строя — питание и кабель
      должны быть стабильными. Используйте только файл <b>firmwareFile.bin</b>
      для модели 3800.</p>
    <label class="fld"><span>Файл прошивки</span><input type="file" accept=".bin" data-file></label>
    <label class="check"><input type="checkbox" data-confirm> Я понимаю риски и хочу обновить прошивку</label>
    <div class="btns"><button class="primary" data-flash disabled>Обновить прошивку…</button></div>
    <progress data-progress value="0" max="100" hidden></progress>
    <div class="hint" data-msg></div>
  `
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)
  const fileIn = q<HTMLInputElement>('[data-file]')!
  const confirm = q<HTMLInputElement>('[data-confirm]')!
  const btn = q<HTMLButtonElement>('[data-flash]')!
  const bar = q<HTMLProgressElement>('[data-progress]')!
  const msg = q('[data-msg]')!
  let file: Uint8Array | null = null

  const refresh = () => {
    q('[data-fw]')!.textContent = `Текущая прошивка: ${h.currentFw()}`
    btn.disabled = !file || !confirm.checked || !h.ready()
  }
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0]
    if (!f) return
    file = new Uint8Array(await f.arrayBuffer())
    setHint(msg, `Файл: ${f.name} (${(file.byteLength / 1024).toFixed(0)} КБ)`, 'info')
    refresh()
  })
  confirm.addEventListener('change', refresh)

  btn.addEventListener('click', async () => {
    if (!file || !h.ready()) return
    const name = fileIn.files?.[0]?.name ?? 'firmwareFile.bin'
    if (!window.confirm('Вы уверены? Прошивка начнётся немедленно и не может быть прервана.')) return
    btn.disabled = true
    confirm.disabled = true
    bar.hidden = false
    bar.value = 0
    setHint(msg, 'Вход в boot-режим…', 'busy')
    try {
      await h.flash(file, name, (done) => {
        bar.value = Math.round(done * 100)
        setHint(msg, `Запись: ${Math.round(done * 100)}%`, 'busy')
      })
      setHint(msg, 'Прошивка обновлена ✓ Переподключите клавиатуру.', 'ok')
    } catch (e) {
      setHint(msg, `Ошибка: ${e instanceof Error ? e.message : e} — проверьте, что устройство откликнулось; при необходимости переподключите его.`, 'err')
    } finally {
      btn.disabled = false
      confirm.disabled = false
    }
  })

  refresh()
  return { refresh }
}
