import '@fontsource/ibm-plex-sans-condensed/400.css'
import '@fontsource/ibm-plex-sans-condensed/500.css'
import '@fontsource/ibm-plex-sans-condensed/600.css'
import '@fontsource/ibm-plex-sans-condensed/700.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import { AkkoClient, MagnetParam, magnetStepMultiplier } from './protocol/client'
import { parseHidKeyboardReport } from './protocol/input'
import { MagnetismMockTransport } from './device/mock'
import { LoggingTransport, WebHidTransport, hidFingerprint } from './protocol/transport'
import { renderKeyboard } from './ui/keyboard'
import { createEditor } from './ui/editor'
import { createSocdPanel, type SnapPair } from './ui/socd'
import { createLightPanel } from './ui/light'
import { createSystemPanel } from './ui/system'
import { createMacroPanel } from './ui/macro'
import { createKeymapPanel } from './ui/keymap'
import { createFirmwarePanel } from './ui/firmware'
import type { KbOption, SleepTime } from './protocol/client'
import type { LightSetting } from './protocol/light'
import { DEFAULT_RAW, KEYMAP, type KeyDef } from './ui/model'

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

const MAGNET_PAGES = 4 // 128 slots on the wire
const EDIT_PARAMS = [
  MagnetParam.Trigger,
  MagnetParam.Release,
  MagnetParam.RtTrigger,
  MagnetParam.RtRelease,
] as const

interface DeviceState {
  client: AkkoClient
  stepMult: number
  /** raw u16 arrays per MagnetParam, length 32*MAGNET_PAGES */
  live: Record<number, Uint16Array>
  pairs: SnapPair[]
  light?: LightSetting
  /** user picture: RGB per slot (128*3) */
  pic?: Uint8Array
  kbOpt?: KbOption
  sleep?: SleepTime
  rate?: number
}

const picColor = (pic: Uint8Array | undefined, slot: number) =>
  pic ? (pic[slot * 3]! << 16) | (pic[slot * 3 + 1]! << 8) | pic[slot * 3 + 2]! : 0

function picMap(pic: Uint8Array | undefined): Map<number, number> {
  const m = new Map<number, number>()
  if (pic) for (let s = 0; s < 128; s++) {
    const c = picColor(pic, s)
    if (c) m.set(s, c)
  }
  return m
}

let state: DeviceState | null = null
let keyboardReportUnsubscribe: (() => void) | null = null

/** Right-rail inspector: selected key definition + live values. */
function showInspector(key: KeyDef) {
  const insp = $('inspector')
  const q = <T extends HTMLElement>(sel: string) => insp.querySelector<T>(sel)!
  q<HTMLElement>('[data-title]').textContent = key.label
  q<HTMLElement>('[data-sub]').textContent = key.key
  q<HTMLElement>('[data-slot]').textContent = String(key.slot)
  q<HTMLElement>('[data-usage]').textContent = key.usage === null ? '—' : `0x${key.usage.toString(16).toUpperCase().padStart(2, '0')}`
  const mm = (raw: number | undefined) =>
    raw === undefined ? '—' : `${(raw / (state?.stepMult ?? 200)).toFixed(2)} мм`
  q<HTMLElement>('[data-act]').textContent = mm(state?.live[MagnetParam.Trigger]?.[key.slot])
  q<HTMLElement>('[data-rt]').textContent = mm(state?.live[MagnetParam.RtTrigger]?.[key.slot])
}

const view = renderKeyboard($('keyboard'), (key) => {
  if (!state) return
  showInspector(key)
  view.select(key.slot)
  if (activeTab === 'socd' && socd.handleKeyPick(key)) return
  if (activeTab === 'keymap') {
    if (keymapPanel.isPickingSource()) {
      keymapPanel.sourcePicked(key)
      return
    }
    keymapPanel.select(key.slot)
    return
  }
  if (activeTab === 'editor') editor.show(key, state.stepMult)
})
const editor = createEditor($('editor'), {
  ready: () => state !== null,
  getRaw: (slot, param) => state?.live[param]?.[slot] ?? DEFAULT_RAW.travel,
  rtSupported: () => state !== null,
  apply: (changes) => writeChanges(changes),
  getPicColor: (slot) => picColor(state?.pic, slot),
  applyPicColor: async (slot, rgb) => {
    if (!state) throw new Error('нет устройства')
    const pic = state.pic ? new Uint8Array(state.pic) : new Uint8Array(128 * 3)
    pic[slot * 3] = (rgb >> 16) & 0xff
    pic[slot * 3 + 1] = (rgb >> 8) & 0xff
    pic[slot * 3 + 2] = rgb & 0xff
    await state.client.setLightPicBytes(pic)
    state.pic = pic
    view.setColors(picMap(pic))
  },
})

