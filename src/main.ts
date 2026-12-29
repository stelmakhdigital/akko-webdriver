import '@fontsource/golos-text/cyrillic-400.css'
import '@fontsource/golos-text/cyrillic-500.css'
import '@fontsource/golos-text/cyrillic-600.css'
import '@fontsource/golos-text/latin-400.css'
import '@fontsource/golos-text/latin-500.css'
import '@fontsource/golos-text/latin-600.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import { AkkoClient, MagnetParam, calibrationDoneRaw, magnetStepMultiplier } from './protocol/client'
import { MagnetismMockTransport } from './device/mock'
import { bindBoard } from './protocol/bind'
import { LoggingTransport, NoAnswerError, NoVendorCollectionError, WebHidTransport, hidFingerprint } from './protocol/transport'
import { bridgeCandidates, discoverBridge, HttpHidTransport, probeBridge,
  type BridgeInfo, type BridgeInput, type BridgeMatch } from './protocol/remote'
import { renderKeyboard } from './ui/keyboard'
import { createEditor } from './ui/editor'
import { createSocdPanel, type SnapPair } from './ui/socd'
import { createCalibrationPanel } from './ui/calibration'
import { createLightPanel } from './ui/light'
import { createSystemPanel } from './ui/system'
import { createMacroPanel } from './ui/macro'
import { createKeymapPanel } from './ui/keymap'
import { createProfileSwitch } from './ui/profile'
import { createFirmwarePanel } from './ui/firmware'
import { createLivePresses } from './ui/live'
import { createSnapshotPanel } from './ui/snapshot'
import { MATRIX_PROFILE } from './protocol/keymap'
import { buildSnapshot, diffSnapshot, parseSnapshot, sectionLabel, snapshotNote,
  SNAPSHOT_SLOTS, writeSnapshotSection, type SnapshotFile } from './protocol/snapshot'
import type { KbOption, SleepTime } from './protocol/client'
import type { LightSetting } from './protocol/light'
import {
  DEFAULT_RAW,
  factoryResetValues,
  fmtMm,
  KEYMAP,
  keyLabel,
  nonFactorySlots,
  plural,
  setHint,
  TRAVEL_PARAMS,
  type KeyDef,
} from './ui/model'

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T

/** Demo mode (?demo=1): no hardware — drive the whole UI from the stateful
 *  mock seeded with plausible factory values, so screenshots/reviews work
 *  without a keyboard. */
const DEMO = new URLSearchParams(location.search).has('demo')
const status = $('status')
const frames = $('frames')

function setStatus(text: string, cls?: 'ok' | 'err' | 'warn' | 'busy') {
  status.textContent = text
  status.className = cls ?? ''
}

function logFrame(e: { dir: 'tx' | 'rx'; hex: string }) {
  const line = document.createElement('div')
  line.className = e.dir
  // A line that is not hex (ENV / PROBE / BIND / ERR) describes the link rather
  // than one flight. Those survive the trim: by the time the user opens the
  // diagnostics, the connect read has pushed 60 frames past them, and "which
  // interface stayed quiet" is exactly what the report needs to show.
  if (!/^[0-9a-f]*$/.test(e.hex)) line.classList.add('note')
  line.textContent = `${e.dir.toUpperCase()} ${e.hex}`
  frames.append(line)
  frames.scrollTop = frames.scrollHeight
  while (frames.querySelectorAll(':scope > div:not(.note)').length > 60) {
    const victim = Array.from(frames.children).find((c) => !c.classList.contains('note'))
    if (!victim) break
    victim.remove()
  }
}

const MAGNET_PAGES = 4 // 128 slots on the wire
/** the four params this page reads, filters and resets */
const EDIT_PARAMS = TRAVEL_PARAMS

interface DeviceState {
  client: AkkoClient
  stepMult: number
  /** main MCU version (0x8f) and the 2.4 GHz domain (0xC5), when it answers */
  fwVersion: number
  rfVersion?: number
  /** profile the board is running (0x84) */
  profile: number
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
    raw === undefined ? '—' : `${fmtMm(raw, state?.stepMult ?? 200)} мм`
  q<HTMLElement>('[data-act]').textContent = mm(state?.live[MagnetParam.Trigger]?.[key.slot])
  q<HTMLElement>('[data-rt]').textContent = mm(state?.live[MagnetParam.RtTrigger]?.[key.slot])
}

/** Keep the inspector in step with whatever the device just reported. */
function refreshInspector() {
  const slot = view.currentSlot()
  const key = KEYMAP.find((k) => k.slot === (slot ?? -1))
  if (key) showInspector(key)
}

/** Select a key and hand it to the panel that owns the current tab. Clicks and
 *  physical presses go through here, so both feel identical. */
function pickKey(key: KeyDef) {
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
  if (activeTab === 'editor') editor.show(key, state?.stepMult ?? 200)
  if (activeTab === 'light') light.paintGroup()
}

/** The slots the deck draws: the calibration counter cannot count keys that are
 *  not on the board. Defined here because panels paint at creation time. */
const visibleSlots = KEYMAP.filter((k) => k.x !== null).map((k) => k.slot)

const view = renderKeyboard($('keyboard'), pickKey)
const editor = createEditor($('editor'), {
  ready: () => state !== null,
  getRaw: (slot, param) => {
    const live = state?.live[param]?.[slot]
    if (live !== undefined) return live
    // factory default per param, so an unanswered read never pretends to be travel
    return param === MagnetParam.RtTrigger || param === MagnetParam.RtRelease ? DEFAULT_RAW.rt : DEFAULT_RAW.travel
  },
  rtSupported: () => state !== null,
  apply: (changes) => writeChanges(changes),
  getPicColor: (slot) => picColor(state?.pic, slot),
  applyPicColor: (slot, rgb) => writePic([slot], rgb),
  setLiveTravel: DEMO
    ? undefined
    : async (on) => {
        if (!state) throw new Error('нет устройства')
        await state.client.setKeyMagnetismReport(on)
        localStorage.setItem(LIVE_STORE, on ? '1' : '0')
      },
  // a mock board presses nothing: only real hardware may hold the page still
  boardPresence: () => (state ? (DEMO ? 'demo' : 'real') : 'none'),
  // the digital press reports stay true while a key is held, and travel frames do
  // not: this is what tells a resting stem apart from a key still under a finger
  deviceHeld: (slot) => {
    const usage = KEYMAP.find((k) => k.slot === slot)?.usage
    return usage !== null && usage !== undefined && live.held().has(usage)
  },
})

