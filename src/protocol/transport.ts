// Transport for the 64-byte feature-report channel (vendor iface, hidraw2).
// Descriptor facts (parsed from /sys/.../report_descriptor 2026-12-22):
//   collection = usagePage 0xFFFF, usage 0x02, ONE 64-byte FEATURE report,
//   no report ID, no input/output reports -> responses MUST be read with
//   getFeatureReport (GET_REPORT), receiveReport (input) never fires here.
// Implementations: WebHidTransport (browser) and MockTransport (tests).

export interface FeatureTransport {
  /** Send a 64-byte feature report (request). */
  sendFeature(data: Uint8Array): Promise<void>
  /** Last request of the page's life: may outlive it (HTTP keepalive), so a tab
   *  closing still hands the board back to normal instead of leaving a mode armed. */
  sendFeatureFinal?(data: Uint8Array): Promise<void>
  /** Read a feature report (64 bytes of data, without the ID prefix). */
  readFeature(): Promise<Uint8Array>
  close(): Promise<void>
}

/** VID:PID seen wired (live) and in the official device DB (alt mode), plus the
 *  ways this board reaches the computer without a cable.
 *
 *  The exact pairs are the ones we have actually talked to. The vendor-only
 *  entries are what makes radio work: the official app lists its 2.4 GHz
 *  receivers as their own device class ("dongle", usagePage 0xFFFF / usage 2,
 *  interface 2, 8k report rate) with a product id per receiver batch, so a
 *  pair-list would miss the one in the user's box. Vendor-only still keeps
 *  every other keyboard out of the chooser, and a transport is only built for a
 *  device that actually offers the vendor feature collection. */
export const AKKO_FILTERS: HIDDeviceFilter[] = [
  { vendorId: 0x38ee, productId: 0x0001 }, // wired, live
  { vendorId: 0x38ee, productId: 0x0000 }, // the same vendor's 2.4 GHz receiver
  { vendorId: 0x3151, productId: 0x5030 }, // alt enumeration seen in the device DB
  { vendorId: 0x38ee },
  { vendorId: 0x3151 },
]

/** Bootloader VID:PIDs (vendor 0x3151, usagePage 0xFF01/usage 1, from the
 *  official driver's bootKeyboard list, index.291e3a00.js `HE`). The device
 *  re-enumerates as one of these after the 0x7F magic; which PID depends
 *  on the board, so all are offered. */
export const BOOT_FILTERS: HIDDeviceFilter[] = [
  0x4001, 0x400d, 0x4016, 0x4019, 0x401a, 0x4036, 0x403b, 0x5001,
  0x5024, 0x502a, 0x504d, 0x5057, 0x5047, 0x5049,
].map((productId) => ({ vendorId: 0x3151, productId }))

/** The vendor feature collection: usagePage 0xFFFF (+ usage 0x02, 64B feature).
 *  Some Chromium builds don't expose `reportInfos` — fall back to the ID-less
 *  vendor collection (our feature iface has NO report ID; the other vendor
 *  iface uses ID 5). */
export function pickVendorCollection(
  dev: HIDDevice,
): HIDDeviceCollection | undefined {
  const infos = (c: HIDDeviceCollection) => c.reportInfos ?? []
  const vendor = dev.collections.filter((c) => c.usagePage === 0xffff)
  const normal =
    vendor.find((c) =>
      infos(c).some((r) => r.type === 'feature' && r.reportSize >= 64),
    ) ?? vendor.find((c) => c.usage === 0x02)
  if (normal) return normal
  // Bootloader: single 0xFF01/usage-1 collection (no 0xFFFF vendor iface).
  const boot = dev.collections.filter(
    (c) => c.usagePage === 0xff01 && c.usage === 1,
  )
  return boot.find((c) =>
    infos(c).some((r) => r.reportSize >= 64),
  ) ?? boot[0]
}

/** 'kbd' = press/release state, 'vendor' = live analog travel channel. */
export type InputChannel = 'kbd' | 'vendor'

/** Channels of a board whose collections Chromium did not describe. The ids are
 *  the ones this device family actually sends: 0 boot report, 1 N-key bitmap,
 *  5 analog travel. Anything else stays unclaimed rather than being decoded as a
 *  key bitmap and inventing phantom presses. */
