import { describe, expect, it } from 'vitest'
import {
  AkkoClient,
  MagnetParam,
  calibrationDoneRaw,
} from '../src/protocol/client'
import { CMD } from '../src/protocol/commands'
import { MagnetismMockTransport, MockTransport } from '../src/device/mock'
import { hex } from './fixtures'

/** Byte-exact writes: the board answers nothing to these, so the frame is all
 *  the evidence there is that we asked for the right thing. */
describe('profile / reset / calibration frames', () => {
  const frame = (cmd: number, b1 = 0) => {
    const f = new Uint8Array(64)
    f[0] = cmd
    f[1] = b1
    return f
  }

  it('setActiveProfile writes [04, index] with the BIT7 checksum', async () => {
    const mock = new MockTransport({
      [CMD.GET_PROFILE]: [new Uint8Array([0x84, 2])],
    })
    expect(await new AkkoClient(mock).setActiveProfile(2, { settleMs: 1 })).toBe(2)
    expect(hex(mock.sent[0]!.subarray(0, 8))).toBe(hex(frame(0x04, 2)).slice(0, 14) + 'f9')
  })

  it('setActiveProfile refuses a profile the board does not have', async () => {
    const mock = new MockTransport({})
    await expect(new AkkoClient(mock).setActiveProfile(9, { settleMs: 1 })).rejects.toThrow(/out of range/)
    expect(mock.sent.length).toBe(0)
  })

  it('setActiveProfile reports the board disagreeing', async () => {
    const mock = new MockTransport({ [CMD.GET_PROFILE]: [new Uint8Array([0x84, 0])] })
    await expect(new AkkoClient(mock).setActiveProfile(3, { settleMs: 1 })).rejects.toThrow(/board runs 0/)
  })

  it('factory reset is the bare SET_RESERT frame', async () => {
    const mock = new MockTransport({})
    await new AkkoClient(mock).resetFactory({ settleMs: 1 })
    expect(hex(mock.sent[0]!.subarray(0, 8))).toBe('01000000000000fe')
  })

  it('the calibration passes are [1c,on] and [1e,on]', async () => {
    const mock = new MockTransport({})
    const c = new AkkoClient(mock)
    await c.setTravelCalibrationMin(true, { settleMs: 1 })
    await c.setTravelCalibrationMin(false, { settleMs: 1 })
    await c.setTravelCalibrationMax(true, { settleMs: 1 })
    expect(mock.sent.map((f) => hex(f.subarray(0, 8)))).toEqual([
      '1c010000000000e2',
      '1c000000000000e3',
      '1e010000000000e0',
    ])
  })

  it('leaving the page disarms the max pass without waiting', async () => {
    const mock = new MockTransport({})
    const t0 = Date.now()
    await new AkkoClient(mock).releaseTravelCalibration()
    expect(hex(mock.sent[0]!.subarray(0, 8))).toBe('1e000000000000e1')
    expect(Date.now() - t0).toBeLessThan(100)
  })

  it('an RF domain is parsed, and its absence is not an error', async () => {
    const board = new MockTransport({ [CMD.GET_RF_VERSION]: [new Uint8Array([0xc5, 0xf3, 0x04])] })
    expect(await new AkkoClient(board).getRFVersion()).toBe(1267)
    const silent = new MockTransport({})
    expect(await new AkkoClient(silent).getRFVersion()).toBeUndefined()
  })

  it('measured travel is parameter 254 over four pages', async () => {
    const t = new MagnetismMockTransport(128)
    const store = new Uint16Array(128).fill(312)
    t.setInitial(254, store)
    const back = await new AkkoClient(t).getMeasuredTravel()
    expect(back.length).toBe(128)
    expect(back[7]).toBe(312)
  })

  it('the "bottomed out" threshold follows the wire step', () => {
    expect(calibrationDoneRaw(1298)).toBe(300) // 1.50 mm at 0.005 mm steps
    expect(calibrationDoneRaw(768)).toBe(300)
    expect(calibrationDoneRaw(767)).toBe(1) // 0.1 mm steps
  })
})

/** What the emulator does with those frames: it stands in for the board's own
 *  measuring behaviour, which is the only way to build the screen without one. */
describe('MagnetismMockTransport calibration', () => {
  const board = (step?: number) => {
    const t = new MagnetismMockTransport(128)
    if (step !== undefined) t.simulateCalibrationPresses(step)
    return t
  }
  const send = async (t: MagnetismMockTransport, bytes: number[]) =>
    t.sendFeature(new Uint8Array(bytes))

  it('arms empty, measures a few keys per read, and stops when told', async () => {
    const t = board(4)
    const c = new AkkoClient(t)
    await send(t, [0x1e, 1])
    const first = await c.getMeasuredTravel()
    expect(Array.from(first.slice(0, 4)).every((v) => v >= 300)).toBe(true)
    expect(Array.from(first.slice(4)).every((v) => v === 0)).toBe(true)
    const second = await c.getMeasuredTravel()
    expect(Array.from(second.slice(4, 8)).every((v) => v >= 300)).toBe(true)
    expect(Array.from(second.slice(8)).every((v) => v === 0)).toBe(true)
    await send(t, [0x1e, 0])
    // the recording is off: reading again must not invent new measurements
    expect((await c.getMeasuredTravel()).filter((v) => v === 0).length).toBe(128 - 8)
  })

  it('a fresh pass forgets the previous measurement', async () => {
    const t = board(4)
    const c = new AkkoClient(t)
    await send(t, [0x1e, 1])
    await c.getMeasuredTravel()
    await send(t, [0x1e, 1])
    const after = await c.getMeasuredTravel()
    expect(after.filter((v) => v === 0).length).toBe(128 - 4)
  })

  it('some keys stay below the threshold, so "not bottomed out" is reachable', async () => {
    const t = board(128)
    await send(t, [0x1e, 1])
    const all = await new AkkoClient(t).getMeasuredTravel()
    expect(all[42]).toBe(140)
    expect(all[78]).toBe(140)
    expect(all.filter((v) => v >= 300).length).toBe(126)
  })

  it('without the simulator the board measures nothing on its own', async () => {
    const t = board()
    await send(t, [0x1e, 1])
    expect(Array.from(await new AkkoClient(t).getMeasuredTravel())).toEqual(new Array(128).fill(0))
  })

  it('profile writes and factory reset round-trip', async () => {
    const t = board()
    const c = new AkkoClient(t)
    expect(await c.setActiveProfile(2, { settleMs: 1 })).toBe(2)
    await c.setKbOption({ system: 'mac', fnIndex: 1, winLock: true, rtStabMs: 0, wasdSwap: true }, { settleMs: 1 })
    expect((await c.getKbOption()).winLock).toBe(true)
    await c.resetFactory({ settleMs: 1 })
    expect(await c.getActiveProfile()).toBe(0)
    expect((await c.getKbOption()).winLock).toBe(false)
    expect(Array.from(await c.getMagnetismArray(MagnetParam.Trigger, 4))).toEqual(new Array(128).fill(0))
    expect(Array.from(await c.getLightPicBytes())).toEqual(new Array(128 * 3).fill(0))
  })
})
