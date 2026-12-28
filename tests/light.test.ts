import { describe, expect, it } from 'vitest'
import {
  LIGHT_DEFAULTS,
  LIGHT_EFFECTS,
  decodeLight,
  decodeLightPic,
  encodeLight,
  encodeLightPic,
  type LightSetting,
} from '../src/protocol/light'
import { AkkoClient, LightPicMismatch } from '../src/protocol/client'
import { CMD, Checksum } from '../src/protocol/commands'
import { MockTransport } from '../src/device/mock'
import { applyChecksum } from '../src/protocol/checksum'
import { capture } from './fixtures'

const hexBytes = (h: string) => {
  const b = new Uint8Array(h.length / 2)
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
  return b
}

describe('light codec (mirror of official get/setLightSetting)', () => {
  it('decodes the live GET_LEDPARAM capture', () => {
    const s = decodeLight(capture('GET_LEDPARAM'))!
    expect(s).toMatchObject({
      type: 'LightAlwaysOn',
      speed: 2, // MAXSPEED(4) - byte2(2)
      bright: 4,
      option: 0,
      dazzle: false,
    })
    // byte4 low nibble = 1 -> COMMONCOLOR[1] (green) overrides the raw RGB
    expect(s.rgb).toBe(0x00ff00)
  })

  it('maps effect index both ways', () => {
    expect(decodeLight(Uint8Array.of(0x87, 5))!.type).toBe('LightRipple')
    expect(encodeLight({ ...LIGHT_DEFAULTS, type: 'LightMeteor' })[1]).toBe(
      LIGHT_EFFECTS.indexOf('LightMeteor'),
    )
  })

  it('encodes pure white as the near-white wire value (0xfafffa)', () => {
    const s: LightSetting = { ...LIGHT_DEFAULTS, rgb: 0xffffff }
    const t = encodeLight(s)
    expect(t[5]).toBe(0xfa)
    expect(t[6]).toBe(0xff)
    expect(t[7]).toBe(0xfa)
  })

  it('dazzle bit round-trips as mode 7 (class i DAZZLE)', () => {
    const t = encodeLight({ ...LIGHT_DEFAULTS, dazzle: true })
    expect(t[4]! & 0x0f).toBe(7)
    expect(decodeLight(t)!.dazzle).toBe(true)
  })

  it('music-follow encodes dazzle as mode 0', () => {
    const t = encodeLight({ ...LIGHT_DEFAULTS, type: 'LightMusicFollow2', dazzle: true, option: 0 })
    expect(t[4]! & 0x0f).toBe(0)
    expect(decodeLight(t)!.dazzle).toBe(true)
  })

  it('normal mode preserves raw rgb (no option-colour override)', () => {
    const t = encodeLight({ ...LIGHT_DEFAULTS, rgb: 0x123456, option: 0 })
    // option nibble 0 with NORMAL mode (8) leaves byte4=0x08 -> mode 8 -> no override
    expect(t[4]).toBe(0x08)
    expect(decodeLight(t)!.rgb).toBe(0x123456)
  })

  it('user picture round-trips per-slot RGB', () => {
    const pic = encodeLightPic(
      [
        { slot: 0, rgb: 0xff0000 },
        { slot: 4, rgb: 0x00ff00 },
      ],
      8,
    )
    expect(pic[0]).toBe(0xff)
    expect(pic[12]).toBe(0x00)
    expect(pic[13]).toBe(0xff)
    const back = decodeLightPic(pic, 8)
    expect(back[0]).toEqual({ slot: 0, rgb: 0xff0000 })
    expect(back[4]).toEqual({ slot: 4, rgb: 0x00ff00 })
  })

  it('client getLightSetting reads the capture through the transport', async () => {
    const mock = new MockTransport({
      [CMD.GET_LEDPARAM]: [capture('GET_LEDPARAM')],
    })
    const s = await new AkkoClient(mock).getLightSetting()
    expect(s?.type).toBe('LightAlwaysOn')
    expect(s?.rgb).toBe(0x00ff00)
  })

  it('client setLightSetting applies BIT8 checksum at byte 8', async () => {
    const mock = new MockTransport()
    await new AkkoClient(mock).setLightSetting(LIGHT_DEFAULTS, { settleMs: 1 })
    const f = mock.sent[0]!
    expect(f[0]).toBe(0x07)
    expect(f[8]).toBe((0xff - (f.subarray(0, 8).reduce((a, b) => a + b, 0) & 0xff)) & 0xff)
    // checksum is at index 8 (BIT8), and byte 7 is data, not checksum
    const asBit7 = applyChecksum(new Uint8Array(f), Checksum.BIT7)
    expect(asBit7[7]).not.toBe(f[7])
  })

  it('decode returns undefined for unknown effect index', () => {
    expect(decodeLight(hexBytes('87ff'))).toBeUndefined()
  })
})

