import { AkkoClient, magnetStepMultiplier } from './protocol/client'
import { LoggingTransport, WebHidTransport, hidFingerprint } from './protocol/transport'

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

async function connect({ reconnectOnly = false } = {}) {
  const btn = $('connect') as HTMLButtonElement
  setStatus('Подключение…')
  btn.disabled = true
  try {
    let raw: WebHidTransport | null = null
    if (reconnectOnly) raw = await WebHidTransport.reconnect()
    else raw = (await WebHidTransport.reconnect()) ?? (await WebHidTransport.request())
    if (!raw) {
      setStatus('Не подключено')
      return
    }
    const t = new LoggingTransport(raw, logFrame)
    logFrame({ dir: 'tx', hex: 'ENV ' + hidFingerprint(raw.device) })
    const kb = new AkkoClient(t)
    const i = await kb.getInfo()

    const step = magnetStepMultiplier(i.fwVersion)
    $('model').textContent = `${i.modelId} — 5075 V5 HE TMR (ry1049es)`
    $('fw').textContent = `v${i.fwVersion} (raw d7=${i.fwA} d8=${i.fwB}) · шаг ${1 / step} мм`
    $('profile').textContent = String(await kb.getActiveProfile())
    const bat = await kb.getBattery()
    $('battery').textContent = bat > 0 ? `${bat}%` : '— (по проводу девайс отдаёт 0)'
    $('info').hidden = false
    $('diag').hidden = false
    setStatus('Подключено', 'ok')
  } catch (e) {
    setStatus(e instanceof Error ? e.message : String(e), 'err')
    if (e instanceof Error) {
      const diag = $('diag') as HTMLDetailsElement
      diag.hidden = false
      diag.open = true
      logFrame({ dir: 'tx', hex: 'ERR ' + (e.stack ?? e.message).slice(0, 400) })
    }
  } finally {
    btn.disabled = false
  }
}

$('connect').addEventListener('click', () => void connect())

// Re-attach silently to a previously-granted device. NEVER call
// requestDevice() without a user gesture: on headless Chrome it stays
// pending forever and swallows the real chooser (verified 2026-12-22).
void connect({ reconnectOnly: true })
