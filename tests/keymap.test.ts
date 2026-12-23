import { describe, expect, it } from 'vitest'
import { bindingToQuad, decodeKeymap, FACTORY_MATRIX, quadToBinding } from '../src/protocol/keymap'
import { AkkoClient } from '../src/protocol/client'
import { MagnetismMockTransport } from '../src/device/mock'

describe('keymap quads (matrixToConfigs / configToMatrix)', () => {
  it('decodes plain keys, forbidden and macros', () => {
    expect(quadToBinding([0, 0, 41, 0])).toEqual({ type: 'key', usage: 41 })
    expect(quadToBinding([0, 0, 0, 0])).toEqual({ type: 'forbidden' })
    expect(quadToBinding([0, 0, 3, 0])).toEqual({ type: 'forbidden' })
    expect(quadToBinding([9, 2, 7, 0])).toEqual({ type: 'macro', macroType: 'touch_repeat', macroIndex: 7 })
    expect(quadToBinding([1, 0, 0, 0])).toEqual({ type: 'unknown', quad: [1, 0, 0, 0] })
    expect(quadToBinding([0, 4, 30, 0])).toEqual({ type: 'unknown', quad: [0, 4, 30, 0] }) // combo with skey: not plain
    expect(quadToBinding([3, 0, 233, 0])).toEqual({ type: 'consumer', usage: 233 }) // knob left: VolumeUp
    expect(quadToBinding([3, 0, 234, 0])).toEqual({ type: 'consumer', usage: 234 })
  })

  it('round-trips bindings', () => {
    for (const b of [
      { type: 'key' as const, usage: 30 },
      { type: 'forbidden' as const },
      { type: 'macro' as const, macroType: 'on_off' as const, macroIndex: 12 },
      { type: 'consumer' as const, usage: 232 },
    ])
      expect(quadToBinding(bindingToQuad(b))).toEqual(b)
  })

  it('diffs against the factory matrix', () => {
    const live = FACTORY_MATRIX.slice()
    live.set([0, 0, 30, 0], 8 * 4) // Q -> Digit1
    live.set([0, 0, 0, 0], 41 * 4) // Space disabled
    expect(decodeKeymap(live)).toEqual([
      { slot: 8, binding: { type: 'key', usage: 30 } },
      { slot: 41, binding: { type: 'forbidden' } },
    ])
    expect(decodeKeymap(FACTORY_MATRIX)).toEqual([])
  })
})

describe('keymap client over the mock', () => {
  it('reads 512 bytes and writes a quad with read-back', async () => {
    const t = new MagnetismMockTransport(128)
    const c = new AkkoClient(t)
    const m = await c.getKeyMatrix(0)
    expect(m.length).toBe(512)
    expect(m.subarray(0, 4)).toEqual(new Uint8Array([0, 0, 41, 0])) // Escape factory
    await c.setKeyMatrixQuad(0, 8, [0, 0, 30, 0], { settleMs: 1 })
    const set = t.sent.filter((f) => f[0] === 0x0a).at(-1)!
    expect(set[1]).toBe(0)
    expect(set[2]).toBe(8)
    expect(set[5]).toBe(1)
    expect(set.subarray(8, 12)).toEqual(new Uint8Array([0, 0, 30, 0]))
    expect(decodeKeymap(await c.getKeyMatrix(0))).toEqual([{ slot: 8, binding: { type: 'key', usage: 30 } }])
  })

  it('layers are independent', async () => {
    const t = new MagnetismMockTransport(128)
    const c = new AkkoClient(t)
    await c.setKeyMatrixQuad(2, 8, [0, 0, 0, 0], { settleMs: 1 })
    expect(decodeKeymap(await c.getKeyMatrix(0))).toEqual([])
    expect(decodeKeymap(await c.getKeyMatrix(2))).toEqual([{ slot: 8, binding: { type: 'forbidden' } }])
  })

  it('getKeyMatrix copies raw pages verbatim (all-zero page stays zero)', async () => {
    const t = new MagnetismMockTransport(128)
    // Real GET 0x8a replies are raw page data with no header/echo, so a
    // page of zeros is data, not a missing reply.
    let zeroPage = false
    const wrapped = {
      sendFeature: (d: Uint8Array) => {
        if (d[3] === 0) { zeroPage = true; return Promise.resolve() } // page 0 answers zeros
        return t.sendFeature(d)
      },
      readFeature: async () => {
        if (zeroPage) { zeroPage = false; return new Uint8Array(64) }
        return t.readFeature()
      },
    }
    const c = new AkkoClient(wrapped as never)
    const m = await c.getKeyMatrix(0)
    expect(m.subarray(0, 64).every((b) => b === 0)).toBe(true)
    expect(m[64]).toBe(0) // page 1 real data starts with slot 16 quad [0,0,29,0]
    expect(m[66]).toBe(29)
  })
})
