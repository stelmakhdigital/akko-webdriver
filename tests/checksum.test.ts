import { describe, expect, it } from 'vitest'
import { applyChecksum, verifyShortChecksum } from '../src/protocol/checksum'
import { Checksum } from '../src/protocol/commands'
import { capture, hex } from './fixtures'

describe('checksum', () => {
  it('BIT7 on GET_INFOR reproduces the captured request byte 0x70', () => {
    const d = new Uint8Array(64)
    d[0] = 0x8f
    applyChecksum(d, Checksum.BIT7)
    expect(d[7]).toBe(0x70) // matches research/PROTOCOL.md live capture
  })

  it('BIT8 fills d[8] = 0xFF - sum(d[0..7])', () => {
    const d = new Uint8Array(64)
    d[0] = 0x87
    d[1] = 0x01
    applyChecksum(d, Checksum.BIT8)
    expect(d[8]).toBe((0xff - 0x88) & 0xff)
  })

  it('NONE leaves buffer untouched', () => {
    const d = new Uint8Array([1, 2, 3])
    const before = hex(d)
    applyChecksum(d, Checksum.NONE)
    expect(hex(d)).toBe(before)
  })

  it('short-checksum responses verify; data-bearing ones are documented as such', () => {
    // verified short-response family
    for (const n of ['GET_REV', 'GET_BATTERY', 'GET_PROFILE', 'GET_DEBOUNCE'])
      expect(verifyShortChecksum(capture(n)), n).toBe(true)
    // LEDPARAM puts data at d[7], so it must NOT verify — the library must
    // only assert checksums on layouts known to carry one.
    expect(verifyShortChecksum(capture('GET_LEDPARAM'))).toBe(false)
  })
})
