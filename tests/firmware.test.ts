import { describe, expect, it } from 'vitest'
import {
  buildBootFrame,
  buildStartFrame,
  buildVerifyFrame,
  fwByteSum,
  fwPacketCount,
  fwPayload,
} from '../src/protocol/firmware'
import { AkkoClient } from '../src/protocol/client'
import type { FeatureTransport } from '../src/protocol/transport'

class BootMock implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  private queue: Uint8Array[] = []
  constructor(private verifyOk = true, private startDrops = 0) {}
  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
    if (data[0] === 0xba && data[1] === 0xc0) {
      if (this.startDrops > 0) {
        this.startDrops--
        return // dropped: no answer
      }
      this.queue.push(new Uint8Array(64))
    }
    if (data[0] === 0xba && data[1] === 0xc2) {
      const r = new Uint8Array(64)
      r[4] = this.verifyOk ? 85 : 0
      this.queue.push(r)
    }
  }
  async readFeature(): Promise<Uint8Array> {
    const r = this.queue.shift()
    if (!r) throw new Error('no answer')
    return r
  }
  async close(): Promise<void> {}
}

const makeFile = (payloadLen: number) => {
  const file = new Uint8Array(20480 + payloadLen)
  for (let i = 0; i < file.length; i++) file[i] = (i * 31) & 0xff
  return file
}

describe('firmware frames (kd upgradeFirmware)', () => {
  it('boot frame carries SET_BOOTLOADER + 55 AA 55 AA', () => {
    const f = buildBootFrame()
    expect(f.slice(0, 5)).toEqual(new Uint8Array([0x7f, 85, 170, 85, 170]))
    expect(f[7]).not.toBe(0)
  })

  it('start/verify frames encode counts and sums', () => {
    const s = buildStartFrame(300, 19200)
    expect(s.slice(0, 4)).toEqual(new Uint8Array([0xba, 0xc0, 44, 1]))
    expect(s.slice(4, 7)).toEqual(new Uint8Array([0, 75, 0])) // length low 3 bytes; byte 7 is the BIT7 checksum
    const v = buildVerifyFrame(300, 0x01020304, 19200)
    expect(v.slice(0, 4)).toEqual(new Uint8Array([0xba, 0xc2, 44, 1]))
    expect(v.slice(4, 8)).toEqual(new Uint8Array([4, 3, 2, 1]))
    expect(v.slice(8, 12)).toEqual(new Uint8Array([0, 75, 0, 0]))
  })

  it('payload drops the 20480-byte header; small files rejected', () => {
    expect(fwPayload(makeFile(100)).length).toBe(100)
    expect(() => fwPayload(new Uint8Array(20480))).toThrow(/too small/)
    expect(fwPacketCount(64)).toBe(1)
    expect(fwPacketCount(65)).toBe(2)
    expect(fwByteSum(new Uint8Array([1, 2, 255]))).toBe(258)
  })
})

describe('flashFirmwarePayload over the boot mock', () => {
  it('sends start, raw 64-byte chunks and verify, reports progress', async () => {
    const t = new BootMock()
    const c = new AkkoClient(t)
    const progress: number[] = []
    await c.flashFirmwarePayload(makeFile(130), (d) => progress.push(d), { retryDelayMs: 1 })
    const starts = t.sent.filter((f) => f[0] === 0xba && f[1] === 0xc0)
    expect(starts).toHaveLength(1)
    expect(starts[0]![2]).toBe(3) // ceil(130/64)
    const chunks = t.sent.filter((f) => f[0] !== 0xba)
    expect(chunks).toHaveLength(3)
    expect(chunks[0]!.slice(0, 64)).toEqual(fwPayload(makeFile(130)).slice(0, 64))
    expect(chunks[2]!.subarray(2).every((b) => b === 0)).toBe(true)
    expect(progress.at(-1)).toBe(1)
  })

  it('retries a dropped start frame', async () => {
    const t = new BootMock(true, 2)
    const c = new AkkoClient(t)
    await c.flashFirmwarePayload(makeFile(64), undefined, { retryDelayMs: 1 })
    expect(t.sent.filter((f) => f[0] === 0xba && f[1] === 0xc0)).toHaveLength(3)
  })

  it('throws when the bootloader never accepts the start frame', async () => {
    const t = new BootMock(true, 99)
    const c = new AkkoClient(t)
    await expect(c.flashFirmwarePayload(makeFile(64), undefined, { startRetries: 3, retryDelayMs: 1 })).rejects.toThrow(/did not accept/)
  })

  it('throws when verify fails', async () => {
    const t = new BootMock(false)
    const c = new AkkoClient(t)
    await expect(c.flashFirmwarePayload(makeFile(64), undefined, { retryDelayMs: 1 })).rejects.toThrow(/verify failed/)
  })
})
