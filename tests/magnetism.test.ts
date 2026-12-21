import { describe, expect, it } from 'vitest'
import { AkkoClient, MagnetParam, MAGNET_UNIT_MM } from '../src/protocol/client'
import { CMD } from '../src/protocol/commands'
import { MockTransport } from '../src/device/mock'
import { capture } from './fixtures'

describe('magnetic per-key arrays', () => {
  it('parses TRIGGER page values as u16 (0.005mm units) from live capture', async () => {
    const mock = new MockTransport({
      [CMD.GET_MAGNETISM_BY_ARR]: [capture('MAG_TRIGGER_p0')],
    })
    const arr = await new AkkoClient(mock).getMagnetismArray(MagnetParam.Trigger, 1)
    // factory default actuation 0x0190 = 400 -> 2.00 mm
    expect(arr[0]).toBe(400)
    expect(arr[0]! * MAGNET_UNIT_MM).toBeCloseTo(2.0, 6)
  })

  it('RT default 0x0014 = 20 -> 0.10 mm (the 0.005mm RT spec)', async () => {
    const mock = new MockTransport({
      [CMD.GET_MAGNETISM_BY_ARR]: [capture('MAG_RT_TRIGGER_p0')],
    })
    const arr = await new AkkoClient(mock).getMagnetismArray(MagnetParam.RtTrigger, 1)
    expect(arr[0]! * MAGNET_UNIT_MM).toBeCloseTo(0.1, 6)
  })

  it('concatenates pages in order', async () => {
    const mock = new MockTransport({
      [CMD.GET_MAGNETISM_BY_ARR]: [capture('MAG_SNAP_p0'), capture('MAG_SNAP_p1')],
    })
    const arr = await new AkkoClient(mock).getMagnetismArray(MagnetParam.Snap, 2)
    expect(arr.length).toBe(64)
    expect(arr.every((v) => v === 0xffff)).toBe(true)
  })
})

describe('magnetism WRITE (live-verified wire format, 2025-12-22)', async () => {
  const { MagnetismMockTransport } = await import('../src/device/mock')
  const { AkkoClient, MagnetParam } = await import('../src/protocol/client')

  const seed = new Uint16Array(128).fill(20)
  const setup = () => {
    const t = new MagnetismMockTransport(128)
    t.setInitial(MagnetParam.RtTrigger, seed)
    return { t, c: new AkkoClient(t) }
  }
  const w = { settleMs: 1 }

  it('writes slot0 chunk and reads it back', async () => {
    const { c } = setup()
    const v = new Uint16Array(28).fill(20)
    v[0] = 21
    await c.setMagnetismChunk(MagnetParam.RtTrigger, v, 0, w)
    const now = await c.getMagnetismArray(MagnetParam.RtTrigger, 4)
    expect(now[0]).toBe(21)
    expect(now[1]).toBe(20)
    expect(now[31]).toBe(20)
  })

  it('aligned-chunk rule: unaligned startSlot throws', async () => {
    const { c } = setup()
    await expect(
      c.setMagnetismChunk(MagnetParam.RtTrigger, new Uint16Array(1), 3),
    ).rejects.toThrow('boundary')
  })

  it('diff-write rewrites straddled chunks and restores exact bytes', async () => {
    const { c, t } = setup()
    const before = await c.getMagnetismArray(MagnetParam.RtTrigger, 4)
    const desired = new Uint16Array(before)
    desired[5] = 33
    desired[30] = 44 // straddles chunk 1
    const changed = await c.setMagnetismSlots(MagnetParam.RtTrigger, desired, before, w)
    expect(changed).toEqual([5, 30])
    expect(t.sent.filter((f) => f[0] === 0x65).map((f) => f[3])).toEqual([0, 1])
    const mid = await c.getMagnetismArray(MagnetParam.RtTrigger, 4)
    expect(mid[5]).toBe(33)
    expect(mid[30]).toBe(44)
    await c.setMagnetismSlots(MagnetParam.RtTrigger, before, mid, w)
    expect(await c.getMagnetismArray(MagnetParam.RtTrigger, 4)).toEqual(before)
  })

  it('SET frame matches the official layout byte-for-byte', async () => {
    const { c, t } = setup()
    const v = new Uint16Array(28).fill(20)
    v[0] = 21
    await c.setMagnetismChunk(MagnetParam.RtTrigger, v, 0, w)
    const f = t.sent.find((x) => x[0] === 0x65)!
    expect(f.slice(0, 5)).toEqual(new Uint8Array([0x65, 2, 1, 0, 1]))
    expect(f[8]).toBe(21)
    expect(f[7]).toBe((0xff - (0x65 + 2 + 1 + 0 + 1)) & 0xff)
  })
})
