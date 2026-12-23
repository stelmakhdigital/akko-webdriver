import { describe, expect, it } from 'vitest'
import { MagnetismMockTransport } from '../src/device/mock'
import { AkkoClient, KeyMode, MagnetParam } from '../src/protocol/client'

const w = { settleMs: 1 }

describe('snap / SOCD pairs (SIMPLE per-slot writes)', () => {
  const setup = () => {
    const t = new MagnetismMockTransport(128)
    return { t, c: new AkkoClient(t) }
  }

  it('empty device has no pairs (keymodes 0, snap 0)', async () => {
    const { c } = setup()
    expect(await c.listSnapPairs()).toEqual([])
    expect((await c.getKeyModes()).length).toBe(128)
  })

  it('setSnapPair writes the official frame sequence and verifies', async () => {
    const { c, t } = setup()
    await c.setSnapPair(8, 9, w) // A=KeyQ B=KeyA slots
    const sets = t.sent.filter((f) => f[0] === 0x65)
    expect(sets.map((f) => [f[1], f[2], f[3], f[4], f[8]] as const)).toEqual([
      [7, 0, 8, 0, KeyMode.Snap],
      [7, 0, 9, 0, KeyMode.Snap],
      [9, 0, 8, 0, 9], // snap[A] = B
      [9, 0, 9, 1, 8], // snap[B] = A, last=1
    ])
    expect(await c.listSnapPairs()).toEqual([{ a: 8, b: 9 }])
  })

  it('fire bit lands in the keymode byte', async () => {
    const { c, t } = setup()
    await c.setSnapPair(0, 80, { fire: true, settleMs: 1 })
    expect(await c.listSnapPairs()).toEqual([{ a: 0, b: 80 }])
    const f = t.sent.find((x) => x[0] === 0x65 && x[1] === 7)!
    expect(f[8]).toBe(KeyMode.Snap | 0x80)
  })

  it('clearSnapPair returns both keys to normal', async () => {
    const { c } = setup()
    await c.setSnapPair(8, 9, w)
    await c.clearSnapPair(8, 9, w)
    expect(await c.listSnapPairs()).toEqual([])
    const modes = await c.getKeyModes()
    expect(modes[8]! & 0x7f).toBe(KeyMode.Normal)
    expect(modes[9]! & 0x7f).toBe(KeyMode.Normal)
  })

  it('travel simple write keeps u16 width (low+high bytes)', async () => {
    const { c, t } = setup()
    await c.setMagnetismSlotSimple(MagnetParam.Trigger, 5, [0x90, 0x01], w) // 400
    const v = await c.getMagnetismArray(MagnetParam.Trigger, 4)
    expect(v[5]).toBe(400)
    const f = t.sent.filter((x) => x[0] === 0x65).at(-1)!
    expect(f.slice(0, 7)).toEqual(new Uint8Array([0x65, 0, 0, 5, 1, 0, 0]))
    expect(f.slice(8, 10)).toEqual(new Uint8Array([0x90, 0x01]))
  })

  it('KEYMODE storage is 1 byte/slot on the wire', async () => {
    const { c, t } = setup()
    await c.setMagnetismSlotSimple(MagnetParam.KeyMode, 100, [KeyMode.Mt], w)
    const km = t.sent.filter((f) => f[0] === 0x65 && f[1] === 7).at(-1)!
    expect(km[3]).toBe(100) // slot index, not byte offset
    const modes = await c.getKeyModes()
    expect(modes[100]).toBe(KeyMode.Mt)
    expect(modes[101]).toBe(0)
  })
})
