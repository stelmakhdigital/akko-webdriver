import { describe, expect, it } from 'vitest'
import { AkkoClient } from '../src/protocol/client'
import { CMD } from '../src/protocol/commands'
import { MockTransport } from '../src/device/mock'
import { capture, hex } from './fixtures'

describe('AkkoClient over recorded device', () => {
  it('getInfo parses model id 3800 from the live capture', async () => {
    const mock = MockTransport.fromHexTable({ [CMD.GET_INFOR]: hex(capture('GET_INFOR')) })
    const info = await new AkkoClient(mock).getInfo()
    expect(info.modelId).toBe(3800) // 5075 V5 HE TMR
    expect(info.fwA).toBe(0x12)
    expect(info.fwB).toBe(0x05)
  })

  it('sends the exact GET_INFOR request frame captured on hardware', async () => {
    const mock = MockTransport.fromHexTable({ [CMD.GET_INFOR]: hex(capture('GET_INFOR')) })
    await new AkkoClient(mock).getInfo()
    expect(hex(mock.sent[0]!.subarray(0, 8))).toBe('8f00000000000070')
  })

  it('retries while device answers an all-zero report', async () => {
    const mock = new MockTransport({
      [CMD.GET_REPORT]: [new Uint8Array(64), new Uint8Array(64), capture('GET_BATTERY')],
    })
    // live capture 83 00 00... -> enum 0 -> 8000 Hz (the board runs at 8k)
    expect(await new AkkoClient(mock).getReportRate()).toBe(8000)
    expect(mock.sent.length).toBe(1) // one request
  })

  it('disarms the travel stream on the way out, without a settle wait', async () => {
    const mock = new MockTransport({})
    const t0 = Date.now()
    await new AkkoClient(mock).releaseKeyMagnetismReport()
    // 'on' and 'off' differ only in d[1]; d[7] is 0xFF - 0x1b
    expect(hex(mock.sent[0]!.subarray(0, 8))).toBe('1b000000000000e4')
    expect(Date.now() - t0).toBeLessThan(100)
  })

  it('throws when the device never answers', async () => {
    const mock = new MockTransport({})
    await expect(new AkkoClient(mock).getInfo()).rejects.toThrow(/did not answer/)
  })
})
