import { AkkoClient, magnetStepMultiplier } from './protocol/client'
import { LoggingTransport, WebHidTransport } from './protocol/transport'

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T
const status = $('status')
const frames = $('frames')

function setStatus(text: string, cls?: 'ok' | 'err') {
  status.textContent = text
  status.className = cls ?? ''
}

function logFrame(e: { dir: 'tx' | 'rx'; hex: string }) {
  const line = document.createElement('div')
  line.className = e.dir
  line.textContent = `${e.dir.toUpperCase()} ${e.hex}`
  frames.append(line)
  frames.scrollTop = frames.scrollHeight
  while (frames.children.length > 60) frames.firstChild!.remove()
}

async function connect(reconnectFirst: boolean) {
  const btn = $('connect') as HTMLButtonElement
  setStatus('Подключение…')
  btn.disabled = true
  try {
    const raw = reconnectFirst
      ? ((await WebHidTransport.reconnect()) ?? (await WebHidTransport.request()))
      : await WebHidTransport.request()
    const t = new LoggingTransport(raw, logFrame)
    const kb = new AkkoClient(t)
    const i = await kb.getInfo()

    const step = magnetStepMultiplier(i.fwVersion)
    $('model').textContent = `${i.modelId} — 5075 V5 HE TMR (ry1049es)`
    $('fw').textContent = `v${i.fwVersion} (raw d7=${i.fwA} d8=${i.fwB}) · шаг ${1 / step} мм`
    $('profile').textContent = String(await kb.getActiveProfile())
    $('battery').textContent = `${await kb.getBattery()}%`
    $('info').hidden = false
    $('diag').hidden = false
    setStatus('Подключено', 'ok')
  } catch (e) {
    setStatus(e instanceof Error ? e.message : String(e), 'err')
  } finally {
    btn.disabled = false
  }
}

$('connect').addEventListener('click', () => void connect(false))

// Auto-reattach to a device granted earlier (no user gesture needed for
// getDevices; requestDevice inside connect() is gesture-only).
void connect(true).then(() => {
  if (status.className !== 'ok') setStatus('Не подключено')
})
