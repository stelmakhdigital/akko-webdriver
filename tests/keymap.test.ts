import { describe, expect, it } from 'vitest'
import { bindingLabel, bindingToQuad, decodeKeymap, FACTORY_MATRIX, quadToBinding } from '../src/protocol/keymap'
import { AkkoClient } from '../src/protocol/client'
import { MagnetismMockTransport } from '../src/device/mock'

describe('keymap quads (matrixToConfigs / configToMatrix)', () => {
  it('decodes plain keys, forbidden and macros', () => {
    expect(quadToBinding([0, 0, 41, 0])).toEqual({ type: 'key', usage: 41 })
    expect(quadToBinding([0, 0, 0, 0])).toEqual({ type: 'forbidden' })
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

  it('preserves raw forbidden quads without changing their label', () => {
    for (const quad of [[0, 0, 3, 0], [255, 255, 255, 255]] as Array<[number, number, number, number]>) {
      const binding = quadToBinding(quad)
      expect(binding).toEqual({ type: 'forbidden', rawQuad: quad })
      expect(bindingLabel(binding)).toBe('Отключена')
      expect(bindingToQuad(binding)).toEqual(quad)
    }
    expect(quadToBinding([0, 0, 0, 0])).toEqual({ type: 'forbidden' })
    expect(bindingToQuad({ type: 'forbidden' })).toEqual([0, 0, 0, 0])
  })

  it('only decodes canonical macro quads', () => {
    const macroTypes = ['repeat_times', 'on_off', 'touch_repeat'] as const
    macroTypes.forEach((macroType, q1) => {
      const quad: [number, number, number, number] = [9, q1, 7, 0]
      const binding = quadToBinding(quad)
      expect(binding).toEqual({ type: 'macro', macroType, macroIndex: 7 })
      expect(bindingToQuad(binding)).toEqual(quad)
    })
    for (const quad of [[9, 3, 7, 0], [9, 0, 7, 1]] as Array<[number, number, number, number]>) {
      const binding = quadToBinding(quad)
      expect(binding).toEqual({ type: 'unknown', quad })
      expect(bindingToQuad(binding)).toEqual(quad)
    }
  })

  it('uses the J8 factory matrix anchors', () => {
    expect(FACTORY_MATRIX).toHaveLength(512)
    const anchors: Array<[number, [number, number, number, number]]> = [
      [78, [0, 0, 76, 0]],
      [84, [0, 0, 0, 0]],
      [85, [0, 0, 74, 0]],
      [86, [0, 0, 75, 0]],
      [87, [0, 0, 78, 0]],
      [88, [0, 0, 77, 0]],
      [92, [10, 14, 0, 0]],
      [96, [13, 2, 1, 0]],
      [97, [13, 2, 2, 0]],
    ]
    for (const [slot, quad] of anchors)
      expect(Array.from(FACTORY_MATRIX.subarray(slot * 4, slot * 4 + 4))).toEqual(quad)
  })

  it('keeps raw special quads lossless', () => {
    const quads: Array<[number, number, number, number]> = [
      [10, 14, 0, 0],
      [13, 2, 1, 0],
      [8, 0, 4, 7],
      [14, 0, 9, 0],
    ]
    for (const quad of quads) {
      const binding = quadToBinding(quad)
      expect(binding).toEqual({ type: 'unknown', quad })
      expect(bindingToQuad(binding)).toEqual(quad)
    }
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
