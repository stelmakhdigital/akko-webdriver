import { describe, it, expect } from 'vitest'
import {
  AKKO_FILTERS,
  BOOT_FILTERS,
  inputChannels,
  isKeyboardCollection,
  pickVendorCollection,
  NoVendorCollectionError,
  WebHidTransport,
} from '../src/protocol/transport'
import type { FeatureTransport, InputChannel } from '../src/protocol/transport'

/** Collection table exactly as parsed from the device report descriptors
 *  (/sys/class/hidraw/hidraw{0,1,2}/device/report_descriptor, 2026-12-22). */
const collections = {
  keyboard: {
    usagePage: 0x01,
    usage: 0x06,
    reportIds: [1],
    reportInfos: [{ reportId: 1, type: 'input' as const, reportSize: 16 }],
  },
  vendorInput: {
    usagePage: 0xffff,
    usage: 0x01,
    reportIds: [5],
    reportInfos: [{ reportId: 5, type: 'input' as const, reportSize: 31 }],
  },
  vendorFeature: {
    usagePage: 0xffff,
    usage: 0x02,
    reportIds: [],
    reportInfos: [{ reportId: 0, type: 'feature' as const, reportSize: 64 }],
  },
}

class FakeHIDDevice {
  vendorId = 0x38ee
  productId = 0x0001
  opened = false
  collections = [collections.keyboard, collections.vendorInput, collections.vendorFeature]
  lastSent?: Uint8Array
  featureReply = new Uint8Array(64).fill(0x14)
  getIdCalls: [number, number][] = []
  async open() {
    this.opened = true
  }
  async close() {
    this.opened = false
  }
  async sendFeatureReport(id: number, data: BufferSource) {
    this.lastSent = new Uint8Array(data as ArrayBuffer)
    void id
  }
  async getFeatureReport(id: number, size: number) {
    this.getIdCalls.push([id, size])
    // emulate a stack that prefixes the (zero) report ID: 65 bytes
    const withId = new Uint8Array(65)
    withId.set(this.featureReply, 1)
    return new DataView(withId.buffer)
  }
}

describe('WebHid transport (descriptor-verified selection)', () => {
  it('picks the 0xFFFF/64B-feature collection, not the input-only vendor one', () => {
    const dev = new FakeHIDDevice() as unknown as HIDDevice
    const c = pickVendorCollection(dev)!
    expect(c.usage).toBe(0x02)
    expect(c.usagePage).toBe(0xffff)
  })

  it('fromDevice opens the device', async () => {
    const dev = new FakeHIDDevice() as unknown as HIDDevice
    const t = await WebHidTransport.fromDevice(dev)
    expect(t).toBeTruthy()
    expect(dev.opened).toBe(true)
  })

  it('readFeature calls getFeatureReport(0, 64) and strips a 65B ID prefix', async () => {
    const dev = new FakeHIDDevice() as unknown as HIDDevice
    const fake = dev as unknown as FakeHIDDevice
    const t = (await WebHidTransport.fromDevice(dev)) as unknown as {
      readFeature(): Promise<Uint8Array>
    }
    const r = await t.readFeature()
    expect(fake.getIdCalls).toEqual([[0, 64]])
    expect(r.length).toBe(64)
    expect(r[0]).toBe(0x14)
  })

  it('transport interface is interchangeable with mocks', async () => {
    const dev = new FakeHIDDevice() as unknown as HIDDevice
    const t: FeatureTransport = await WebHidTransport.fromDevice(dev)
    await t.sendFeature(new Uint8Array(64).fill(7))
    expect((dev as unknown as FakeHIDDevice).lastSent?.[0]).toBe(7)
    await t.close()
  })
})

describe('readFeature fallback chain', () => {
  it('uses receiveReport when getFeatureReport is absent', async () => {
    const dev = {
      vendorId: 0x38ee, productId: 0x0001, opened: false,
      collections: [{ usagePage: 0xffff, usage: 0x02 }],
      open() { return Promise.resolve() },
      close() {},
      async sendFeatureReport() {},
      async receiveReport() {
        return new DataView(new Uint8Array(64).fill(0x2a).buffer)
      },
    } as unknown as HIDDevice
    const t = await WebHidTransport.fromDevice(dev)
    const r = await (t as unknown as { readFeature(): Promise<Uint8Array> }).readFeature()
    expect(r[0]).toBe(0x2a)
  })
})