// initial paint: grey, unconfigured keyboard
view.update(new Uint16Array(128), 200)

let picMode = false
const cmBtn = $('colormode')
cmBtn.addEventListener('click', () => {
  picMode = !picMode
  view.setColorMode(picMode ? 'picture' : 'travel')
  cmBtn.textContent = picMode ? 'Картинка' : 'Ход'
  cmBtn.setAttribute('aria-pressed', String(picMode))
})

const socd = createSocdPanel($('socd'), {
  ready: () => state !== null,
  pairs: () => state?.pairs ?? [],
  label: (slot) => KEYMAP.find((k) => k.slot === slot)?.label ?? `слот ${slot}`,
  onChanged: () => {
    socd.refresh()
    view.setMarked(new Set((state?.pairs ?? []).flatMap((p) => [p.a, p.b])))
  },
  bind: async (a, b) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setSnapPair(a, b)
    state.pairs = await state.client.listSnapPairs()
  },
  unbind: async (a, b) => {
    if (!state) throw new Error('нет устройства')
    await state.client.clearSnapPair(a, b)
    state.pairs = await state.client.listSnapPairs()
  },
})

const light = createLightPanel($('light'), {
  ready: () => state !== null,
  current: () => state?.light,
  apply: async (s) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setLightSetting(s)
    const back = await state.client.getLightSetting()
    // the device may normalise the setting — show what it actually stored
    state.light = back ?? s
    light.show(state.light)
  },
})

async function readAllMagnetism(client: AkkoClient) {
  const live: Record<number, Uint16Array> = {}
  for (const p of EDIT_PARAMS) live[p] = await client.getMagnetismArray(p, MAGNET_PAGES)
  return live
}

const system = createSystemPanel($('system'), {
  ready: () => state !== null,
  option: () => state?.kbOpt,
  sleep: () => state?.sleep,
  rate: () => state?.rate,
  setOption: async (o) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setKbOption(o)
    state.kbOpt = await state.client.getKbOption()
    system.show(state.kbOpt)
  },
  setSleep: async (s) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setSleepTime(s)
    state.sleep = await state.client.getSleepTime()
    system.show(undefined, state.sleep)
  },
  setRate: async (hz) => {
    if (!state) throw new Error('нет устройства')
    const ok = await state.client.setReportRate(hz)
    state.rate = ok ? hz : undefined
    $('rate').textContent = ok ? `${hz >= 1000 ? hz / 1000 + 'k' : hz} Гц` : '—'
    return ok
  },
})

const macro = createMacroPanel($('macro'), {
  ready: () => state !== null,
  load: (slot) => {
    if (!state) throw new Error('нет устройства')
    return state.client.getMacro(slot)
  },
  save: (slot, events, repeat) => {
    if (!state) throw new Error('нет устройства')
    return state.client.setMacro(slot, events, repeat)
  },
  clear: (slot) => {
    if (!state) throw new Error('нет устройства')
    return state.client.clearMacro(slot)
  },
})

const keymapPanel = createKeymapPanel($('keymap'), {
  ready: () => state !== null,
  load: (layer) => {
    if (!state) throw new Error('нет устройства')
    return state.client.getKeyMatrix(layer)
  },
  apply: (layer, slot, quad) => {
    if (!state) throw new Error('нет устройства')
    return state.client.setKeyMatrixQuad(layer, slot, quad)
  },
})

const firmware = createFirmwarePanel($('firmware'), {
  ready: () => state !== null && !DEMO,
  currentFw: () => $('fw').textContent ?? '—',
  flash: async (file, _name, onProgress) => {
    if (!state) throw new Error('нет устройства')
    await state.client.enterBootMode()
    // The device re-enumerates as a new VID:PID (bootloader list) — it is
    // not among the granted devices, so ask the user to pick it.
    const boot = await WebHidTransport.requestBoot()
    try {
      await new AkkoClient(boot).flashFirmwarePayload(file, onProgress)
    } finally {
      await boot.close().catch(() => undefined)
      state = null
      setStatus('Прошивка обновлена — переподключите клавиатуру')
    }
  },
})

