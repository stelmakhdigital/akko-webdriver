// Transport for the 64-byte feature-report channel (keyboard iface 2).
// Implementations: WebHidTransport (browser) and MockTransport (tests).
export interface FeatureTransport {
  /** Send a 64-byte feature report (request). */
  sendFeature(data: Uint8Array): Promise<void>
  /** Read a feature report (64 bytes of data, without the ID prefix). */
  readFeature(): Promise<Uint8Array>
  close(): Promise<void>
}

export class WebHidTransport implements FeatureTransport {
  private constructor(private dev: HIDDevice) {}

  /** Ask the browser for the keyboard's vendor collection (iface 2). */
  static async request(): Promise<WebHidTransport> {
    const nav = navigator as Navigator & { hid?: HID }
    if (!nav.hid) throw new Error('WebHID unsupported — use Chrome/Edge')
    const devs = await nav.hid.requestDevice({
      filters: [{ vendorId: 0x38ee, productId: 0x0001 }],
    })
    const dev = devs.find((d) =>
      d.collections.some((c) => c.usagePage === 0xff00),
    )
    if (!dev) throw new Error('vendor collection not found')
    if (!dev.opened) await dev.open()
    return new WebHidTransport(dev)
  }

  private reportId(): number {
    // iface-2 collection has no explicit report IDs → id 0
    return this.dev.collections.find((c) => c.usagePage === 0xff00)
      ?.reportIds?.[0] ?? 0
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    // WebHID prepends nothing when reportId=0; payload is exactly 64 bytes.
    await this.dev.sendFeatureReport(this.reportId(), data as BufferSource)
  }

  async readFeature(): Promise<Uint8Array> {
    const buf = await this.dev.receiveReport()
    if (!buf || buf.byteLength < 64) throw new Error('no feature report')
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + 64))
  }

  async close(): Promise<void> {
    await this.dev.close()
  }
}