export const FALLBACK_CHANNELS: ReadonlyMap<number, InputChannel> = new Map<
  number,
  InputChannel
>([
  [0, 'kbd'],
  [1, 'kbd'],
  [5, 'vendor'],
])

/** A collection that carries press state.
 *
 *  Top-level keyboard collections live on Generic Desktop (0x01) with usage
 *  Keyboard (0x06) or Boot Keyboard (0x01) — that is what Chromium reports for
 *  this board, and it is not the 0x07 Keyboard/Keypad page, which belongs to the
 *  report's own key fields. Reading only 0x07 is what made a directly connected
 *  keyboard look dead: the channel map came back empty, so every press report
 *  was dropped before the board was ever decoded. Consumer (0x0c) and mouse
 *  (0x02) collections stay unclaimed on purpose: decoding them as a key bitmap
 *  invents presses that never happened. */
export function isKeyboardCollection(c: HIDDeviceCollection): boolean {
  if (c.usagePage === 0x07) return true // defensive: some descriptors do this
  return c.usagePage === 0x01 && (c.usage === 0x06 || c.usage === 0x01)
}

/** reportId -> channel, from the device's own collections. Older Chromium builds
 *  expose neither reportInfos nor inputReports, so the collection's report id
 *  list is the last resort: it can only over-accept, never miss a channel. */
export function inputChannels(dev: HIDDevice): Map<number, InputChannel> {
  const out = new Map<number, InputChannel>()
  for (const c of dev.collections) {
    const kind: InputChannel | null = isKeyboardCollection(c)
      ? 'kbd'
      : c.usagePage >= 0xff00
        ? 'vendor'
        : null
    if (!kind) continue
    for (const id of inputReportIds(c)) out.set(id, kind)
  }
  return out
}

function inputReportIds(c: HIDDeviceCollection): number[] {
  if (c.inputReports?.length) return c.inputReports.map((r) => r.reportId)
  if (c.reportInfos?.length) return c.reportInfos.filter((r) => r.type === 'input').map((r) => r.reportId)
  return [...(c.reportIds ?? [])]
}

/** The chooser lets a device through, but it does not carry the vendor feature
 *  collection this protocol speaks on. That is the normal Bluetooth answer: the
 *  BT stack exposes the standard HID keyboard only, with no 0xFFFF channel to
 *  write actuation points to. Radio over the USB receiver does have it, so the
 *  message names the two things that can actually be done. */
export class NoVendorCollectionError extends Error {
  readonly vidPid: string
  /** one line for the status bar; the full reason belongs to the diagnostics */
  readonly short: string
  constructor(dev: HIDDevice) {
    super(
      `Устройство ${deviceLabel(dev)} не отдаёт служебный интерфейс 0xFFFF (коллекции: ${collSummary(dev)}). ` +
        'По Bluetooth эти клавиатуры показывают только обычную HID-клавиатуру — писать точки активации некуда. ' +
        'Подключите проводом либо USB-приёмником 2.4 ГГц; по Bluetooth эта клавиатура останется просто клавиатурой.',
    )
    this.name = 'NoVendorCollectionError'
    this.vidPid = deviceLabel(dev)
    this.short = `Устройство ${deviceLabel(dev)} не отдаёт служебный интерфейс 0xFFFF`
  }
}

/** The request reached an interface and nothing came back. Typical for a
 *  2.4 GHz receiver whose keyboard is switched to another channel (or paired
 *  with a different receiver), and for a Bluetooth grant, which has no vendor
 *  channel at all. Says which interfaces were asked, because that is the next
 *  question the user will ask. */
export class NoAnswerError extends Error {
  readonly short: string
  constructor(devs: HIDDevice[]) {
    const where = devs.map((d) => `${deviceLabel(d)} ${collSummary(d)}`).join(' ')
    const ids = devs.map((d) => deviceLabel(d)).join(', ')
    super(
      `Клавиатура молчит на всех ${devs.length} интерфейсах (${where || 'нет ни одного'}). ` +
        'Команда дошла, ответа нет. Если это приёмник 2.4 ГГц — клавиатура не с ним: разбудите её ' +
        '(нажмите пару клавиш), переключите в режим 2.4G и проверьте сопряжение с этим приёмником; ' +
        'между машинами KVM должен стоять на той, где браузер. По Bluetooth служебного канала нет вовсе.',
    )
    this.name = 'NoAnswerError'
    this.short = `Клавиатура не ответила ни на одном интерфейсе (${ids || 'нет ни одного'})`
  }
}