// Right-column tabs: exactly one panel visible (Performance-style), arrow keys
// move between tabs, Enter/Space activate via the native button behaviour.
let activeTab = 'editor'
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tabs [role=tab]'))
function activateTab(btn: HTMLButtonElement, focus = false) {
  activeTab = btn.dataset.tab!
  for (const b of tabButtons) {
    const on = b === btn
    b.setAttribute('aria-selected', String(on))
    b.tabIndex = on ? 0 : -1
    document.getElementById(b.dataset.tab!)!.hidden = !on
  }
  if (focus) btn.focus()
}
for (const [i, b] of tabButtons.entries()) {
  b.addEventListener('click', () => activateTab(b))
  b.addEventListener('keydown', (e) => {
    const next =
      e.key === 'ArrowRight' ? tabButtons[(i + 1) % tabButtons.length]! :
      e.key === 'ArrowLeft' ? tabButtons[(i - 1 + tabButtons.length) % tabButtons.length]! :
      e.key === 'Home' ? tabButtons[0]! :
      e.key === 'End' ? tabButtons.at(-1)! : null
    if (next) {
      e.preventDefault()
      activateTab(next, true)
    }
  })
}

/** Write changed (slot,param) values, then verify with a re-read. */
async function writeChanges(
  changes: Array<{ slot: number; param: MagnetParam; raw: number }>,
) {
  if (!state) throw new Error('нет устройства')
  const byParam = new Map<MagnetParam, Array<{ slot: number; raw: number }>>()
  for (const c of changes) {
    const list = byParam.get(c.param) ?? []
    list.push({ slot: c.slot, raw: c.raw })
    byParam.set(c.param, list)
  }
  for (const [param, list] of byParam) {
    const current = state.live[param]!
    const desired = current.slice()
    for (const { slot, raw } of list) desired[slot] = raw
    await state.client.setMagnetismSlots(param, desired, current)
    const readback = await state.client.getMagnetismArray(param, MAGNET_PAGES)
    for (const { slot, raw } of list)
      if (readback[slot] !== raw)
        throw new Error(
          `slot ${slot}: записано ${readback[slot]}, ожидалось ${raw}`,
        )
    state.live[param] = readback
  }
  view.update(state.live[MagnetParam.Trigger]!, state.stepMult, state.live[MagnetParam.RtTrigger])
  // Instrument feedback: flash the written keys briefly.
  for (const slot of new Set(changes.map((c) => c.slot))) {
    const g = document.querySelector<SVGGElement>(`.kb .key[data-slot="${slot}"]`)
    if (!g) continue
    g.classList.add('flash')
    setTimeout(() => g.classList.remove('flash'), 130)
  }
}

/** Demo mode (?demo=1): no hardware — drive the whole UI from the stateful
 *  mock seeded with plausible factory values, so screenshots/reviews work
 *  without a keyboard. */
const DEMO = new URLSearchParams(location.search).has('demo')

function makeDemoClient(): AkkoClient {
  const t = new MagnetismMockTransport(128)
  const varied = (base: number, span: number) => {
    const a = new Uint16Array(128)
    for (let i = 0; i < 128; i++) a[i] = base + ((i * 37) % span)
    return a
  }
  t.setInitial(MagnetParam.Trigger, varied(180, 480))
  t.setInitial(MagnetParam.Release, varied(180, 480))
  const rtDemo = (custom: number[]) => {
    const a = new Uint16Array(128).fill(DEFAULT_RAW.rt)
    for (const s of custom) a[s] = 8 + (s % 5) * 4 // 0.04..0.16 мм, не заводские 0.10
    return a
  }
  t.setInitial(MagnetParam.RtTrigger, rtDemo([8, 41, 65, 80, 89]))
  t.setInitial(MagnetParam.RtRelease, rtDemo([8, 41, 65, 80, 89]))
  t.setInitial(MagnetParam.Deadzone, varied(10, 20))
  const snap = new Uint16Array(128).fill(0xffff)
  t.setInitial(MagnetParam.Snap, snap)
  return new AkkoClient(t)
}