describe('WebHidTransport.request chooser behaviour', () => {
  const vendorDev = (vendorId: number, productId: number) => ({
    vendorId, productId, opened: false,
    collections: [{ usagePage: 0xffff, usage: 2, reportIds: [],
      reportInfos: [{ reportId: 0, type: 'feature' as const, reportSize: 64 }] }],
    async open() {}, async close() {}, async sendFeatureReport() {},
  } as unknown as HIDDevice)
  const withHid = async (impl: (opts: unknown) => Promise<HIDDevice[]>, fn: () => Promise<void>) => {
    const nav = globalThis.navigator as Navigator & { hid?: unknown }
    const orig = nav.hid
    ;(nav as { hid?: unknown }).hid = { requestDevice: impl }
    try { await fn() } finally { (nav as { hid?: unknown }).hid = orig }
  }

  it('returns null (no throw) when the chooser is dismissed', async () => {
    await withHid(async () => { throw new DOMException('cancelled', 'NotFoundError') }, async () => {
      await expect(WebHidTransport.request()).resolves.toBeNull()
    })
  })

  it('falls back to an unfiltered pick when the filtered chooser is empty', async () => {
    const seen: unknown[] = []
    await withHid(async (opts) => {
      seen.push(opts)
      return seen.length === 1 ? [] : [vendorDev(0x38ee, 0x0001)]
    }, async () => {
      const t = await WebHidTransport.request()
      expect(t?.device.productId).toBe(0x0001)
    })
    expect(seen[0]).toEqual({ filters: AKKO_FILTERS })
    expect(seen[1]).toEqual({ filters: [] })
  })

  it('returns null when both choosers are empty', async () => {
    await withHid(async () => [], async () => {
      await expect(WebHidTransport.request()).resolves.toBeNull()
    })
  })
})

describe('a board without a cable (2.4 GHz receiver, Bluetooth)', () => {
  const pair = (v: number, p: number) => AKKO_FILTERS.find((f) => f.vendorId === v && f.productId === p)
  const withHid = async (impl: (opts: unknown) => Promise<HIDDevice[]>, fn: () => Promise<void>) => {
    const nav = globalThis.navigator as Navigator & { hid?: unknown }
    const orig = nav.hid
    ;(nav as { hid?: unknown }).hid = { requestDevice: impl }
    try { await fn() } finally { (nav as { hid?: unknown }).hid = orig }
  }

  it('offers the vendor\u2019s radio receiver, not only the wired pair', () => {
    // the official app lists its receivers as their own class with a product id
    // per batch (usagePage 0xFFFF / usage 2 on interface 2), so a receiver other
    // than 0x38ee:0001 must still show up in the chooser
    expect(pair(0x38ee, 0x0000)).toBeTruthy()
    expect(AKKO_FILTERS).toContainEqual({ vendorId: 0x38ee })
    expect(AKKO_FILTERS).toContainEqual({ vendorId: 0x3151 })
    // and it stays a vendor filter: no "pick any HID device" by default
    expect(AKKO_FILTERS.every((f) => f.vendorId !== undefined)).toBe(true)
  })

  it('puts the transport on the interface that can answer, when the receiver hands over several', async () => {
    const plainKeyboard = {
      vendorId: 0x38ee, productId: 0, opened: false,
      collections: [{ usagePage: 0x01, usage: 6, reportIds: [1],
        reportInfos: [{ reportId: 1, type: 'input' as const, reportSize: 16 }] }],
      async open() {}, async close() {}, async sendFeatureReport() {},
    } as unknown as HIDDevice
    const vendorIface = {
      vendorId: 0x38ee, productId: 0, opened: false,
      collections: [{ usagePage: 0xffff, usage: 2, reportIds: [],
        reportInfos: [{ reportId: 0, type: 'feature' as const, reportSize: 64 }] }],
      async open() {}, async close() {}, async sendFeatureReport() {},
    } as unknown as HIDDevice
    await withHid(async () => [plainKeyboard, vendorIface], async () => {
      const t = await WebHidTransport.request()
      expect(pickVendorCollection(t!.device)!.usage).toBe(2)
      expect(t!.device).toBe(vendorIface)
    })
  })

  it('says what a Bluetooth keyboard without the vendor channel means', async () => {
    const bt = {
      vendorId: 0x38ee, productId: 0x0002, opened: false,
      collections: [
        { usagePage: 0x01, usage: 6, reportIds: [1], reportInfos: [] },
        { usagePage: 0x0c, usage: 1, reportIds: [2], reportInfos: [] },
      ],
      async open() {}, async close() {}, async sendFeatureReport() {},
    } as unknown as HIDDevice
    await expect(WebHidTransport.fromDevice(bt)).rejects.toBeInstanceOf(NoVendorCollectionError)
    await expect(WebHidTransport.fromDevice(bt)).rejects.toThrow(/38ee:0002[\s\S]*По Bluetooth[\s\S]*проводом/)
  })
})