// initial paint: grey, unconfigured keyboard (no filter to compute yet:
// setLinked(false) at the bottom of the page does the first refresh)
view.update(new Uint16Array(128), 200)

let picMode = false
const cmBtn = $('colormode') as HTMLButtonElement
/** Deck painted from travel values or from the colours the board stores. Two
 *  callers: the segmented button, and the lighting panel, which has the right
 *  to show what it has just written instead of leaving it invisible. */
function setDeckPicture(on: boolean) {
  picMode = on
  view.setColorMode(on ? 'picture' : 'travel')
  cmBtn.textContent = on ? 'Картинка' : 'Ход'
  cmBtn.setAttribute('aria-pressed', String(on))
}
cmBtn.addEventListener('click', () => setDeckPicture(!picMode))

/**
 * Travel calibration. The board records the deepest travel it sees while the
 * maximum pass is armed, so the panel owns a device mode: the page must be able
 * to disarm it from anywhere (see `pagehide` next to the live-travel switch).
 */
const calibPanel = createCalibrationPanel($('calib'), {
  ready: () => state !== null,
  doneRaw: () => calibrationDoneRaw(state?.fwVersion ?? 0),
  visible: () => visibleSlots,
  setMin: async (on) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setTravelCalibrationMin(on)
  },
  setMax: async (on) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setTravelCalibrationMax(on)
  },
  read: () => {
    if (!state) throw new Error('нет устройства')
    return state.client.getMeasuredTravel()
  },
  // a running pass keeps painting: only the calibration tab may colour the caps
  paint: (cal) => view.setCalibration(activeTab === 'calib' ? cal : null),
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

/** Rewrite the stored colour of a group of keys, then believe the read-back. */
async function writePic(slots: readonly number[], rgb: number) {
  if (!state) throw new Error('нет устройства')
  // a base we never read must come from the board, not from zeros: a zero
  // base would silently paint every key we did not touch this time black
  if (!state.pic) state.pic = await state.client.getLightPicBytes()
  const pic = new Uint8Array(state.pic)
  const pages = new Set<number>()
  for (const slot of slots) {
    pic[slot * 3] = (rgb >> 16) & 0xff
    pic[slot * 3 + 1] = (rgb >> 8) & 0xff
    pic[slot * 3 + 2] = rgb & 0xff
    // a slot's three bytes can straddle a page boundary (56 is not a multiple of 3)
    pages.add(Math.floor((slot * 3) / 56))
    pages.add(Math.floor((slot * 3 + 2) / 56))
  }
  // only the touched pages go back to the board: keys outside them cannot be
  // lost to a stale base. The verified read-back setLightPicBytes returns (it
  // matches what was written or it threw) becomes our local state -- reading
  // again right after the write is one more chance to pull a stale buffer
  // through the 2.4G relay, and a stale copy is what erased the previous key
  state.pic = await state.client.setLightPicBytes(pic, { pages: [...pages] })
  view.setColors(picMap(state.pic))
}