describe('user picture per-key colour (0x8c / 0x0c)', () => {
  const setup = async () => {
    const { MagnetismMockTransport } = await import('../src/device/mock')
    const t = new MagnetismMockTransport(128)
    return { t, c: new AkkoClient(t) }
  }

  it('round-trips a full picture through the transport', async () => {
    const { c } = await setup()
    const pic = new Uint8Array(128 * 3)
    // slot 0 red, slot 4 green, slot 125 blue (page 6 carries 42 B: byte 377 max)
    pic[0] = 0xff
    pic[13] = 0xff
    pic[125 * 3 + 2] = 0xff
    await c.setLightPicBytes(pic, { settleMs: 1 })
    const back = await c.getLightPicBytes()
    expect(back).toEqual(pic)
  })

  it('writes 7 frames with the family header layout + BIT7 checksum', async () => {
    const { c, t } = await setup()
    await c.setLightPicBytes(new Uint8Array(128 * 3), { settleMs: 1 })
    const sets = t.sent.filter((f) => f[0] === 0x0c)
    expect(sets.length).toBe(7)
    for (const [p, f] of sets.entries()) {
      expect(f[1]).toBe(0) // layer
      expect(f[2]).toBe(255)
      expect(f[3]).toBe(p) // page
      expect(f[4]).toBe(p === 6 ? 42 : 56) // size (official quirk: 378 B layout)
      expect(f[5]).toBe(p === 6 ? 1 : 0)
      let sum = 0
      for (let i = 0; i < 7; i++) sum += f[i]!
      expect(f[7]).toBe((0xff - (sum & 0xff)) & 0xff)
    }
    // data begins at byte 8
    expect(sets[0]!.slice(6, 8)).toEqual(new Uint8Array([0, sets[0]![7]!]))
  })

  it('survives reads that answer their own request (WebHID sees this)', async () => {
    const { MagnetismMockTransport } = await import('../src/device/mock')
    const t = new MagnetismMockTransport(128)
    const c = new AkkoClient(t)
    const pic = new Uint8Array(128 * 3)
    pic[0] = 0xff
    pic[3 * 40 + 1] = 0x80
    await c.setLightPicBytes(pic, { settleMs: 1 })
    // a board that has not replaced the feature buffer yet answers the request
    // itself: byte 0 would come back as 0x8c, which hidraw discards and a
    // browser cannot. Two stale pages must not corrupt the picture.
    t.echoReads = 2
    expect(await c.getLightPicBytes()).toEqual(pic)
    expect(t.sent.filter((f) => f[0] === 0x8c).length).toBeGreaterThan(6)
  })

  it('names the matrix slot when the picture does not come back', async () => {
    const { MagnetismMockTransport } = await import('../src/device/mock')
    // the board takes the write and forgets it: only the verify can tell
    class Forgets extends MagnetismMockTransport {
      override async sendFeature(data: Uint8Array): Promise<void> {
        if (data[0] === 0x0c) return
        await super.sendFeature(data)
      }
    }
    const c = new AkkoClient(new Forgets(128))
    const pic = new Uint8Array(128 * 3)
    pic[3 * 7] = 0xff // slot 7
    await expect(c.setLightPicBytes(pic, { settleMs: 1 })).rejects.toThrowError(LightPicMismatch)
    await expect(c.setLightPicBytes(pic, { settleMs: 1 })).rejects.toThrow(/byte 21/)
  })

  it('does not verify the tail the wire cannot write', async () => {
    const { c } = await setup()
    const pic = new Uint8Array(128 * 3)
    pic[378] = 0x40 // beyond the 378 B (126 keys) the official frames carry
    await c.setLightPicBytes(pic, { settleMs: 1 })
    const back = await c.getLightPicBytes()
    expect(back[378]).toBe(0) // the store really does keep its own value there
  })

  it('colours decode to per-slot rgb numbers', () => {
    const pic = new Uint8Array(128 * 3)
    pic[0] = 0x12
    pic[1] = 0x34
    pic[2] = 0x56
    expect(decodeLightPic(pic, 4)[0]).toEqual({ slot: 0, rgb: 0x123456 })
  })

  it('writes only the pages it was asked for', async () => {
    const { c, t } = await setup()
    const pic = new Uint8Array(128 * 3)
    pic[0] = 0x11 // page 0
    pic[5 * 56] = 0x22 // page 5 - not requested
    await c.setLightPicBytes(pic, { settleMs: 1, pages: [0] })
    const sets = t.sent.filter((f) => f[0] === 0x0c)
    expect(sets.map((f) => f[3])).toEqual([0])
    expect((await c.getLightPicBytes())[5 * 56]).toBe(0) // page 5 stayed untouched
  })

  it('a stale base outside the touched page cannot wipe a key', async () => {
    // Field symptom: board all red, fill key A blue, then fill key B from a
    // cache that never learned about A -> A silently reverted to red. A byte
    // that is not written cannot be corrupted: pages that are not touched stay
    // as the board has them, however wrong the caller's buffer is there.
    const { c } = await setup()
    const red = new Uint8Array(128 * 3)
    red.fill(0xff, 0, 378) // whole board red (slot 0 red lives in page 0)
    await c.setLightPicBytes(red, { settleMs: 1 })
    // stale cache (forgot red everywhere), patched at slot 40 only - page 2
    const stale = new Uint8Array(128 * 3)
    stale[40 * 3 + 2] = 0xff
    await c.setLightPicBytes(stale, { settleMs: 1, pages: [2] })
    const back = await c.getLightPicBytes()
    expect(back[0]).toBe(0xff) // slot 0 survived the stale buffer
    expect(back[40 * 3 + 2]).toBe(0xff) // and the new key landed
  })

  it('returns the verified board state, not the caller buffer', async () => {
    const { c } = await setup()
    const red = new Uint8Array(128 * 3)
    red.fill(0xff, 0, 378)
    await c.setLightPicBytes(red, { settleMs: 1 })
    const stale = new Uint8Array(128 * 3)
    stale[40 * 3 + 2] = 0xff
    const back = await c.setLightPicBytes(stale, { settleMs: 1, pages: [2] })
    expect(back[0]).toBe(0xff) // board truth, not the zeros the caller passed
    expect(back[40 * 3 + 2]).toBe(0xff)
  })

  it('two adjacent fills in a row keep both keys', async () => {
    // the exact user flow: red board, paint slot 5 blue, paint slot 6 blue.
    // Each fill writes only its touched pages and keeps the verified read-back
    // as the base for the next one, so the first blue key must still be blue.
    const { c } = await setup()
    const paint = async (pic: Uint8Array, slot: number, rgb: number) => {
      const pages = new Set<number>()
      pic[slot * 3] = (rgb >> 16) & 0xff
      pic[slot * 3 + 1] = (rgb >> 8) & 0xff
      pic[slot * 3 + 2] = rgb & 0xff
      pages.add(Math.floor((slot * 3) / 56))
      pages.add(Math.floor((slot * 3 + 2) / 56))
      return c.setLightPicBytes(pic, { settleMs: 1, pages: [...pages] })
    }
    let pic: Uint8Array = new Uint8Array(128 * 3)
    pic.fill(0xff, 0, 378) // all red
    pic = await paint(pic, 5, 0x0000ff)
    pic = await paint(pic, 6, 0x0000ff) // adjacent - same page 0
    const back = await c.getLightPicBytes()
    expect([...back.slice(5 * 3, 5 * 3 + 3)]).toEqual([0x00, 0x00, 0xff])
    expect([...back.slice(6 * 3, 6 * 3 + 3)]).toEqual([0x00, 0x00, 0xff])
    expect([...back.slice(7 * 3, 7 * 3 + 3)]).toEqual([0xff, 0xff, 0xff]) // a neighbour that was not painted
  })

  it('a slot straddling a page boundary touches both pages', async () => {
    const { c } = await setup()
    const pic = new Uint8Array(128 * 3)
    // slot 18: bytes 54..56 -> page 0 holds 54/55, page 1 holds 56
    const pages = new Set([Math.floor((18 * 3) / 56), Math.floor((18 * 3 + 2) / 56)])
    expect([...pages].sort()).toEqual([0, 1])
    pic[18 * 3] = 0x0f
    pic[18 * 3 + 1] = 0x0e
    pic[18 * 3 + 2] = 0x0d
    await c.setLightPicBytes(pic, { settleMs: 1, pages: [...pages] })
    const back = await c.getLightPicBytes()
    expect([...back.slice(54, 57)]).toEqual([0x0f, 0x0e, 0x0d])
  })
})