describe('bootloader device (0x3151, 0xFF01/usage 1)', () => {
  it('falls back to the 0xFF01/usage-1 collection when no 0xFFFF iface', async () => {
    const dev = {
      vendorId: 0x3151, productId: 0x5024, opened: false,
      collections: [{ usagePage: 0xff01, usage: 1, reportIds: [0],
        reportInfos: [{ reportId: 0, type: 'feature' as const, reportSize: 64 }] }],
      async open() {}, async close() {},
      async sendFeatureReport() {},
      async getFeatureReport() { return new DataView(new Uint8Array(64).fill(0x55).buffer) },
    } as unknown as HIDDevice
    expect(pickVendorCollection(dev)!.usagePage).toBe(0xff01)
    const t = await WebHidTransport.fromDevice(dev)
    expect((t as unknown as { readFeature(): Promise<Uint8Array> })).toBeTruthy()
  })

  it('requestBoot asks with the bootloader filter list', async () => {
    const dev = {
      vendorId: 0x3151, productId: 0x5024, opened: false,
      collections: [{ usagePage: 0xff01, usage: 1 }],
      async open() {}, async close() {}, async sendFeatureReport() {},
    } as unknown as HIDDevice
    const seen: unknown[] = []
    const nav = globalThis.navigator as Navigator & { hid?: unknown }
    const orig = nav.hid
    ;(nav as { hid?: unknown }).hid = { async requestDevice(opts: unknown) { seen.push(opts); return [dev] } }
    try {
      await WebHidTransport.requestBoot()
    } finally { (nav as { hid?: unknown }).hid = orig }
    expect(seen[0]).toEqual({ filters: BOOT_FILTERS })
    expect(BOOT_FILTERS.every((f) => f.vendorId === 0x3151)).toBe(true)
    expect(BOOT_FILTERS.length).toBeGreaterThanOrEqual(10)
  })
})

describe('transport without reportInfos (older Chromium builds)', () => {
  it('falls back to the ID-less vendor collection (usage 0x02)', async () => {
    const dev = {
      vendorId: 0x38ee,
      productId: 0x0001,
      opened: false,
      collections: [
        { usagePage: 0x01, usage: 0x06, reportIds: [1] },
        { usagePage: 0xffff, usage: 0x01, reportIds: [5] },
        { usagePage: 0xffff, usage: 0x02 },
      ],
      open() { return Promise.resolve() },
      async close() {},
      async sendFeatureReport() {},
      async getFeatureReport() {
        const b = new Uint8Array(64).fill(0x14)
        return new DataView(b.buffer)
      },
    } as unknown as HIDDevice
    const t = await WebHidTransport.fromDevice(dev)
    expect(t).toBeTruthy()
    const r = await (t as unknown as { readFeature(): Promise<Uint8Array> }).readFeature()
    expect(r[0]).toBe(0x14)
  })
})

/** An interface that can be handed input reports, the way Chromium does. */
class FakeInputDevice {
  vendorId = 0x38ee
  productId = 0x0001
  opened = false
  openCalls = 0
  collections: unknown[] = []
  private listeners: Array<(e: Event) => void> = []
  async open() {
    this.openCalls++
    this.opened = true
  }
  async close() {
    this.opened = false
  }
  async sendFeatureReport() {}
  addEventListener(_type: string, h: EventListenerOrEventListenerObject) {
    this.listeners.push(h as (e: Event) => void)
  }
  removeEventListener(_type: string, h: EventListenerOrEventListenerObject) {
    this.listeners = this.listeners.filter((l) => l !== (h as (e: Event) => void))
  }
  get listenerCount() {
    return this.listeners.length
  }
  /** deliver an input report and report how many subscribers took it */
  emitReport(reportId: number, bytes: Uint8Array): number {
    const ev = {
      reportId,
      data: new DataView(bytes.buffer.slice(0)),
      device: this,
    } as unknown as Event
    for (const l of [...this.listeners]) l(ev)
    return this.listeners.length
  }
}