const light = createLightPanel($('light'), {
  ready: () => state !== null,
  current: () => state?.light,
  selection: () => KEYMAP.find((k) => k.slot === (view.currentSlot() ?? -1)) ?? null,
  // the deck points at the fill group; leaving the tab hands it back to the
  // travel filter, which is the other thing allowed to dim keys
  groupTarget: (slots) => view.setFocus(slots.length ? new Set(slots) : null),
  applyPicGroup: (slots, rgb) => writePic(slots, rgb),
  showPicture: () => setDeckPicture(true),
  apply: async (s) => {
    if (!state) throw new Error('нет устройства')
    await state.client.setLightSetting(s)
    const back = await state.client.getLightSetting()
    // the device may normalise the setting — show what it actually stored
    state.light = back ?? s
    light.show(state.light)
    view.setLightsEnabled(state.light.type !== 'LightOff')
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
    keymapPanel.repaintProfile()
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
  firmware: () => (state ? { main: state.fwVersion, rf: state.rfVersion } : undefined),
  /** After a factory reset nothing on screen may keep claiming the old config,
   *  so the whole read path runs again from scratch. */
  reset: async () => {
    if (!state) throw new Error('нет устройства')
    await state.client.resetFactory()
    await connect({ reconnectOnly: true, silent: true })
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

/**
 * Which of the four profiles the keyboard answers with. It belongs to the
 * header because it is a fact about the device rather than a setting of one
 * tab: the chip, the sidebar card and the block inside «Раскладка» show the same
 * number, and a press here moves every one of them.
 *
 * The board answers nothing to the 0x04 write, so setActiveProfile() reads 0x84
 * back, and only a matching read-back counts as success.
 */
const profileSwitch = createProfileSwitch($('profile-switch'), AkkoClient.PROFILES, {
  ready: () => state !== null,
  activeProfile: () => state?.profile ?? -1,
  /** the layout editor reaches one profile only, see MATRIX_PROFILE */
  editableProfile: () => MATRIX_PROFILE,
  switchTo: (index) => applyProfile(index),
})

/** Point the board at another profile and put every readout in step with the
 *  answer. Both switches come through here, so they cannot disagree. */
async function applyProfile(index: number): Promise<void> {
  if (!state) throw new Error('нет устройства')
  state.profile = await state.client.setActiveProfile(index)
  showProfile(state.profile)
  keymapPanel.repaintProfile()
}

/** One number, shown where a person expects to find it. */
function showProfile(n: number) {
  $('devprofile').textContent = n >= 0 ? String(n) : '—'
  profileSwitch.repaint()
}

const keymapPanel = createKeymapPanel($('keymap'), {
  // the layout panel points the deck at conflicts and layer differences
  focusGroup: (slots) => view.setFocus(slots && slots.length ? new Set(slots) : null),
  ready: () => state !== null,
  load: (layer) => {
    if (!state) throw new Error('нет устройства')
    return state.client.getKeyMatrix(layer)
  },
  apply: (layer, slot, quad) => {
    if (!state) throw new Error('нет устройства')
    return state.client.setKeyMatrixQuad(layer, slot, quad)
  },
  loadFn: (fnIndex, system) => {
    if (!state) throw new Error('нет устройства')
    return state.client.getFnKeyMatrix(fnIndex, system)
  },
  applyFn: (fnIndex, system, slot, quad) => {
    if (!state) throw new Error('нет устройства')
    return state.client.setFnKeyMatrixQuad(fnIndex, slot, quad, { system })
  },
  activeProfile: () => state?.profile ?? -1,
  setActiveProfile: (index) => applyProfile(index),
  activeSystem: () => state?.kbOpt?.system,
  activeFnIndex: () => state?.kbOpt?.fnIndex,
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
      setStatus('Прошивка обновлена — переподключите клавиатуру', 'ok')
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
  // whoever owns the deck highlight gets it back on entry
  if (activeTab === 'light') light.paintGroup()
  else if (activeTab === 'keymap') keymapPanel.repaintFocus()
  else refreshFilter()
  // the calibration colours describe a measurement, not the actuation config:
  // they own the keycaps only while that tab is what the person is looking at
  if (activeTab === 'calib') calibPanel.repaint()
  else view.setCalibration(null)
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

/**
 * Which keys the deck points at, and the group a reset would roll back.
 *
 * "Differs from factory" is the only grouping a person actually asks for after
 * tuning a handful of keys by hand: it is what they would want to undo, and it
 * is far smaller than "all keys", which is the only thing offered so far.
 */
const deckTools = $('deck-tools')
const filterAll = $('filter-all') as HTMLButtonElement
const filterDiff = $('filter-diff') as HTMLButtonElement
const filterCount = $('filter-count')
const resetGroupBtn = $('reset-group') as HTMLButtonElement
const deckNote = $('deck-note')
let group: 'all' | 'diff' = 'all'
let diffSlots: number[] = []
let confirmTimer = 0

/** Recompute the group from the device state and repaint deck, counters, button. */
function refreshFilter() {
  diffSlots = state ? nonFactorySlots(state.live, EDIT_PARAMS) : []
  filterCount.textContent = String(diffSlots.length)
  const on = group === 'diff' && diffSlots.length > 0
  filterAll.setAttribute('aria-pressed', String(!on))
  filterDiff.setAttribute('aria-pressed', String(on))
  filterDiff.disabled = diffSlots.length === 0
  view.setFocus(on ? new Set(diffSlots) : null)
  const canReset = state !== null && diffSlots.length > 0
  resetGroupBtn.disabled = !canReset
  if (!canReset) {
    resetGroupBtn.removeAttribute('aria-confirm')
    resetGroupBtn.textContent = 'Сбросить группу'
    return
  }
  // a pending confirmation keeps its own wording until it expires
  if (!resetGroupBtn.hasAttribute('aria-confirm'))
    resetGroupBtn.textContent = `Сбросить группу (${diffSlots.length})`
}

function setGroup(next: 'all' | 'diff') {
  if (group === next) return
  group = next
  window.clearTimeout(confirmTimer)
  resetGroupBtn.removeAttribute('aria-confirm')
  refreshFilter()
  setHint(
    deckNote,
    next === 'diff'
      ? `${diffSlots.length} клавиш отличаются от заводских — остальное приглушено`
      : '',
    'info',
  )
}

filterAll.addEventListener('click', () => setGroup('all'))
filterDiff.addEventListener('click', () => setGroup('diff'))

/** Group reset: one more click confirms, and the click itself says what burns. */
resetGroupBtn.addEventListener('click', async () => {
  if (!state) return
  if (!resetGroupBtn.hasAttribute('aria-confirm')) {
    resetGroupBtn.setAttribute('aria-confirm', 'true')
    resetGroupBtn.textContent = `Подтвердите: ${diffSlots.length} клавиш → заводское`
    setHint(deckNote, 'Актуация, отпускание и RT вернутся к 2.00 мм и 0.10 мм. Кнопка отпустит через 6 с.', 'warn')
    window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => {
      resetGroupBtn.removeAttribute('aria-confirm')
      resetGroupBtn.textContent = `Сбросить группу (${diffSlots.length})`
      setHint(deckNote, '', 'info')
    }, 6000)
    return
  }
  window.clearTimeout(confirmTimer)
  const changes = factoryResetValues(state.live, diffSlots, EDIT_PARAMS)
  resetGroupBtn.disabled = true
  resetGroupBtn.removeAttribute('aria-confirm')
  setHint(deckNote, `Сбрасываю ${diffSlots.length} клавиш…`, 'busy')
  try {
    await writeChanges(changes)
    const left = nonFactorySlots(state.live, EDIT_PARAMS).length
    group = 'all'
    refreshFilter()
    setHint(
      deckNote,
      left ? `Сброшено. Отличается ещё ${left} клавиш - перечитайте, если ждёте ноль.` : 'Группа сброшена к заводским ✓',
      'ok',
    )
  } catch (e) {
    refreshFilter()
    setHint(deckNote, `Сброс не дошёл: ${e instanceof Error ? e.message : e}`, 'err')
  }
})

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
  try {
    for (const [param, list] of byParam) {
      const current = state.live[param]!
      const desired = current.slice()
      for (const { slot, raw } of list) desired[slot] = raw
      await state.client.setMagnetismSlots(param, desired, current)
      const readback = await state.client.getMagnetismArray(param, MAGNET_PAGES)
      // The read-back is the truth whether or not it matches what we wanted.
      state.live[param] = readback
      for (const { slot, raw } of list)
        if (readback[slot] !== raw)
          throw new Error(
            `slot ${slot}: записано ${readback[slot]}, ожидалось ${raw}`,
          )
    }
  } catch (e) {
    // A half-finished write must not leave invented values on screen: pull the
    // real state back (best effort) and repaint before reporting the failure.
    try {
      state.live = await readAllMagnetism(state.client)
    } catch {
      /* device already gone — the disconnect path handles it */
    }
    view.update(state.live[MagnetParam.Trigger]!, state.stepMult, state.live[MagnetParam.RtTrigger])
    refreshInspector()
    refreshFilter()
    throw e
  }
  view.update(state.live[MagnetParam.Trigger]!, state.stepMult, state.live[MagnetParam.RtTrigger])
  refreshInspector()
  refreshFilter()
  // Instrument feedback: flash the written keys briefly.
  for (const slot of new Set(changes.map((c) => c.slot))) {
    const g = document.querySelector<SVGGElement>(`.kb .key[data-slot="${slot}"]`)
    if (!g) continue
    g.classList.add('flash')
    setTimeout(() => g.classList.remove('flash'), 130)
  }
}


/** WebHID needs the board on the browser's own host; anything else has to come
 *  through scripts/hid-bridge.py. ?hid=<url> wins over the saved value. */
const HID_STORE = 'akko.hid-bridge'
function readBridgeConfig(): { url: string; token: string } {
  const q = new URLSearchParams(location.search)
  return {
    url: (q.get('hid') ?? localStorage.getItem(HID_STORE + '-url') ?? '').trim(),
    token: (q.get('hidtoken') ?? localStorage.getItem(HID_STORE + '-token') ?? '').trim(),
  }
}
let bridgeCfg = readBridgeConfig()

/**
 * The bridge block is for keyboards that live on another computer, and for
 * everyone else it is noise next to the snapshot tools. It shows up when it is
 * asked for (`?bridge=1`), when an address already exists (`?hid=` or a saved
 * one), or when a bridge actually answered the probe - a board plugged in next
 * to the browser never sees it.
 */
const BRIDGE_ARG = new URLSearchParams(location.search).has('bridge')
function revealBridgeUi(): void {
  const box = document.getElementById('hid-bridge')
  if (box) box.hidden = false
}
if (BRIDGE_ARG || bridgeCfg.url || bridgeCfg.token) revealBridgeUi()

/** Feature transport of the live bridge link; also the door to /input. */
let bridgeTransport: HttpHidTransport | null = null
/** Bridge picked up by probing, kept in memory only: a saved address is always
 *  the user's decision. */
let discovered: BridgeMatch | null = null
let linkedVia: 'webhid' | 'bridge' | null = null
let bridgeHealth: number | undefined
const NO_AUTO = HID_STORE + '-noauto'
/** The board's live travel channel is a device mode: remember the user's choice. */
const LIVE_STORE = 'akko.live-travel'

/** Arming the travel stream is also how the official client warns you the board
 *  may stop typing until the mode is switched off, so leaving the page must not
 *  leave it armed. The choice itself stays in storage: a reload re-arms it. */
window.addEventListener('pagehide', () => {
  if (DEMO || !state) return
  if (localStorage.getItem(LIVE_STORE) === '1')
    void state.client.releaseKeyMagnetismReport().catch(() => undefined)
  if (calibPanel.isArmed()) {
    calibPanel.release()
    void state.client.releaseTravelCalibration().catch(() => undefined)
  }
})

/** Active bridge address ('' = plain WebHID on this computer). */
function bridgeUrl(): string {
  if (DEMO) return ''
  const url = bridgeCfg.url || discovered?.url || ''
  return url ? HttpHidTransport.normalize(url) : ''
}

function makeDemoClient(): AkkoClient {
  const t = new MagnetismMockTransport(128)
  const varied = (base: number, span: number) => {
    const a = new Uint16Array(128)
    for (let i = 0; i < 128; i++) a[i] = base + ((i * 37) % span)
    return a
  }
  // A board someone actually tuned: factory 2.00 mm everywhere, a handful of
  // keys moved off it. Seeding every key with different values made the deck
  // pretty and the "differs from factory" group meaningless.
  const tuned = (custom: Array<[number, number]>) => {
    const a = new Uint16Array(128).fill(DEFAULT_RAW.travel)
    for (const [slot, raw] of custom) a[slot] = raw
    return a
  }
  t.setInitial(MagnetParam.Trigger, tuned([[1, 240], [2, 150], [3, 150], [16, 300], [27, 520], [42, 100], [57, 250], [78, 600]]))
  t.setInitial(MagnetParam.Release, tuned([[1, 340], [2, 250], [3, 250], [42, 200]]))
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
  // a demo calibration has to move, or the screen reads as broken hardware
  t.simulateCalibrationPresses()
  return new AkkoClient(t)
}

async function connect({ reconnectOnly = false, silent = false } = {}) {
  const btn = $('connect') as HTMLButtonElement
  if (!silent) setStatus('Подключение…', 'busy')
  btn.disabled = true
  try {
    const kb = DEMO ? makeDemoClient() : await connectReal(reconnectOnly)
    if (!kb) {
      // The background auto-reconnect is silent: finding no previously granted
      // device is the normal cold start, so it must not paint an error or
      // leave a "connecting" pulse on screen.
      if (!silent) {
        const why = await explainMissingDevice()
        setStatus(why.short, 'err')
        showDiagNote(why.detail)
      }
      return
    }
    await attach(kb)
  } catch (e) {
    // A background reconnect must not paint failures for a device nobody asked
    // about; keep the reason in the frame log and stay quiet on screen.
    if (e instanceof Error) {
      logFrame({ dir: 'tx', hex: 'ERR ' + (e.stack ?? e.message).slice(0, 400) })
      if (!silent) {
        const diag = $('diag') as HTMLDetailsElement
        diag.hidden = false
        diag.open = true
        // "no vendor channel" and "every interface stayed quiet" are common enough
        // answers to need their own sentence: the bar says what is wrong in one
        // line, the diagnostics carry the full reason and what to plug in
        if (e instanceof NoVendorCollectionError || e instanceof NoAnswerError) {
          setStatus(e.short, 'err')
          showDiagNote([e.message])
        } else setStatus(e.message, 'err')
      }
    } else {
      setStatus(String(e), 'err')
    }
  } finally {
    btn.disabled = false
  }
}

async function connectReal(reconnectOnly: boolean): Promise<AkkoClient | null> {
  const url = bridgeUrl()
  if (url) {
    const t = await HttpHidTransport.connect(url, { token: bridgeCfg.token || undefined })
    // the bridge carries feature reports only: press animation stays pointer-driven
    keyboardReportUnsubscribe?.()
    keyboardReportUnsubscribe = null
    linkedVia = 'bridge'
    bridgeTransport = t
    logFrame({ dir: 'tx', hex: `ENV bridge ${t.host} -> ${t.info.dev} (${t.info.name ?? '?'})` })
    return new AkkoClient(new LoggingTransport(t, logFrame))
  }
  const raw = await grabWebHid(reconnectOnly)
  if (raw) {
    // the working interface is the one that answered, not the one that was picked
    linkedVia = 'webhid'
    bridgeTransport = null
    keyboardReportUnsubscribe?.()
    // presses and analog travel come from the board's other interfaces, not the
    // feature one, so they have to be opened and listened to as well
    const peers = await raw.attachPeers()
    const channels = raw.liveInterfaces().length
    keyboardReportUnsubscribe = subscribeKeyboardReports(raw)
    setHint(
      $('hid-msg'),
      channels
        ? `Нажатия в реальном времени: живой ход идёт с ${channels} ${plural(
            channels,
            'интерфейса',
            'интерфейсов',
            'интерфейсов',
          )}`
        : 'Команды доходят, но интерфейс нажатий не открылся: клавиши не подсветятся и живого хода не будет. Переткните клавиатуру и подключитесь заново',
      channels ? 'ok' : 'warn',
    )
    const t = new LoggingTransport(raw, logFrame)
    logFrame({
      dir: 'tx',
      hex: `ENV ${hidFingerprint(raw.device)} + ${peers} peer, ${channels} live iface`,
    })
    return new AkkoClient(t)
  }
  // Nothing on this host is normal when the board lives on another machine, so
  // look for a bridge instead of blaming the cable.
  const match = await autoDiscoverBridge()
  if (!match) return null
  discovered = match
  try {
    return await connectReal(false)
  } catch (e) {
    discovered = null
    throw e
  }
}

/** WebHID link on the browser's own host: null when the browser has no WebHID
 *  (insecure origin included) or the chooser came back empty/cancelled.
 *
 *  Permission is not the same thing as a working interface, and the gap shows up
 *  on real boards: a granted but silent interface used to be the end of the
 *  story ("device did not answer 0x8f"). So whatever the browser already allowed
 *  gets probed first, and only when all of it stays silent does the chooser open
 *  again for a different interface. */
async function grabWebHid(reconnectOnly: boolean): Promise<WebHidTransport | null> {
  if (!navigator.hid) return null
  const tried = new Set<HIDDevice>()
  const open = async (devices: HIDDevice[]): Promise<WebHidTransport | null> => {
    const raws: WebHidTransport[] = []
    let noVendor: NoVendorCollectionError | undefined
    for (const dev of devices) {
      if (tried.has(dev)) continue
      tried.add(dev)
      try {
        raws.push(await WebHidTransport.fromDevice(dev))
      } catch (e) {
        if (e instanceof NoVendorCollectionError && !noVendor) noVendor = e
      }
    }
    if (!raws.length) {
      if (noVendor) throw noVendor
      return null
    }
    return await bindBoard(raws, logFrame)
  }
  const granted = await WebHidTransport.grantedDevices()
  const bound = await open(granted)
  if (bound || reconnectOnly) return bound
  return await open(await WebHidTransport.chooseDevices())
}

/** A bridge nobody typed an address for. Only reached when this computer's
 *  WebHID has nothing, so a local keyboard never pays the probe cost. */
async function autoDiscoverBridge(): Promise<BridgeMatch | null> {
  if (DEMO || bridgeCfg.url || discovered || localStorage.getItem(NO_AUTO)) return null
  const match = await discoverBridge(bridgeCandidates(location.host), {
    token: bridgeCfg.token || undefined,
  })
  if (!match) return null
  revealBridgeUi()
  ;($('hidurl') as HTMLInputElement).value = match.url
  setHint(
    $('hid-msg'),
    `Мост найден сам: ${safeHost(match.url)}, видит ${match.info.dev}${match.info.name ? ` (${match.info.name})` : ''}`,
    'ok',
  )
  return match
}

/** Live presses: cap highlight + travel animation + selection that follows the
 *  finger, driven by WebHID input reports or the bridge's /input mirror. */
function isTyping(): boolean {
  const el = document.activeElement
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable
}

const live = createLivePresses({
  view,
  editor,
  pick: pickKey,
  typing: isTyping,
  // the analog channel already names its key and depth: the cutaway just moves
  travel(mm) {
    editor.liveTravel(mm)
  },
  stepMult: () => state?.stepMult ?? 200,
  // the chip means "travel passed the configured actuation point"
  chip(on) {
    const chip = document.querySelector<HTMLElement>('#inspector [data-live]')
    if (!chip) return
    chip.hidden = !on
    if (!on) return
    chip.classList.remove('pulse')
    void chip.offsetWidth // restart the flash so a fast re-press is visible
    chip.classList.add('pulse')
  },
})

function subscribeKeyboardReports(raw: WebHidTransport): () => void {
  return raw.onKeyboardReport((reportId, data, kind, source) => live.apply(reportId, data, kind, source))
}

async function attach(kb: AkkoClient) {
    const i = await kb.getInfo()

    const step = magnetStepMultiplier(i.fwVersion)
    $('model').textContent = `${i.modelId} — 5075 V5 HE TMR (ry1049es)`
    $('fw').textContent = `v${i.fwVersion} · шаг ${1 / step} мм`
    const profile = await kb.getActiveProfile().catch(() => -1)
    showProfile(profile)
    // the RF domain answers 0xC5 only on boards with a second firmware, and an
    // unsupported read answers nothing at all: silence here is a fact, not a bug
    const rfVersion = await kb.getRFVersion()
    $('rf').hidden = rfVersion === undefined
    $('rf').textContent = rfVersion === undefined ? '—' : `rf v${rfVersion}`
    const rate = await kb.getReportRate().catch(() => 0)
    $('rate').textContent = rate ? `${rate >= 1000 ? rate / 1000 + 'k' : rate} Гц` : '—'
    $('diag').hidden = false

    setStatus('Чтение магнитных параметров…', 'busy')
    const live = await readAllMagnetism(kb)
    const pairs = await kb.listSnapPairs()
    const lightSetting = await kb.getLightSetting()
    const pic = await kb.getLightPicBytes()
    const kbOpt = await kb.getKbOption().catch(() => undefined)
    const sleep = await kb.getSleepTime().catch(() => undefined)
    state = {
      client: kb,
      stepMult: step,
      fwVersion: i.fwVersion,
      rfVersion,
      profile,
      live,
      pairs,
      light: lightSetting,
      pic,
      kbOpt,
      sleep,
      rate,
    }
    setLinked(true)
    showProfile(profile)
    view.update(live[MagnetParam.Trigger]!, step, live[MagnetParam.RtTrigger])
    refreshFilter()
    view.setColors(picMap(pic))
    socd.refresh()
    view.setMarked(new Set(pairs.flatMap((p) => [p.a, p.b])))
    if (lightSetting) light.show(lightSetting)
    view.setLightsEnabled(lightSetting?.type !== 'LightOff')
    system.show(kbOpt, sleep, rate)
    void macro.load()
    void keymapPanel.load()
    firmware.refresh()
    // Refresh the readouts of the key the user is looking at (boot preselects one).
    const slot = view.currentSlot()
    const shown = KEYMAP.find((k) => k.slot === slot) ?? KEYMAP.find((k) => k.x !== null)
    if (shown) {
      view.select(shown.slot)
      showInspector(shown)
      editor.show(shown, step)
    }
    setStatus(DEMO ? 'Демо-режим (без клавиатуры)' : 'Подключено', 'ok')
    // the live travel channel is a device mode: restore it after a reconnect
    if (!DEMO && localStorage.getItem(LIVE_STORE) === '1') {
      try {
        await kb.setKeyMagnetismReport(true)
        editor.setLiveTravelUi(true)
      } catch {
        editor.setLiveTravelUi(false)
        localStorage.setItem(LIVE_STORE, '0')
      }
    }
}

$('connect').addEventListener('click', () => void connect())

// Info about the map even before connecting
$('keycount').textContent = String(KEYMAP.filter((k) => k.x !== null).length)

/** Why the chooser came back empty — "check the cable" is usually the wrong
 *  answer: the board may simply live on another computer. */
async function explainMissingDevice(): Promise<{ short: string; detail: string[] }> {
  const detail: string[] = []
  const url = bridgeUrl()
  const info: BridgeInfo | null = url ? await probeBridge(url, bridgeCfg.token || undefined) : null
  const bridgeHost = url ? safeHost(url) : ''
  if (url)
    detail.push(
      info
        ? `мост ${bridgeHost}: ${info.dev} · ${info.name ?? 'устройство без имени'} · ${hex4(info.vid)}:${hex4(info.pid)}`
        : `мост ${bridgeHost}: не отвечает — запустите python3 scripts/hid-bridge.py`,
    )
  if (!window.isSecureContext)
    return {
      short: `WebHID отключён: страница открыта по ${location.origin} — нужен https или localhost`,
      detail: [...detail, 'откройте страницу как http://localhost:5173 (ssh -L 5173:localhost:5173) — вне secure context браузер не даёт WebHID'],
    }
  const hid = navigator.hid
  if (!hid)
    return { short: 'WebHID нет в этом браузере — откройте страницу в Chrome/Edge/Brave', detail }
  const granted = await hid.getDevices().catch(() => [])
  detail.push(`разрешённых WebHID-устройств: ${granted.length}`)
  if (!info) {
    detail.push('WebHID перечисляет только устройства того компьютера, где открыт браузер: если клавиатура воткнута в сервер, поднимите HID-мост')
    detail.push(
      localStorage.getItem(NO_AUTO)
        ? 'автопоиск моста выключен (поле «Адрес моста» пустое) — введите http://127.0.0.1:3815 и нажмите «Применить»'
        : `ищем мост сами на ${bridgeCandidates(location.host).join(', ')} — его там не оказалось`,
    )
  }
  return {
    short: `Клавиатура не видна этому браузеру${bridgeHost ? ` и не найдена через мост ${bridgeHost}` : ''}`,
    detail,
  }
}

const hex4 = (n: number | null | undefined) => (n === undefined || n === null ? '?' : n.toString(16).padStart(4, '0'))

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function showDiagNote(lines: string[]) {
  const diag = $('diag') as HTMLDetailsElement
  diag.hidden = false
  diag.open = true
  $('diag-note').textContent = lines.join('   ·   ')
}

/** The bridge cannot fire HID events, so ask it whether the handle is alive. */
function watchBridge() {
  window.clearInterval(bridgeHealth)
  const url = bridgeUrl()
  if (!url || linkedVia !== 'bridge') return
  let gone = 0
  bridgeHealth = window.setInterval(async () => {
    const info = await probeBridge(url, bridgeCfg.token || undefined)
    const lost = info ? !info.opened : ++gone > 1 // a dead bridge needs two misses: one blip is noise
    if (!lost) return
    window.clearInterval(bridgeHealth)
    onDeviceLost()
    setHint(
      $('hid-msg'),
      info
        ? 'Мост потерял клавиатуру — проверьте кабель на стороне сервера'
        : `Мост ${safeHost(url)} больше не отвечает — его команды больше не доходят до клавиатуры`,
      'warn',
    )
  }, 10000)
}

/** The bridge mirrors key presses but cannot push them, so the page comes and
 *  gets them. 30 ms is well under the point where a press feels laggy, and one
 *  request at a time means a slow poll can never pile up behind itself. */
const BRIDGE_POLL_MS = 30
let bridgePoll: number | undefined
let bridgePollBusy = false

function watchBridgeInputs() {
  window.clearInterval(bridgePoll)
  const t = bridgeTransport
  if (linkedVia !== 'bridge') return
  const inputs = t?.info.inputs ?? []
  if (!t || !inputs.length) {
    setHint(
      $('hid-msg'),
      'Мост не находит клавиатурный интерфейс: нажатия клавиш останутся только по клику',
      'warn',
    )
    return
  }
  const nodes = inputs
    .map((i: BridgeInput) => `${i.dev} (${Object.entries(i.reports).map(([id, n]) => `id ${id}: ${n} Б`).join(', ')})`)
    .join(' и ')
  setHint($('hid-msg'), `Нажатия в реальном времени: ${nodes}`, 'ok')
  let roundTrip = 0
  let ticks = 0
  bridgePoll = window.setInterval(async () => {
    if (bridgePollBusy || !state) return
    bridgePollBusy = true
    const started = performance.now()
    try {
      const reports = await t.pollInput()
      // how much of the seen delay is the bridge itself, worth knowing while
      // tuning an actuation point by ear
      roundTrip = roundTrip ? roundTrip * 0.8 + (performance.now() - started) * 0.2 : performance.now() - started
      if (++ticks % 50 === 0)
        setHint($('hid-msg'), `Нажатия в реальном времени: ${nodes} · ответ моста ~${Math.round(roundTrip)} мс`, 'ok')
      // one source: the bridge mirrors every interface through one endpoint
      for (const r of reports) live.apply(r.reportId, r.data, r.kind, 'bridge')
    } finally {
      bridgePollBusy = false
    }
  }, BRIDGE_POLL_MS)
}

/** Reflect the USB link in the sidebar card and the re-read control. */
function setLinked(on: boolean) {
  $('device-dot').dataset.on = String(on)
  // the guard holds page keys only while a board is really here
  editor.syncKeyGuard()
  $('devlink').textContent = on ? (linkedVia === 'bridge' ? `мост ${safeHost(bridgeUrl())}` : 'WebHID') : 'нет связи'
  $('refresh').hidden = !on
  $('snapshot').hidden = !on
  $('snap-import').hidden = !on
  // no board, no claims about its config: the filter row goes away with the data
  deckTools.hidden = !on
  if (!on) {
    group = 'all'
    window.clearTimeout(confirmTimer)
    resetGroupBtn.removeAttribute('aria-confirm')
    setHint(deckNote, '', 'info')
    refreshFilter()
  }
  watchBridgeInputs()
  // the board colour can only come from the device picture
  cmBtn.disabled = !on
  if (!on) setHint($('snap-msg'), '', 'info')
  if (on) watchBridge()
  else window.clearInterval(bridgeHealth)
  if (!on) {
    window.clearInterval(bridgePoll)
    live.clear()
  }
  if (!on) {
    $('model').textContent = 'не подключено'
    $('fw').textContent = '—'
    showProfile(-1)
    $('rate').textContent = '—'
    $('rf').hidden = true
    view.setCalibration(null)
  }
}

/** Unplugging must not leave the UI asserting a live device: everything that
 *  reads or writes goes back through the offline path. */
function onDeviceLost() {
  if (!state) return
  state = null
  keymapPanel.repaintProfile()
  bridgeTransport = null
  keyboardReportUnsubscribe?.()
  keyboardReportUnsubscribe = null
  live.clear()
  setLinked(false)
  setStatus('Клавиатура отключена — подключите заново', 'warn')
  const slot = view.currentSlot()
  const shown = KEYMAP.find((k) => k.slot === (slot ?? -1)) ?? KEYMAP.find((k) => k.x !== null)
  if (shown) {
    showInspector(shown)
    editor.show(shown, 200)
  }
  view.setMarked(new Set())
  if (activeTab === 'socd') socd.refresh()
}

if (!DEMO && navigator.hid) {
  navigator.hid.ondisconnect = (e) => {
    if (e.device) onDeviceLost()
  }
  // Plugging the granted device back in restores the session without a click.
  navigator.hid.onconnect = () => {
    if (!state) void connect({ reconnectOnly: true, silent: true })
  }
}

$('refresh').addEventListener('click', () => void connect({ reconnectOnly: true }))

/** Bridge address field: save, verify, reconnect. Empty address = WebHID again. */
const hidUrlIn = $('hidurl') as HTMLInputElement
const hidTokenIn = $('hidtoken') as HTMLInputElement
const hidMsg = $('hid-msg')
hidUrlIn.value = bridgeCfg.url
hidTokenIn.value = bridgeCfg.token
$('hidapply').addEventListener('click', async () => {
  bridgeCfg = { url: hidUrlIn.value.trim(), token: hidTokenIn.value.trim() }
  discovered = null
  localStorage.setItem(HID_STORE + '-url', bridgeCfg.url)
  localStorage.setItem(HID_STORE + '-token', bridgeCfg.token)
  if (!bridgeCfg.url) {
    // An empty address is an order: stop probing, stay on local WebHID.
    localStorage.setItem(NO_AUTO, '1')
    setHint(hidMsg, 'Мост выключен — дальше используем WebHID этого компьютера', 'info')
    await connect()
    return
  }
  localStorage.removeItem(NO_AUTO)
  setHint(hidMsg, `Проверяю ${safeHost(bridgeCfg.url)}…`, 'busy')
  const info = await probeBridge(bridgeCfg.url, bridgeCfg.token || undefined)
  if (!info) {
    setHint(hidMsg, 'Мост не отвечает. На машине с клавиатурой: python3 scripts/hid-bridge.py', 'err')
    return
  }
  setHint(hidMsg, `Мост видит ${info.dev}${info.name ? ` (${info.name})` : ''}`, 'ok')
  await connect()
})

/** What the device line of the header says, captured into the file so a later
 *  import can explain where the numbers came from. */
function snapshotDevice() {
  // the chip shows "v1298 · шаг 0.005 мм"; the step belongs in rawStep, and a
  // file that repeats it inside `firmware` reads wrong on a board with another step
  const fwLine = ($('fw').textContent ?? '').split(' · ')[0]
  return {
    model: $('model').textContent,
    firmware: fwLine || null,
    profile: state && state.profile >= 0 ? String(state.profile) : null,
    reportRateHz: state?.rate ?? null,
    rawStep: state?.stepMult ?? 200,
  }
}

/** Snapshot of what the board reports. The same builder feeds the restore path:
 *  a file this page writes has to be a file this page can read back, or the only
 *  way out of a bad write is rebuilding the config by hand somewhere else. */
function downloadSnapshot() {
  if (!state) return
  const snap = buildSnapshot({
    device: snapshotDevice(),
    stepMult: state.stepMult,
    live: state.live,
    pairs: state.pairs,
    light: state.light,
    pic: state.pic,
    kbOpt: state.kbOpt,
    sleep: state.sleep,
  })
  const stamp = snap.takenAt.replace(/[:]/g, '-').slice(0, 19)
  const url = URL.createObjectURL(new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `akko-5075-${stamp}.json`
  a.click()
  URL.revokeObjectURL(url)
  setHint($('snap-msg'), `Снимок сохранён ✓ 4 параметра x ${SNAPSHOT_SLOTS} клавиш - им же и возвращается.`, 'ok')
}


function currentState() {
  if (!state) throw new Error('нет устройства')
  return {
    stepMult: state.stepMult,
    live: state.live,
    pairs: state.pairs,
    light: state.light,
    pic: state.pic,
    kbOpt: state.kbOpt,
    sleep: state.sleep,
    rate: state.rate,
  }
}

/** Repaint everything that shows a device value, from the state we just read. */
function repaintFromState() {
  if (!state) return
  const trigger = state.live[MagnetParam.Trigger]
  if (trigger) view.update(trigger, state.stepMult, state.live[MagnetParam.RtTrigger])
  refreshFilter()
  view.setColors(picMap(state.pic))
  view.setMarked(new Set(state.pairs.flatMap((p) => [p.a, p.b])))
  socd.refresh()
  if (state.light) light.show(state.light)
  view.setLightsEnabled(state.light?.type !== 'LightOff')
  system.show(state.kbOpt, state.sleep, state.rate)
  showProfile(state.profile)
  keymapPanel.repaintProfile()
  refreshInspector()
  const shown = KEYMAP.find((k) => k.slot === (view.currentSlot() ?? -1))
  if (shown) editor.show(shown, state.stepMult)
}

let pendingSnap: SnapshotFile | null = null

/** Writes only what the review had ticked, in the order it was shown, and stops
 *  at the first refusal: a half-applied config is reported as half-applied. */
async function applySections(ids: string[], say: (text: string) => void): Promise<{ applied: number; total: number; error?: string }> {
  if (!state || !pendingSnap) return { applied: 0, total: ids.length, error: 'клавиатура не подключена' }
  const st = state
  const snap = pendingSnap
  let applied = 0
  try {
    for (const id of ids) {
      say(`Применяю: ${sectionLabel(id)}…`)
      if (await writeSnapshotSection(st, snap, id, MAGNET_PAGES)) applied++
    }
    finishRestore()
    return { applied, total: ids.length }
  } catch (e) {
    // Whatever was written stays written: re-read the board so the screen cannot
    // show values it does not have, then say exactly where it stopped.
    try {
      await reloadDeviceState()
    } catch {
      /* a board that answers nothing keeps the screen as it is */
    }
    finishRestore()
    return { applied, total: ids.length, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Chip + panels in step with whatever the board ended up holding. */
function finishRestore() {
  const hz = state?.rate
  $('rate').textContent = hz ? `${hz >= 1000 ? hz / 1000 + 'k' : hz} Гц` : '—'
  repaintFromState()
}

/** Re-read the parts a failed write may have left half-changed. */
async function reloadDeviceState() {
  if (!state) return
  state.live = await readAllMagnetism(state.client)
  state.pairs = await state.client.listSnapPairs()
  state.light = await state.client.getLightSetting()
  state.pic = await state.client.getLightPicBytes()
}

const snapshotPanel = createSnapshotPanel($('snap-diff') as unknown as HTMLDialogElement, {
  ready: () => state !== null,
  diffOf: (snap) => ({
    sections: diffSnapshot(snap, currentState(), keyLabel),
    notes: snapshotNote(snap, currentState()),
  }),
  apply: applySections,
  report: (text, ok) => setHint($('snap-msg'), text, ok ? 'ok' : 'err'),
})

// Restoring is deliberately two steps: pick a file, then review the difference.
$('snap-import').addEventListener('click', () => $('snap-file').click())
$('snap-file').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  setHint($('snap-msg'), 'Читаю снимок…', 'busy')
  const parsed = parseSnapshot(await file.text())
  ;(e.target as HTMLInputElement).value = '' // the same file must be re-readable
  if (!parsed.ok) {
    setHint($('snap-msg'), `Снимок не принят: ${parsed.error}`, 'err')
    return
  }
  pendingSnap = parsed.snap
  snapshotPanel.open(parsed.snap)
  setHint($('snap-msg'), '', 'info')
})

$('snapshot').addEventListener('click', downloadSnapshot)

setLinked(false)

// A key is selected from the first paint: the cutaway and the inspector always
// describe a real key, while its values stay "—" until the device answers.
const bootKey = KEYMAP.find((k) => k.x !== null)
if (bootKey) {
  view.select(bootKey.slot)
  showInspector(bootKey)
  editor.show(bootKey, 200)
}

// Re-attach silently to a previously-granted device. NEVER call
// requestDevice() without a user gesture: on headless Chrome it stays
// pending forever and swallows the real chooser (verified 2026-12-22).
void connect({ reconnectOnly: true, silent: true })
