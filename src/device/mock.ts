import type { FeatureTransport } from '../protocol/transport'

/** Replays recorded captures (research/captures/*.hex). One response queue
 *  per command byte; missing entries answer an all-zero report. */
export class MockTransport implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  private responses: Map<number, Uint8Array[]>
  constructor(responses: Record<number, Uint8Array[]> = {}) {
    this.responses = new Map(Object.entries(responses).map(([k, v]) => [Number(k), v]))
  }

  static fromHexTable(table: Record<number, string>): MockTransport {
    const responses: Record<number, Uint8Array[]> = {}
    for (const [cmd, h] of Object.entries(table)) {
      const bytes = new Uint8Array(h.length / 2)
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
      responses[Number(cmd)] = [bytes]
    }
    return new MockTransport(responses)
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
  }
  async readFeature(): Promise<Uint8Array> {
    const cmd = this.sent.at(-1)?.[0] ?? 0
    const q = this.responses.get(cmd)
    return q?.shift() ?? new Uint8Array(64)
  }
  async close(): Promise<void> {}
}

/** Stateful emulator of the Rongyuan magnetism storage, matching the live
 *  5075 V5 TMR behaviour verified on hardware 2025-12-22:
 *  - GET 0xE5 [param,1,page]  -> 64 B raw, byte off page*64
 *  - SET 0x65 [param,1,page,last] + 56 B at byte off page*56 (u16 per slot)
 *  - SET 0x65 [param,0,slot,last,...bytes] single-slot (mode 0, per-key edits)
 *  - param byte width: KEYMODE(7)=1 B/slot, travel/snap/others = u16 (2 B)
 *  - unknown commands answer an all-zero report, like the device */
export class MagnetismMockTransport implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  /** storage[param] = raw byte array, length = slots * width(param) */
  private mem = new Map<number, Uint8Array>()
  /** user picture: RGB per slot (GET 0x8c / SET 0x0c) */
  private pic = new Uint8Array(128 * 3)

  /** KEYMODE is 1 byte per slot; every travel/snap/flag param is u16. */
  private width(param: number): number {
    return param === 7 ? 1 : 2
  }

  constructor(private slots = 128) {}

  /** seed initial storage values (u16 per slot; ignored for 1-byte params) */
  setInitial(param: number, values: Uint16Array): void {
    const b = new Uint8Array(this.slots * this.width(param))
    if (this.width(param) === 2)
      for (let i = 0; i < values.length; i++) {
        b[i * 2] = values[i]! & 0xff
        b[i * 2 + 1] = values[i]! >> 8
      }
    else for (let i = 0; i < values.length; i++) b[i] = values[i]! & 0xff
    this.mem.set(param, b)
  }

  private bytes(param: number): Uint8Array {
    let b = this.mem.get(param)
    if (!b) {
      b = new Uint8Array(this.slots * this.width(param))
      this.mem.set(param, b)
    }
    return b
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
    if (data[0] === 0x0c) {
      // user picture page: [0c,layer,255,page,size,sizeHi] + 56 B at byte page*56
      const page = data[3]!
      const size = data[4]! // 56, or 42 on the last (page 6) frame
      this.pic.set(data.subarray(8, 64).subarray(0, Math.min(size, this.pic.length - page * 56)), page * 56)
      return
    }
    if (data[0] !== 0x65) return
    const param = data[1]!
    const mode = data[2]!
    const store = this.bytes(param)
    if (mode === 1) {
      // full-array page write: 56 B at byte off page*56
      const page = data[3]!
      store.set(data.subarray(8, 64).subarray(0, Math.min(56, store.length - page * 56)), page * 56)
    } else {
      // single-slot write: slot index in byte 3, value bytes from byte 5
      const slot = data[3]!
      const off = slot * this.width(param)
      store.set(data.subarray(5, 5 + this.width(param)), off)
    }
  }

  async readFeature(): Promise<Uint8Array> {
    const req = this.sent.at(-1)!
    const out = new Uint8Array(64)
    if (req[0] === 0xe5) {
      const param = req[1]!
      const page = req[3]!
      out.set(this.bytes(param).subarray(page * 64, Math.min(page * 64 + 64, this.slots * this.width(param))))
    }
    if (req[0] === 0x8c) {
      // picture page: request [8c,layer,255,page]
      const page = req[3]!
      out.set(this.pic.subarray(page * 64, Math.min(page * 64 + 64, this.pic.length)))
    }
    return out
  }

  async close(): Promise<void> {}
}