export class WebHidTransport implements FeatureTransport {
  private constructor(
    private dev: HIDDevice,
    private coll: HIDDeviceCollection,
  ) {}

  get device(): HIDDevice {
    return this.dev
  }

  /** The 2.4 GHz receiver (38ee:0000) is not the keyboard: the configuration
   *  protocol lives in the board, and the receiver relays it over the radio.
   *  The official client (Akko Cloud, Dongle class) gates every write on an
   *  F7 status (canSend), routes the relay with F6, and before picking up the
   *  answer re-checks F7 (canRead) and sends FC. Without that dance the
   *  receiver takes the request into its own buffer and answers with zeros
   *  forever - which is exactly what looked like a dead interface. */
  private get isDongle(): boolean {
    return this.dev.vendorId === 0x38ee && this.dev.productId === 0x0000
  }

  /** Other interfaces of the same board, opened for input.
   *
   *  The feature interface answers commands; the press reports (id 0 boot, id 1
   *  N-key bitmap) and the analog travel channel (id 5) arrive on the board's
   *  other interfaces, which Chromium exposes as separate HIDDevice objects even
   *  though the chooser grants them together. Listening to the feature interface
   *  alone is what made a directly connected keyboard look dead: no cap
   *  highlight, no travel, while every read and write kept working.
   */
  private peers: HIDDevice[] = []

  /** Open every granted interface of this board that can carry press or analog
   *  reports. Returns how many peers are mirroring now. */
  async attachPeers(): Promise<number> {
    const nav = navigator as Navigator & { hid?: HID }
    if (!nav.hid) return 0
    const described: HIDDevice[] = []
    const blind: HIDDevice[] = []
    for (const d of await nav.hid.getDevices().catch(() => [])) {
      if (d === this.dev) continue
      if (d.vendorId !== this.dev.vendorId || d.productId !== this.dev.productId) continue
      if ((d.collections?.length ?? 0) > 0) {
        if (inputChannels(d).size > 0) described.push(d)
      } else {
        blind.push(d)
      }
    }
    // An interface whose collections Chromium described tells us which report ids
    // carry press state. A blind one tells us nothing, and this board also has
    // interfaces that use ids 0/1/5 for something else: decoding those as key
    // bitmaps invents presses. Blind interfaces stay the last resort they were,
    // for builds that describe nothing at all.
    const peers: HIDDevice[] = []
    for (const d of described.length ? described : blind) {
      if (!d.opened) {
        try {
          await d.open()
        } catch {
          continue // another driver holds it: the rest still gives presses
        }
      }
      peers.push(d)
    }
    this.peers = peers
    return peers.length
  }

  /** Interfaces whose reports describe live state, feature interface included. */
  inputDevices(): HIDDevice[] {
    return [this.dev, ...this.peers]
  }

  /** The subset that can actually carry press or analog reports: either Chromium
   *  described a keyboard/vendor input collection on it, or it described nothing
   *  at all and gets read through FALLBACK_CHANNELS. */
  liveInterfaces(): HIDDevice[] {
    return this.inputDevices().filter(
      (d) => !(d.collections?.length ?? 0) || inputChannels(d).size > 0,
    )
  }

