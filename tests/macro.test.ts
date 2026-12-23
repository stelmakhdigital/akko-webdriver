import { describe, expect, it } from 'vitest'
import { decodeMacro, encodeMacro } from '../src/protocol/macro'
import { AkkoClient } from '../src/protocol/client'
import { MagnetismMockTransport } from '../src/device/mock'
import { capture } from './fixtures'

describe('macro codec (family buffToMacroEvents / macroEventToByte)', () => {
  it('decodes the live GET_MACRO capture', () => {
    const m = decodeMacro(capture('GET_MACRO'))
    expect(m.repeatCount).toBe(5)
    expect(m.events).toEqual([
      { type: 'keyboard', action: 'down', value: 4 },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'up', value: 4 },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'down', value: 5 },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'up', value: 5 },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'down', value: 6 },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'up', value: 6 },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'down', value: 0x2c },
      { type: 'delay', value: 30 },
      { type: 'keyboard', action: 'up', value: 0x2c },
      { type: 'delay', value: 30 },
    ])
  })

  it('round-trips keyboard pairs with short and long delays', () => {
    const events = [
      { type: 'keyboard' as const, action: 'down' as const, value: 30 },
      { type: 'delay' as const, value: 30 },
      { type: 'keyboard' as const, action: 'up' as const, value: 30 },
      { type: 'delay' as const, value: 200 },
    ]
    const buf = encodeMacro(events, 2)
    expect(buf[2]).toBe(30)
    expect(buf[3]).toBe(30 | 128) // down, short delay
    expect(buf[5]).toBe(0) // up, long delay: high bit clear
    expect(buf[6]).toBe(200 & 0xff)
    expect(buf[7]).toBe(0)
    expect(decodeMacro(buf)).toEqual({ repeatCount: 2, events })
  })

  it('maps mouse buttons through codes 240..244', () => {
    const events = [
      { type: 'mouse_button' as const, action: 'down' as const, value: 'Left' as const },
      { type: 'delay' as const, value: 10 },
      { type: 'mouse_button' as const, action: 'up' as const, value: 'Left' as const },
      { type: 'delay' as const, value: 0 },
    ]
    const buf = encodeMacro(events, 0)
    expect(buf[2]).toBe(240)
    expect(decodeMacro(buf).events[0]).toEqual({ type: 'mouse_button', action: 'down', value: 'Left' })
  })

  it('decodes mouse_move (delay halved, as in the official decoder)', () => {
    const buf = new Uint8Array(256)
    buf.set([1, 0, 249, 20, 0xf6, 0x03], 0) // repeat 1, move dx=-10 dy=3, byte1=20 -> delay 10
    const m = decodeMacro(buf)
    expect(m.events[0]).toEqual({ type: 'mouse_move', dx: -10, dy: 3 })
    expect(m.events[1]).toEqual({ type: 'delay', value: 10 })
  })

  it('rejects unpaired events and oversize buffers', () => {
    expect(() => encodeMacro([{ type: 'keyboard', action: 'down', value: 4 }], 0)).toThrow(/pairs/)
    const many = Array.from({ length: 300 }, (_, i) =>
      i % 2 === 0
        ? { type: 'keyboard' as const, action: 'down' as const, value: 4 }
        : { type: 'delay' as const, value: 1 },
    )
    expect(() => encodeMacro(many, 0)).toThrow(/256/)
  })
})

describe('macro client over the mock', () => {
  it('setMacro writes 56-byte chunks and getMacro reads them back', async () => {
    const t = new MagnetismMockTransport(128)
    const c = new AkkoClient(t)
    const events = [
      { type: 'keyboard' as const, action: 'down' as const, value: 30 },
      { type: 'delay' as const, value: 30 },
      { type: 'keyboard' as const, action: 'up' as const, value: 30 },
      { type: 'delay' as const, value: 30 },
    ]
    await c.setMacro(3, events, 4, { settleMs: 1 })
    const sets = t.sent.filter((f) => f[0] === 0x0b)
    expect(sets.length).toBe(1)
    expect(sets[0]![1]).toBe(3)
    expect(sets[0]![2]).toBe(0)
    expect(sets[0]![3]).toBe(56)
    expect(sets[0]![4]).toBe(1) // last
    expect(sets[0]![7]).toBe((0xff - ([0x0b, 3, 0, 56, 1].reduce((a, b) => a + b, 0) & 0xff)) & 0xff)
    expect(await c.getMacro(3)).toEqual({ repeatCount: 4, events })
  })

  it('empty slot reads as an empty macro; clearMacro sends one zero chunk', async () => {
    const t = new MagnetismMockTransport(128)
    const c = new AkkoClient(t)
    expect(await c.getMacro(9)).toEqual({ repeatCount: 0, events: [] })
    await c.setMacro(9, [
      { type: 'keyboard', action: 'down', value: 4 },
      { type: 'delay', value: 10 },
    ], 0, { settleMs: 1 })
    await c.clearMacro(9, { settleMs: 1 })
    const last = t.sent.at(-1)!
    expect(last[0]).toBe(0x0b)
    expect(last[4]).toBe(1)
    expect(last.slice(8, 64).every((b) => b === 0)).toBe(true)
    expect((await c.getMacro(9)).events).toEqual([])
  })

  it('0xFF-filled pages (real empty slots) read as an empty macro', async () => {
    const ff = new Uint8Array(64).fill(0xff)
    const wrapped = {
      sendFeature: async () => {},
      readFeature: async () => ff,
    }
    const c = new AkkoClient(wrapped as never)
    expect(await c.getMacro(49)).toEqual({ repeatCount: 0, events: [] })
  })
})
