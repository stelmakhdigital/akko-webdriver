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
