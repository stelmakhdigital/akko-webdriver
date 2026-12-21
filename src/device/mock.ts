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
