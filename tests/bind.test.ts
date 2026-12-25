import { describe, expect, it } from 'vitest'
import { bindBoard, type Candidate } from '../src/protocol/bind'
import { NoAnswerError } from '../src/protocol/transport'

/** An interface that takes the request and answers nothing: what the board's
 *  other HID interfaces (and a 2.4 GHz receiver with the keyboard on another
 *  channel) actually do. */
const silent = (productId: number): Candidate & { closed: number; sent: Uint8Array[] } => ({
  device: {
    vendorId: 0x38ee,
    productId,
    collections: [{ usagePage: 0x01, usage: 0x06, reportIds: [1] }],
  } as unknown as HIDDevice,
  closed: 0,
  sent: [],
  async sendFeature(d) { this.sent.push(new Uint8Array(d)) },
  async readFeature() { return new Uint8Array(64) },
  async close() { this.closed++ },
})

/** The command interface: answers GET_INFOR with model 3800 on firmware 1298. */
const alive = (productId: number): Candidate & { closed: number } => ({
  device: {
    vendorId: 0x38ee,
    productId,
    collections: [{ usagePage: 0xffff, usage: 0x02, reportIds: [] }],
  } as unknown as HIDDevice,
  closed: 0,
  async sendFeature() {},
  async readFeature() {
    const r = new Uint8Array(64)
    r[0] = 0x8f
    r[1] = 0xd8
    r[2] = 0x0e
    r[7] = 0x12
    r[8] = 0x05
    return r
  },
  async close() { this.closed++ },
})

describe('picking the interface that answers', () => {
  it('takes the first candidate that answers and leaves the others alone', async () => {
    const bound = await bindBoard([silent(0x0002), alive(0x0001)])
    expect(bound.device.productId).toBe(0x0001)
  })

  /* Permission is not a working channel: the silent handle used to be kept open
     and bound as the transport, which surfaced as "device did not answer 0x8f"
     with the cable plugged in. */
  it('closes a silent interface instead of working on it', async () => {
    const decoy = silent(0x0002)
    await bindBoard([decoy, alive(0x0001)])
    expect(decoy.closed).toBe(1)
    expect(decoy.sent.length).toBeGreaterThan(0) // the probe really was sent there
  })

  it('stops probing once one answers', async () => {
    const third = alive(0x0003)
    await bindBoard([alive(0x0001), third])
    expect(third.closed).toBe(0)
  })

  it('says which interfaces stayed quiet when none answered', async () => {
    await expect(bindBoard([silent(0x0001), silent(0x0000)])).rejects.toBeInstanceOf(NoAnswerError)
    await expect(bindBoard([silent(0x0001), silent(0x0000)])).rejects.toThrow(
      /2 интерфейсах[\s\S]*38ee:0001 \[1:6\/1\][\s\S]*2\.4G/,
    )
  })

  it('writes the probe and the winner into the frame log', async () => {
    const frames: string[] = []
    await bindBoard([silent(0x0002), alive(0x0001)], (e) => frames.push(e.hex))
    expect(frames.filter((f) => f.startsWith('PROBE'))).toEqual([
      'PROBE 38ee:0002 [1:6/1]',
      'PROBE 38ee:0002 [1:6/1] — молчит',
      'PROBE 38ee:0001 [ffff:2/none]',
    ])
    expect(frames.some((f) => f.startsWith('BIND 38ee:0001 [ffff:2/none] — отвечает'))).toBe(true)
  })
})
