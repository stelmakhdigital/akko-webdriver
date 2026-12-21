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
 *  - GET 0xE5 [param,1,page]  -> 64 B: u16le x32 slots, byte off page*64
 *  - SET 0x65 [param,1,page,last] + 56 B at byte off page*56 (u16 per slot)
 *  - unknown commands answer an all-zero report, like the device */
export class MagnetismMockTransport implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  /** storage[param] = flat u16 slot array (byte-addressable view) */
  private mem = new Map<number, Uint8Array>()

  constructor(private slots = 128) {}

  /** seed initial storage values (u16 per param) */
  setInitial(param: number, values: Uint16Array): void {
    const b = new Uint8Array(this.slots * 2)
    for (let i = 0; i < values.length; i++) {
      b[i * 2] = values[i]! & 0xff
      b[i * 2 + 1] = values[i]! >> 8
    }
    this.mem.set(param, b)
  }

  private bytes(param: number): Uint8Array {
    let b = this.mem.get(param)
    if (!b) {
      b = new Uint8Array(this.slots * 2)
      this.mem.set(param, b)
    }
    return b
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
    if (data[0] === 0x65) {
      const param = data[1]!
      const page = data[3]!
      this.bytes(param).set(data.subarray(8, 64), page * 56)
    }
  }

  async readFeature(): Promise<Uint8Array> {
    const req = this.sent.at(-1)!
    const out = new Uint8Array(64)
    if (req[0] === 0xe5) {
      const param = req[1]!
      const page = req[3]!
      out.set(this.bytes(param).subarray(page * 64, page * 64 + 64))
    }
    return out
  }

  async close(): Promise<void> {}
}
