import { describe, expect, it } from 'vitest'
import DEFAULT_FN_MATRIX from '../src/device/default-fn-matrix.json'
import DEFAULT_FN_MAC_MATRIX from '../src/device/default-fn-mac-matrix.json'
import { MagnetismMockTransport } from '../src/device/mock'
import { AkkoClient } from '../src/protocol/client'
import { Checksum } from '../src/protocol/commands'
import { applyChecksum } from '../src/protocol/checksum'
import { fnSystemCode, type KeySystem } from '../src/protocol/keymap'
import type { FeatureTransport } from '../src/protocol/transport'

const QUAD: [number, number, number, number] = [0, 0, 30, 0]

function expectedFrame(bytes: readonly number[]): Uint8Array {
  const frame = new Uint8Array(64)
  frame.set(bytes)
  applyChecksum(frame, Checksum.BIT7)
  return frame
}

function quadAt(matrix: Uint8Array, slot: number): number[] {
  return Array.from(matrix.subarray(slot * 4, slot * 4 + 4))
}

/** A raw-page transport whose FN replies are legitimately all zero. */
class ZeroFnTransport implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  reads = 0

  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
  }

  async readFeature(): Promise<Uint8Array> {
    this.reads++
    return new Uint8Array(64)
  }

  async close(): Promise<void> {}
}

describe('FN keymap protocol', () => {
  it('uses the separate FN system mapping', () => {
    expect([fnSystemCode('win'), fnSystemCode('mac'), fnSystemCode('android'), fnSystemCode('ios')])
      .toEqual([0, 1, 2, 3])
  })

  it('sends eight exact raw-page GET_FN frames', async () => {
    const t = new MagnetismMockTransport()
    const c = new AkkoClient(t)
    const matrix = await c.getFnKeyMatrix(1, 'ios')

    expect(matrix).toHaveLength(512)
    const reads = t.sent.filter((frame) => frame[0] === 0x90)
    expect(reads).toHaveLength(8)
    for (let page = 0; page < 8; page++)
      expect(reads[page]).toEqual(expectedFrame([0x90, 3, 1, 255, page]))
  })

  it('sends one exact SET_FN quad frame without a last flag and verifies the same context', async () => {
    const t = new MagnetismMockTransport()
    const c = new AkkoClient(t)
    const quad: [number, number, number, number] = [10, 14, 0, 0]
    await c.setFnKeyMatrixQuad(1, 127, quad, { system: 'android', settleMs: 0 })

    const writes = t.sent.filter((frame) => frame[0] === 0x10)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toEqual(expectedFrame([0x10, 2, 1, 127, 0, 0, 0, 0, ...quad]))
    expect(writes[0]![5]).toBe(0)

    const reads = t.sent.filter((frame) => frame[0] === 0x90).slice(-8)
    expect(reads).toHaveLength(8)
    for (let page = 0; page < 8; page++)
      expect(reads[page]).toEqual(expectedFrame([0x90, 2, 1, 255, page]))
  })

  it('accepts zero pages on the initial read and on read-back', async () => {
    const initial = new ZeroFnTransport()
    const initialMatrix = await new AkkoClient(initial).getFnKeyMatrix(0, 'win')
    expect(initialMatrix).toEqual(new Uint8Array(512))
    expect(initial.reads).toBe(8)
    expect(initial.sent).toHaveLength(8)

    const readBack = new ZeroFnTransport()
    await new AkkoClient(readBack).setFnKeyMatrixQuad(0, 0, [0, 0, 0, 0], {
      system: 'win',
      settleMs: 0,
    })
    expect(readBack.reads).toBe(8)
    expect(readBack.sent.filter((frame) => frame[0] === 0x90)).toHaveLength(8)
  })

  it('rejects a failed read-back instead of reporting success', async () => {
    const t = new ZeroFnTransport()
    await expect(
      new AkkoClient(t).setFnKeyMatrixQuad(0, 0, QUAD, { system: 'win', settleMs: 0 }),
    ).rejects.toThrow(/verify failed/)
    expect(t.sent.filter((frame) => frame[0] === 0x90)).toHaveLength(8)
  })

  it('keeps FN storage independent by fnIndex and system and clears it on factory reset', async () => {
    const t = new MagnetismMockTransport()
    const c = new AkkoClient(t)
    const win0 = await c.getFnKeyMatrix(0, 'win')
    const mac0 = await c.getFnKeyMatrix(0, 'mac')
    expect(win0).toEqual(new Uint8Array(DEFAULT_FN_MATRIX))
    expect(mac0).toEqual(new Uint8Array(DEFAULT_FN_MAC_MATRIX))

    await c.setFnKeyMatrixQuad(0, 8, QUAD, { system: 'win', settleMs: 0 })
    await c.setFnKeyMatrixQuad(1, 8, [0, 0, 31, 0], { system: 'mac', settleMs: 0 })

    expect(quadAt(await c.getFnKeyMatrix(0, 'win'), 8)).toEqual(QUAD)
    expect(quadAt(await c.getFnKeyMatrix(0, 'mac'), 8)).toEqual(quadAt(mac0, 8))
    expect(quadAt(await c.getFnKeyMatrix(1, 'win'), 8)).toEqual(quadAt(win0, 8))
    expect(quadAt(await c.getFnKeyMatrix(1, 'mac'), 8)).toEqual([0, 0, 31, 0])

    await c.resetFactory({ settleMs: 0 })
    expect(await c.getFnKeyMatrix(0, 'win')).toEqual(win0)
    expect(await c.getFnKeyMatrix(0, 'mac')).toEqual(mac0)
    expect(await c.getFnKeyMatrix(1, 'mac')).toEqual(new Uint8Array(DEFAULT_FN_MAC_MATRIX))
  })

  it('keeps interleaved normal and FN writes in their own stores', async () => {
    const t = new MagnetismMockTransport()
    const c = new AkkoClient(t)
    await c.setKeyMatrixQuad(0, 8, [0, 0, 30, 0], { settleMs: 0 })
    await c.setFnKeyMatrixQuad(0, 8, [0, 0, 31, 0], { system: 'mac', settleMs: 0 })
    await c.setKeyMatrixQuad(0, 8, [0, 0, 32, 0], { settleMs: 0 })

    expect(quadAt(await c.getKeyMatrix(0), 8)).toEqual([0, 0, 32, 0])
    expect(quadAt(await c.getFnKeyMatrix(0, 'mac'), 8)).toEqual([0, 0, 31, 0])
    expect(quadAt(await c.getFnKeyMatrix(0, 'win'), 8)).toEqual(quadAt(new Uint8Array(DEFAULT_FN_MATRIX), 8))
    expect(t.sent.filter((frame) => frame[0] === 0x0a)).toHaveLength(2)
    expect(t.sent.filter((frame) => frame[0] === 0x10)).toHaveLength(1)
  })

  it('validates fnIndex, slot and the required system before sending', async () => {
    const t = new MagnetismMockTransport()
    const c = new AkkoClient(t)

    for (const fnIndex of [-1, 2, 0.5, Number.NaN]) {
      await expect(c.getFnKeyMatrix(fnIndex, 'win')).rejects.toThrow(/fnIndex/)
      await expect(c.setFnKeyMatrixQuad(fnIndex, 0, QUAD, { system: 'win', settleMs: 0 }))
        .rejects.toThrow(/fnIndex/)
    }
    for (const slot of [-1, 128, 0.5, Number.NaN])
      await expect(c.setFnKeyMatrixQuad(0, slot, QUAD, { system: 'win', settleMs: 0 }))
        .rejects.toThrow(/slot/)

    await expect(c.getFnKeyMatrix(0, 'invalid' as KeySystem)).rejects.toThrow(/system/i)
    await expect(c.setFnKeyMatrixQuad(0, 0, QUAD, { system: undefined as never, settleMs: 0 }))
      .rejects.toThrow(/system/i)
    await expect(c.setFnKeyMatrixQuad(0, 0, QUAD, undefined as never)).rejects.toThrow(/system/i)
    expect(t.sent).toHaveLength(0)
  })
})