  /** Subscribe to the input reports that describe the board's live state, on the
   *  feature interface and on every peer opened by attachPeers(): keyboard
   *  collections (press/release) and the vendor one (whose report 5 carries the
   *  analog travel of a moving key). An interface Chromium did not describe at
   *  all is read through FALLBACK_CHANNELS rather than ignored. */
  onKeyboardReport(cb: (reportId: number, data: Uint8Array, kind: InputChannel, source: string) => void): () => void {
    const offs: Array<() => void> = []
    const list = this.liveInterfaces()
    /** One analog source only.
     *
     *  The travel channel is a single stream, and two interfaces pushing id 5 at
     *  each other make the stem fight: it dropped to rest and back while a key was
     *  held. Presses are the opposite case - every keyboard interface of the board
     *  reports its own view, and all of them count.
     */
    const carriesTravel = (d: HIDDevice) => {
      const ch = inputChannels(d)
      if ([...ch.values()].includes('vendor')) return true
      if ((d.collections?.length ?? 0) > 0) return false
      return [...FALLBACK_CHANNELS.values()].includes('vendor')
    }
    const travelSource = list.find(carriesTravel) ?? null
    list.forEach((dev, i) => {
      const channels = inputChannels(dev)
      // each interface keeps its own claim on a key, so the subscriber has to
      // know which one a report came from
      const source = `iface${i}:${dev.vendorId.toString(16)}:${dev.productId.toString(16)}`
      const h = (e: Event) => {
        const ev = e as Event & { reportId: number; data: DataView }
        const kind = channels.get(ev.reportId) ?? (channels.size === 0 ? FALLBACK_CHANNELS.get(ev.reportId) : undefined)
        if (!kind) return
        if (kind === 'vendor' && travelSource && dev !== travelSource) return
        cb(ev.reportId, new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength), kind, source)
      }
      dev.addEventListener('inputreport', h)
      offs.push(() => dev.removeEventListener('inputreport', h))
    })
    return () => offs.forEach((off) => off())
  }

  /** Interfaces of this vendor the browser already has permission for. Only
   *  those carrying a vendor collection: a Bluetooth grant must not become an
   *  accidental target just because it was permitted once. */
  static async grantedDevices(): Promise<HIDDevice[]> {
    const nav = navigator as Navigator & { hid?: HID }
    if (!nav.hid) return []
    const devs = await nav.hid.getDevices()
    return devs.filter((d) => pickVendorCollection(d))
  }

  /** Open the chooser. Devices are returned as the browser handed them over,
   *  vendor collection or not: a board without one is an answer worth
   *  explaining (see NoVendorCollectionError), not an empty list.
   *  If the filtered chooser comes back empty (the device enumerates under an
   *  unexpected VID:PID), retry unfiltered. */
  static async chooseDevices(): Promise<HIDDevice[]> {
    const nav = navigator as Navigator & { hid?: HID }
    if (!nav.hid) throw new Error('WebHID unsupported — use Chrome/Edge')
    const ask = async (filters: HIDDeviceFilter[]): Promise<HIDDevice[]> => {
      try {
        return await nav.hid!.requestDevice({ filters })
      } catch (e) {
        if (e instanceof DOMException && e.name === 'NotFoundError') return []
        throw e
      }
    }
    // An empty filtered chooser means the board enumerates under an unexpected
    // id, so the unfiltered ask is worth one more prompt. A chooser that handed
    // devices back but none with a vendor channel is already an answer (Bluetooth
    // does this) - asking a second time only trains the user to press Escape.
    const picked = await ask(AKKO_FILTERS)
    if (picked.length) return picked
    return await ask([])
  }

  /** Ask the browser for the keyboard's vendor feature interface.
   *  Returns null when the user dismisses the chooser — a cancelled pick is not
   *  an error. Which of the returned interfaces to work on is not decided here:
   *  see bindBoard(), which asks each of them. */
  static async request(): Promise<WebHidTransport | null> {
    const devs = await WebHidTransport.chooseDevices()
    if (!devs.length) return null
    return WebHidTransport.fromDevice(devs.find((d) => pickVendorCollection(d)) ?? devs[0]!)
  }

  /** Ask the browser for the bootloader device (new enumeration after
   *  the 0x7F magic — it is not among the already-granted devices). */
  static async requestBoot(): Promise<WebHidTransport> {
    const nav = navigator as Navigator & { hid?: HID }
    if (!nav.hid) throw new Error('WebHID unsupported — use Chrome/Edge')
    const devs = await nav.hid.requestDevice({ filters: BOOT_FILTERS })
    if (!devs.length) throw new Error('no boot device selected')
    return WebHidTransport.fromDevice(devs[0]!)
  }

  /** Re-attach to an already-granted device (no picker). */
  static async reconnect(): Promise<WebHidTransport | null> {
    for (const d of await WebHidTransport.grantedDevices()) {
      try {
        return await WebHidTransport.fromDevice(d)
      } catch {
        /* try next */
      }
    }
    return null
  }

  static async fromDevice(dev: HIDDevice): Promise<WebHidTransport> {
    const coll = pickVendorCollection(dev)
    if (!coll) throw new NoVendorCollectionError(dev)
    if (!dev.opened) await dev.open()
    return new WebHidTransport(dev, coll)
  }

  private reportId(): number {
    // The vendor feature report has no ID -> 0. If the collection ever
    // exposes one, use it.
    return this.coll.reportIds?.[0] ?? 0
  }

  private reportSize(): number {
    const f = (this.coll.reportInfos ?? []).find(
      (r) => r.type === 'feature' && r.reportSize >= 64,
    )
    return f?.reportSize ?? 64
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    if (this.isDongle) {
      if (!(await this.dongleGate((s) => s.canSend)))
        throw new Error(
          'dongle: приёмник не пропускает команду к клавиатуре (F7 canSend=false) — разбудите клавиатуру, проверьте режим 2.4G и сопряжение с этим приёмником',
        )
      await this.rawSend(dongleFrame(DONGLE_ROUTE, 10))
      await sleep(DONGLE_WAIT)
    }
    await this.rawSend(data)
  }

  private async rawSend(data: Uint8Array): Promise<void> {
    await this.dev.sendFeatureReport(this.reportId(), data as BufferSource)
  }

  /** Read the answer to the last request.
   *  1) Standard path: getFeatureReport (= GET_REPORT control transfer) — works
   *     on real Chrome/Edge.
   *  2) Fallback for non-standard WebHID builds without getFeatureReport: wait
   *     for an input report (some stacks surface the answer via the input
   *     endpoint / receiveReport instead). */
  async readFeature(): Promise<Uint8Array> {
    if (this.isDongle) {
      if (!(await this.dongleGate((s) => s.canRead)))
        throw new Error(
          'dongle: клавиатура не отдаёт ответ (F7 canRead=false) — скорее всего уснула в момент команды',
        )
      // FC says "take the answer"; without it the buffer keeps the request
      await this.rawSend(dongleFrame(DONGLE_READ_OK))
      await sleep(DONGLE_WAIT)
    }
    const getter = this.dev.receiveFeatureReport ?? this.dev.getFeatureReport
    if (typeof getter === 'function') {
      const view = await getter.call(this.dev, this.reportId(), this.reportSize())
      if (!view) throw new Error('feature report read returned nothing')
      return this.normalize(view)
    }
    if (this.dev.receiveReport) {
      const v = await this.dev.receiveReport()
      if (v) return this.normalize(v)
      throw new Error('receiveReport: no data')
    }
    const v = await new Promise<DataView | undefined>((res) => {
      const t = setTimeout(() => {
        this.dev.removeEventListener('inputreport', h)
        res(undefined)
      }, 1200)
      const h = (e: Event) => {
        clearTimeout(t)
        this.dev.removeEventListener('inputreport', h)
        res((e as HIDInputReportEvent).data)
      }
      this.dev.addEventListener('inputreport', h)
    })
    if (!v) throw new Error('no getFeatureReport and no input report answer')
    return this.normalize(v)
  }

  private normalize(view: DataView): Uint8Array {
    let b = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    // Defensive: if the stack ever prefixes the report ID (65B starting 0),
    // strip it; otherwise take the first 64 bytes as-is.
    if (b.length === 65 && b[0] === 0) b = b.subarray(1)
    if (b.length < 64) throw new Error(`short feature report (${b.length}B)`)
    return b.slice(0, 64)
  }

  /** F7 status, decoded exactly like the official Dongle class decodes it:
   *  d[0]==1 canRead, d[3]==0 keyboard online, d[5]==1 canSend, d[1] battery. */
  private async dongleStatus(): Promise<{ canRead: boolean; canSend: boolean } | null> {
    try {
      await this.rawSend(dongleFrame(DONGLE_STATUS))
      await sleep(50)
      const getter = this.dev.receiveFeatureReport ?? this.dev.getFeatureReport
      if (typeof getter !== 'function') return null
      const view = await getter.call(this.dev, this.reportId(), this.reportSize())
      if (!view) return null
      const o = this.normalize(view)
      return { canRead: o[0] === 1, canSend: o[5] === 1 }
    } catch {
      return null // a stack that cannot answer F7 gates nothing; the caller retries
    }
  }

  /** Radio round trips take time: ask F7 up to five times, like the official
   *  client does, before letting a command through or picking an answer up. */
  private async dongleGate(check: (s: { canRead: boolean; canSend: boolean }) => boolean): Promise<boolean> {
    for (let i = 0; i < 5; i++) {
      await sleep(DONGLE_WAIT)
      const s = await this.dongleStatus()
      if (s && check(s)) return true
    }
    return false
  }

  async close(): Promise<void> {
    await this.dev.close()
  }
}

