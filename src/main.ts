import { AkkoClient } from './protocol/client'
import { WebHidTransport } from './protocol/transport'

const status = document.getElementById('status')!
const info = document.getElementById('info')!
document.getElementById('connect')!.addEventListener('click', async () => {
  try {
    status.textContent = 'Подключение…'
    const t = await WebHidTransport.request()
    const kb = new AkkoClient(t)
    const i = await kb.getInfo()
    status.textContent = 'Подключено'
    info.hidden = false
    info.textContent =
      `Модель id: ${i.modelId} (5075 V5 HE TMR)\n` +
      `Версия: ${i.fwA}.${i.fwB}\n` +
      `Профиль: ${await kb.getActiveProfile()}\n` +
      `Батарея: ${await kb.getBattery()}%`
  } catch (e) {
    status.textContent = e instanceof Error ? e.message : String(e)
  }
})