describe('KBOPTION system context versus FN context', () => {
  it('uses KBOPTION ios=2/android=3 but FN ios=3/android=2', async () => {
    const cases = [
      { system: 'ios', kbOptionCode: 2, fnCode: 3 },
      { system: 'android', kbOptionCode: 3, fnCode: 2 },
    ] as const

    for (const { system, kbOptionCode, fnCode } of cases) {
      const inner = new MagnetismMockTransport()
      inner.setInitialSystem(system)
      const responses: Uint8Array[] = []
      const transport: FeatureTransport = {
        sendFeature: (data) => inner.sendFeature(data),
        readFeature: async () => {
          const response = await inner.readFeature()
          responses.push(response)
          return response
        },
        close: () => inner.close(),
      }
      const c = new AkkoClient(transport)
      expect((await c.getKbOption()).system).toBe(system)
      expect(responses.at(-1)?.[1]).toBe(kbOptionCode)

      await c.getFnKeyMatrix(0, system)
      const reads = inner.sent.filter((frame) => frame[0] === 0x90)
      expect(reads).toHaveLength(8)
      expect(reads.every((frame) => frame[1] === fnCode)).toBe(true)
    }
  })

  it('preserves a seeded Mac system across unrelated KBOPTION writes', async () => {
    const t = new MagnetismMockTransport()
    t.setInitialSystem('mac')
    const c = new AkkoClient(t)
    expect((await c.getKbOption()).system).toBe('mac')

    await c.setKbOption(
      { system: 'win', fnIndex: 1, winLock: true, rtStabMs: 50, wasdSwap: true },
      { settleMs: 0 },
    )
    expect(await c.getKbOption()).toMatchObject({
      system: 'mac',
      fnIndex: 1,
      winLock: true,
      rtStabMs: 50,
      wasdSwap: true,
    })
    expect(t.sent.find((frame) => frame[0] === 0x09)?.[1]).toBe(0)
  })
})