/** Decorator that records every frame; the UI shows it so the very first
 *  browser run doubles as hardware verification (WebHID was only proven on
 *  hidraw so far). */
export class LoggingTransport implements FeatureTransport {
  readonly log: { dir: 'tx' | 'rx'; hex: string }[] = []
  constructor(
    private inner: FeatureTransport,
    private onFrame?: (e: { dir: 'tx' | 'rx'; hex: string }) => void,
  ) {}
  async sendFeature(data: Uint8Array): Promise<void> {
    const e = { dir: 'tx' as const, hex: hex(data) }
    this.log.push(e)
    this.onFrame?.(e)
    await this.inner.sendFeature(data)
  }
  async readFeature(): Promise<Uint8Array> {
    const r = await this.inner.readFeature()
    const e = { dir: 'rx' as const, hex: hex(r) }
    this.log.push(e)
    this.onFrame?.(e)
    return r
  }
  close(): Promise<void> {
    return this.inner.close()
  }
}

export const hex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

/** vid:pid of an interface, the shortest thing that tells two of them apart. */
export const deviceLabel = (dev: HIDDevice) =>
  `${dev.vendorId.toString(16).padStart(4, '0')}:${dev.productId.toString(16).padStart(4, '0')}`

// Receiver relay commands (official Akko Cloud Dongle class; verified on the
// live 38ee:0000 dongle 2026-12-26, see public/probe.html git history).
const DONGLE_ROUTE = 0xf6 // [0xF6, 10] route the relay to the keyboard (5=mouse, 13=off)
const DONGLE_STATUS = 0xf7 // [0xF7] link status
const DONGLE_READ_OK = 0xfc // [0xFC] "give me the buffered answer"
const DONGLE_WAIT = 100 // official re-checks F7 every 100 ms, five tries
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Relay frames carry a BIT7 checksum too - the shape the live dongle was
 *  seen answering, and harmless to stacks that ignore it. */