async function connect({ reconnectOnly = false } = {}) {
  const btn = $('connect') as HTMLButtonElement
  setStatus('Подключение…')
  btn.disabled = true
  try {
    const kb = DEMO ? makeDemoClient() : await connectReal(reconnectOnly)
    if (!kb) {
      setStatus(
        reconnectOnly
          ? 'Не подключено'
          : 'Устройство не выбрано — проверьте кабель, режим W (провод) и нажмите «Подключить» ещё раз',
      )
      return
    }
    await attach(kb)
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

async function connectReal(reconnectOnly: boolean): Promise<AkkoClient | null> {
  const raw = reconnectOnly
    ? await WebHidTransport.reconnect()
    : ((await WebHidTransport.reconnect()) ?? (await WebHidTransport.request()))
  if (!raw) return null
  keyboardReportUnsubscribe?.()
  keyboardReportUnsubscribe = subscribeKeyboardReports(raw)
  const t = new LoggingTransport(raw, logFrame)
  logFrame({ dir: 'tx', hex: 'ENV ' + hidFingerprint(raw.device) })
  return new AkkoClient(t)
}

/** Animate physical key presses from standard HID keyboard reports.
 *  Degrades silently if the browser does not deliver 0x07 reports for
 *  the granted device (pointer-press animation still works). */
const slotByUsage = new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k.slot]))
const pressedUsages = new Set<number>()
function subscribeKeyboardReports(raw: WebHidTransport): () => void {
  const unsubscribe = raw.onKeyboardReport((data) => {
    const codes = parseHidKeyboardReport(data)
    for (const u of pressedUsages)
      if (!codes.includes(u)) {
        pressedUsages.delete(u)
        const slot = slotByUsage.get(u)
        if (slot !== undefined) view.press(slot, false)
      }
    for (const u of codes)
      if (!pressedUsages.has(u)) {
        pressedUsages.add(u)
        const slot = slotByUsage.get(u)
        if (slot !== undefined) view.press(slot, true)
      }
  })
  return unsubscribe
}

async function attach(kb: AkkoClient) {
    const i = await kb.getInfo()

    const step = magnetStepMultiplier(i.fwVersion)
    $('model').textContent = `${i.modelId} — 5075 V5 HE TMR (ry1049es)`
    $('fw').textContent = `v${i.fwVersion} · шаг ${1 / step} мм`
    $('profile').textContent = String(await kb.getActiveProfile())
    const rate = await kb.getReportRate().catch(() => 0)
    $('rate').textContent = rate ? `${rate >= 1000 ? rate / 1000 + 'k' : rate} Гц` : '—'
    $('diag').hidden = false

    setStatus('Чтение магнитных параметров…')
    const live = await readAllMagnetism(kb)
    const pairs = await kb.listSnapPairs()
    const lightSetting = await kb.getLightSetting()
    const pic = await kb.getLightPicBytes()
    const kbOpt = await kb.getKbOption().catch(() => undefined)
    const sleep = await kb.getSleepTime().catch(() => undefined)
    state = { client: kb, stepMult: step, live, pairs, light: lightSetting, pic, kbOpt, sleep, rate }
    view.update(live[MagnetParam.Trigger]!, step, live[MagnetParam.RtTrigger])
    view.setColors(picMap(pic))
    socd.refresh()
    view.setMarked(new Set(pairs.flatMap((p) => [p.a, p.b])))
    if (lightSetting) light.show(lightSetting)
    system.show(kbOpt, sleep, rate)
    void macro.load()
    void keymapPanel.load()
    firmware.refresh()
    // Start with a key selected so the editor readouts are alive on connect.
    const first = KEYMAP.find((k) => k.x !== null)
    if (first) {
      view.select(first.slot)
      showInspector(first)
      editor.show(first, step)
    }
    setStatus(DEMO ? 'Демо-режим (без клавиатуры)' : 'Подключено', 'ok')
}

$('connect').addEventListener('click', () => void connect())

// Info about the map even before connecting
$('keycount').textContent = String(KEYMAP.length)

// Re-attach silently to a previously-granted device. NEVER call
// requestDevice() without a user gesture: on headless Chrome it stays
// pending forever and swallows the real chooser (verified 2026-12-22).
void connect({ reconnectOnly: true })
