import { describe, it, expect } from 'vitest'
import { AKKO_FILTERS, BOOT_FILTERS, pickVendorCollection, WebHidTransport } from '../src/protocol/transport'
import type { FeatureTransport } from '../src/protocol/transport'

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