const dongleFrame = (cmd: number, param = 0): Uint8Array => {
  const f = new Uint8Array(64)
  f[0] = cmd
  f[1] = param
  f[7] = (0xff - ((cmd + param) & 0xff)) & 0xff
  return f
}

/** What an interface claims to carry, compact: usagePage:usage/reportIds. */
export const collSummary = (dev: HIDDevice) =>
  `[${dev.collections
    .map(
      (c) =>
        `${c.usagePage.toString(16)}:${c.usage.toString(16)}/${
          c.reportIds ? c.reportIds.join('') || 'none' : '?'
        }`,
    )
    .join(' ') || 'нет'}]`

/** One-line capability fingerprint for diagnostics on exotic WebHID builds. */
export function hidFingerprint(dev: HIDDevice): string {
  const proto = Object.getPrototypeOf(dev) as object
  return [
    navigator.userAgent.slice(0, 130),
    `gfr=${typeof dev.getFeatureReport}`,
    `recv=${typeof dev.receiveReport}`,
    `devProto=[${Object.getOwnPropertyNames(proto).join(' ')}]`,
    `coll=[${dev.collections
      .map(
        (c) =>
          `${c.usagePage.toString(16)}:${c.usage.toString(16)}/${
            c.reportIds ? c.reportIds.join('') || 'none' : '?'
          }/${c.reportInfos ? 'ri' : '-'}`,
      )
      .join(' ')}]`,
  ].join(' | ')
}
