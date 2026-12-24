import { describe, expect, it } from 'vitest'
import { parseHidKeyboardReport, parseKeyboardInputReport, parseTravelReport, parseUsageBitmap } from '../src/protocol/input'

describe('parseHidKeyboardReport', () => {
  it('decodes six key slots, dropping zeros and duplicates', () => {
    expect(parseHidKeyboardReport(new Uint8Array([0, 0, 4, 5, 0, 6, 4, 0]))).toEqual([4, 5, 6])
  })
  it('returns [] for empty and short reports', () => {
    expect(parseHidKeyboardReport(new Uint8Array([]))).toEqual([])
    expect(parseHidKeyboardReport(new Uint8Array([0, 0, 4]))).toEqual([])
  })
  it('ignores modifier byte (shift etc. is not a keycode)', () => {
    expect(parseHidKeyboardReport(new Uint8Array([2, 0, 4, 0, 0, 0, 0, 0]))).toEqual([4])
  })
})

describe('parseKeyboardInputReport (both interfaces the board offers)', () => {
  it('reads the boot report and turns the modifier bitmask into usages', () => {
    // left Ctrl + A, left Shift held
    expect(parseKeyboardInputReport(0, new Uint8Array([0x01, 0, 4, 0, 0, 0, 0, 0]))).toEqual([0xe0, 4])
    expect(parseKeyboardInputReport(0, new Uint8Array([0x02, 0, 0, 0, 0, 0, 0, 0]))).toEqual([0xe1])
  })

  it('reads report 1 as a 120-bit usage bitmap instead of six keycodes', () => {
    // bit 4 = usage 4 (A) in byte 0, bit 4 of byte 6 = usage 52 (0x34, Enter numpad area)
    const data = new Uint8Array(15)
    data[0] = 1 << 4
    data[6] = 1 << 4
    expect(parseKeyboardInputReport(1, data)).toEqual([4, 52])
  })

  it('keeps a bitmap press apart from a boot press of the same key', () => {
    const boot = new Uint8Array([0, 0, 8, 0, 0, 0, 0, 0])
    const bitmap = new Uint8Array(15)
    bitmap[1] = 1 << 0 // bit 8 = usage 8 (E)
    expect(parseKeyboardInputReport(0, boot)).toEqual([8])
    expect(parseKeyboardInputReport(1, bitmap)).toEqual([8])
  })

  it('refuses to read any other report id as press state', () => {
    // this is the exact shape of a live-travel frame (31 bytes, id 5): read as a
    // bitmap it invents keys, which is the bug the user watched scroll past
    const travelFrame = new Uint8Array([0x1b, 0xb1, 0x02, 0x25, ...new Array(27).fill(0)])
    expect(parseKeyboardInputReport(5, travelFrame)).toEqual([])
    expect(parseKeyboardInputReport(2, new Uint8Array(15).fill(0xff))).toEqual([])
  })

  it('stops at usage 0x77, the end of the bitmap range', () => {
    const data = new Uint8Array(15).fill(0xff)
    const codes = parseUsageBitmap(data)
    expect(codes[0]).toBe(0)
    expect(codes.at(-1)).toBe(0x77)
    expect(codes).toHaveLength(0x78)
  })
})

describe('parseTravelReport (vendor live magnetism channel)', () => {
  /** captured on hardware: [0x1b][units lo][units hi][slot] then padding */
  const frame = (lo: number, hi: number, slot: number) =>
    new Uint8Array([0x1b, lo, hi, slot, ...new Array(27).fill(0)])

  it('reads 16-bit travel units and divides by the step multiplier', () => {
    // fw >= 1280: multiplier 200, so 400 units = 2.00 mm
    expect(parseTravelReport(frame(0x90, 0x01, 0), 200)!.mm).toBeCloseTo(2.0, 6)
    expect(parseTravelReport(frame(0x00, 0x00, 0), 200)!.mm).toBe(0)
    expect(parseTravelReport(frame(0x00, 0x02, 0), 200)!.mm).toBeCloseTo(2.56, 6)
  })

  it('names the key the travel belongs to (live frames: Esc/F1/3/6 → 0/6/19/37)', () => {
    expect(parseTravelReport(frame(0x00, 0x00, 0), 200)!.slot).toBe(0) // Escape
    expect(parseTravelReport(frame(0x00, 0x00, 6), 200)!.slot).toBe(6) // F1
    expect(parseTravelReport(frame(0x00, 0x00, 19), 200)!.slot).toBe(19) // Digit3
    expect(parseTravelReport(frame(0x00, 0x00, 37), 200)!.slot).toBe(37) // Digit6
  })

  it('reads one byte on the 0.1 mm family, as the official client does', () => {
    expect(parseTravelReport(new Uint8Array([0x1b, 12, 0xff, 9]), 10)!.mm).toBeCloseTo(1.2, 6)
  })

  it('gives up on the slot rather than inventing a key', () => {
    expect(parseTravelReport(new Uint8Array([0x1b, 0x90, 0x01]), 200)!.slot).toBeNull() // too short
    expect(parseTravelReport(frame(0x90, 0x01, 128), 200)!.slot).toBeNull() // off the array
  })

  it('ignores anything that is not the travel channel', () => {
    expect(parseTravelReport(new Uint8Array([0x00, 0x90, 0x01]), 200)).toBeNull()
    expect(parseTravelReport(new Uint8Array([0x1b]), 200)).toBeNull()
    expect(parseTravelReport(new Uint8Array([]), 200)).toBeNull()
  })
})