describe('input channel map (descriptor-verified)', () => {
  const dev = (collections: unknown[]) =>
    ({ vendorId: 0x38ee, productId: 0x0001, collections } as unknown as HIDDevice)

  it('reads the keyboard collection at usagePage 0x01 / usage 0x06 as press state', () => {
    const board = new FakeHIDDevice() as unknown as HIDDevice
    const ch = inputChannels(board)
    expect(ch.get(1)).toBe('kbd')
    expect(ch.get(5)).toBe('vendor')
    // the feature collection has no input reports: id 0 must not become "vendor",
    // or a boot press report would be swallowed as an analog frame
    expect(ch.has(0)).toBe(false)
  })

  it('accepts a boot keyboard collection (0x01/0x01) and the 0x07 page', () => {
    expect(inputChannels(dev([{ usagePage: 0x01, usage: 0x01, reportIds: [0] }])).get(0)).toBe('kbd')
    expect(inputChannels(dev([{ usagePage: 0x07, usage: 0x01, reportIds: [1] }])).get(1)).toBe('kbd')
    expect(isKeyboardCollection({ usagePage: 0x01, usage: 0x06 } as HIDDeviceCollection)).toBe(true)
  })

  it('leaves consumer, mouse and system-control collections unclaimed', () => {
    const ch = inputChannels(
      dev([
        { usagePage: 0x0c, usage: 0x01, reportIds: [2] }, // consumer control
        { usagePage: 0x01, usage: 0x02, reportIds: [3] }, // mouse
        { usagePage: 0x01, usage: 0x80, reportIds: [4] }, // system control
      ]),
    )
    expect(ch.size).toBe(0)
    expect(isKeyboardCollection({ usagePage: 0x0c, usage: 1 } as HIDDeviceCollection)).toBe(false)
    expect(isKeyboardCollection({ usagePage: 0x01, usage: 0x02 } as HIDDeviceCollection)).toBe(false)
  })
})

describe('presses arrive from the board\'s other interfaces', () => {
  const featureIface = () =>
    ({
      vendorId: 0x38ee,
      productId: 0x0001,
      opened: false,
      collections: [collections.vendorFeature],
      async open() {},
      async close() {},
      async sendFeatureReport() {},
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as HIDDevice

  const withDevices = async (devices: unknown[], fn: () => Promise<void>) => {
    const nav = globalThis.navigator as Navigator & { hid?: unknown }
    const orig = nav.hid
    ;(nav as { hid?: unknown }).hid = {
      getDevices: async () => devices as HIDDevice[],
      requestDevice: async () => [],
    }
    try {
      await fn()
    } finally {
      ;(nav as { hid?: unknown }).hid = orig
    }
  }

  const pressReport = new Uint8Array([0, 0, 0x04, 0, 0, 0, 0, 0]) // boot: 'a'
  const analogReport = new Uint8Array([0x1b, 40, 0, 7, 0, 0])

  it('opens the peer interface and routes its reports by channel', async () => {
    const peer = new FakeInputDevice()
    peer.collections = [collections.keyboard, collections.vendorInput]
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([peer], async () => {
      expect(await t.attachPeers()).toBe(1)
      expect(peer.opened).toBe(true)
      const seen: [number, number, InputChannel][] = []
      const off = t.onKeyboardReport((id, data, kind) => seen.push([id, data.length, kind]))
      expect(peer.listenerCount).toBe(1)
      peer.emitReport(1, new Uint8Array(16))
      peer.emitReport(5, analogReport)
      peer.emitReport(2, new Uint8Array(8)) // consumer: not ours
      off()
      expect(seen.map((s) => s[2])).toEqual(['kbd', 'vendor'])
      expect(seen[1]![1]).toBe(analogReport.length)
      expect(peer.listenerCount).toBe(0)
    })
  })

  it('does not subscribe to an interface that carries no press or analog state', async () => {
    const mute = new FakeInputDevice()
    mute.collections = [{ usagePage: 0x0c, usage: 0x01, reportIds: [2] }]
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([mute], async () => {
      expect(await t.attachPeers()).toBe(0)
      t.onKeyboardReport(() => {})
      expect(mute.listenerCount).toBe(0)
    })
  })

  it('falls back to the known report ids when the interface has no collections', async () => {
    const blind = new FakeInputDevice()
    blind.collections = []
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([blind], async () => {
      expect(await t.attachPeers()).toBe(1)
      const seen: InputChannel[] = []
      t.onKeyboardReport((_id, _d, kind) => seen.push(kind))
      blind.emitReport(0, pressReport)
      blind.emitReport(5, analogReport)
      blind.emitReport(9, new Uint8Array(8)) // unknown: never claimed
      expect(seen).toEqual(['kbd', 'vendor'])
    })
  })

  it('ignores granted interfaces of a different product', async () => {
    const other = new FakeInputDevice()
    other.productId = 0x1234
    other.collections = [collections.keyboard]
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([other], async () => {
      expect(await t.attachPeers()).toBe(0)
      expect(other.opened).toBe(false)
    })
  })

  it('prefers the interface Chromium described over a blind one', async () => {
    const described = new FakeInputDevice()
    described.collections = [collections.keyboard]
    const blind = new FakeInputDevice()
    blind.collections = []
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([blind, described], async () => {
      expect(await t.attachPeers()).toBe(1)
      expect(t.inputDevices()).toContain(described as unknown as HIDDevice)
      expect(t.inputDevices()).not.toContain(blind as unknown as HIDDevice)
      // a blind interface of this board may use ids 0/1/5 for something else,
      // so opening it at all is only worth it when nothing described exists
      expect(blind.opened).toBe(false)
    })
  })

  it('opens a blind interface only when nothing described carries presses', async () => {
    const blind = new FakeInputDevice()
    blind.collections = []
    const mute = new FakeInputDevice()
    mute.collections = [{ usagePage: 0x0c, usage: 0x01, reportIds: [2] }]
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([mute, blind], async () => {
      expect(await t.attachPeers()).toBe(1)
      expect(t.inputDevices()).toContain(blind as unknown as HIDDevice)
      expect(mute.opened).toBe(false)
      const seen: InputChannel[] = []
      t.onKeyboardReport((_id, _d, kind) => seen.push(kind))
      blind.emitReport(1, new Uint8Array(15))
      expect(seen).toEqual(['kbd'])
    })
  })

  it('a peer held by another driver does not break the rest', async () => {
    const busy = new FakeInputDevice()
    busy.collections = [collections.keyboard]
    busy.open = async () => {
      throw new Error('EBUSY')
    }
    const good = new FakeInputDevice()
    good.collections = [collections.vendorInput]
    const t = await WebHidTransport.fromDevice(featureIface())
    await withDevices([busy, good], async () => {
      expect(await t.attachPeers()).toBe(1)
      expect(t.inputDevices().length).toBe(2)
    })
  })
})

describe('choosing without a second prompt', () => {
  const withHid = async (impl: (opts: unknown) => Promise<HIDDevice[]>, fn: () => Promise<void>) => {
    const nav = globalThis.navigator as Navigator & { hid?: unknown }
    const orig = nav.hid
    ;(nav as { hid?: unknown }).hid = { requestDevice: impl, getDevices: async () => [] }
    try { await fn() } finally { (nav as { hid?: unknown }).hid = orig }
  }

  /* A Bluetooth board comes back with a standard keyboard collection and nothing
     else. That is already the answer; a second chooser would just be noise. */
  it('keeps the devices the filtered chooser returned, vendor collection or not', async () => {
    const bt = {
      vendorId: 0x38ee, productId: 0x0002, opened: false,
      collections: [{ usagePage: 0x01, usage: 6, reportIds: [1], reportInfos: [] }],
      async open() {}, async close() {}, async sendFeatureReport() {},
    } as unknown as HIDDevice
    const asks: unknown[] = []
    await withHid(async (opts) => { asks.push(opts); return [bt] }, async () => {
      const devs = await WebHidTransport.chooseDevices()
      expect(devs).toEqual([bt])
    })
    expect(asks).toEqual([{ filters: AKKO_FILTERS }]) // exactly one prompt
  })

  it('asks unfiltered only when the filtered chooser came back empty', async () => {
    const asks: unknown[] = []
    const vendor = {
      vendorId: 0x9999, productId: 0x0001, opened: false,
      collections: [{ usagePage: 0xffff, usage: 2, reportIds: [],
        reportInfos: [{ reportId: 0, type: 'feature' as const, reportSize: 64 }] }],
      async open() {}, async close() {}, async sendFeatureReport() {},
    } as unknown as HIDDevice
    await withHid(async (opts) => { asks.push(opts); return asks.length === 1 ? [] : [vendor] }, async () => {
      const devs = await WebHidTransport.chooseDevices()
      expect(devs).toEqual([vendor])
    })
    expect(asks).toEqual([{ filters: AKKO_FILTERS }, { filters: [] }])
  })

  it('lists only granted interfaces that could carry the protocol', async () => {
    const plain = { vendorId: 0x38ee, productId: 0x0002, collections: [{ usagePage: 0x01, usage: 6, reportIds: [1] }] }
    const vendor = {
      vendorId: 0x38ee, productId: 0x0001,
      collections: [{ usagePage: 0xffff, usage: 2, reportIds: [],
        reportInfos: [{ reportId: 0, type: 'feature' as const, reportSize: 64 }] }],
    }
    const nav = globalThis.navigator as Navigator & { hid?: unknown }
    const orig = nav.hid
    ;(nav as { hid?: unknown }).hid = { getDevices: async () => [plain, vendor], requestDevice: async () => [] }
    try {
      expect(await WebHidTransport.grantedDevices()).toEqual([vendor])
    } finally {
      ;(nav as { hid?: unknown }).hid = orig
    }
  })
})

/** Receiver semantics (38ee:0000, live-verified 2026-12-26 with public/probe.html):
 *  the feature interface answers F7 with link status, routes on F6, and hands
 *  over the buffered board answer only after FC. Reads without the dance get
 *  the request buffer back - the zeros that looked like a dead interface. */
class FakeReceiver {
  vendorId = 0x38ee
  productId = 0x0000
  opened = false
  collections = [collections.vendorFeature]
  sent: Uint8Array[] = []
  canSend = true
  canRead = true
  routed = false
  request?: Uint8Array
  reply = new Uint8Array(64)
  async open() {
    this.opened = true
  }
  async close() {
    this.opened = false
  }
  async sendFeatureReport(_id: number, data: BufferSource) {
    const f = new Uint8Array(data as ArrayBuffer)
    this.sent.push(f)
    if (f[0] === 0xf6 && f[1] === 10) this.routed = true
    else if (f[0] === 0xf7) {
      const s = new Uint8Array(64)
      s[0] = this.canRead ? 1 : 0
      s[1] = 86 // battery
      s[3] = this.canRead ? 0 : 1 // keyboard online
      s[5] = this.canSend ? 1 : 0
      s[6] = 1
      this.reply = s
    } else if (f[0] === 0xfc && this.request) {
      const r = new Uint8Array(64)
      r[0] = this.request[0] ?? 0x8f
      r.set([0xd8, 0x0e], 1) // model_id 3800 - the board's answer, relayed
      this.reply = r
    } else {
      this.request = f
      this.reply = new Uint8Array(64) // the buffer still holds the request
    }
  }
  async getFeatureReport() {
    const withId = new Uint8Array(65)
    withId.set(this.reply, 1)
    return new DataView(withId.buffer)
  }
}

describe('2.4G receiver relay (38ee:0000)', () => {
  const infor = () => {
    const f = new Uint8Array(64)
    f[0] = 0x8f
    f[7] = 0x70
    return f
  }

  it('sendFeature gates on F7 and routes the relay with F6 before the command', async () => {
    const dev = new FakeReceiver()
    const t = await WebHidTransport.fromDevice(dev as unknown as HIDDevice)
    await t.sendFeature(infor())
    expect(dev.sent.map((f) => f[0]!.toString(16))).toEqual(['f7', 'f6', '8f'])
    expect(dev.routed).toBe(true)
  })

  it('readFeature gates on F7, asks with FC, and returns the board answer', async () => {
    const dev = new FakeReceiver()
    const t = await WebHidTransport.fromDevice(dev as unknown as HIDDevice)
    await t.sendFeature(infor())
    const r = await t.readFeature()
    expect(dev.sent.slice(3).map((f) => f[0]!.toString(16))).toEqual(['f7', 'fc'])
    expect(r[0]).toBe(0x8f)
    expect(r[1]).toBe(0xd8) // model 3800, not the echo of our request
  })

  it('a silent relay (keyboard off / another channel) is an error, not a fake bind', async () => {
    const dev = new FakeReceiver()
    dev.canSend = false
    const t = await WebHidTransport.fromDevice(dev as unknown as HIDDevice)
    await expect(t.sendFeature(infor())).rejects.toThrow(/dongle/)
  })
})
