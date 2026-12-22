import { describe, expect, it } from 'vitest'
import {
  KEYMAP,
  changedWritePages,
  clampRaw,
  colorForTravel,
  fmtMm,
  isCustomRt,
} from '../src/ui/model'

describe('keymap.json', () => {
  it('has 87 slots, unique, within 128-slot wire array', () => {
    expect(KEYMAP).toHaveLength(87)
    expect(new Set(KEYMAP.map((k) => k.slot)).size).toBe(87)
    expect(Math.max(...KEYMAP.map((k) => k.slot))).toBeLessThan(128)
  })
  it('matches the hardware-verified anchors', () => {
    const byKey = Object.fromEntries(KEYMAP.map((k) => [k.key, k.slot]))
    expect(byKey.Escape).toBe(0) // slot 0 was round-trip written live
    expect(byKey.KeyQ).toBe(8)
    expect(byKey.Space).toBe(41)
    expect(byKey.VolumeUp).toBe(90)
    expect(byKey.KnobPress).toBe(92)
  })
  it('every physical cap has geometry; knob cells share the knob circle', () => {
    const caps = KEYMAP.filter((k) => k.x !== null)
    expect(caps.length).toBeGreaterThanOrEqual(84) // 82 caps + Fn + knob area
    const knob = KEYMAP.filter((k) => k.knob)
    expect(knob.map((k) => k.key)).toEqual(['VolumeUp', 'VolumeDown', 'KnobPress'])
    expect(new Set(knob.map((k) => `${k.x},${k.y}`)).size).toBe(1)
  })
})

describe('model helpers', () => {
  it('clamps raw to the mm range at the given step multiplier', () => {
    expect(clampRaw(0, 0.1, 3.3, 200)).toBe(20)
    expect(clampRaw(9999, 0.1, 3.3, 200)).toBe(660)
    expect(clampRaw(400, 0.1, 3.3, 200)).toBe(400)
  })
  it('colours short travel hot and long travel cold', () => {
    expect(colorForTravel(20, 20, 660)).toBe('rgb(124,92,255)')
    expect(colorForTravel(660, 20, 660)).toBe('rgb(34,38,58)')
    // clamped outside the range
    expect(colorForTravel(0, 20, 660)).toBe(colorForTravel(20, 20, 660))
  })
  it('marks only non-factory RT values as custom', () => {
    expect(isCustomRt(20)).toBe(false) // factory 0.10 mm
    expect(isCustomRt(0)).toBe(false) // unset
    expect(isCustomRt(40)).toBe(true)
  })
  it('maps changed slots to 28-slot write pages', () => {
    const a = new Uint16Array(128)
    const b = new Uint16Array(128)
    expect(changedWritePages(a, b)).toEqual([])
    b[0] = 1
    b[27] = 1
    b[28] = 1
    b[96] = 1
    expect(changedWritePages(b, a)).toEqual([0, 1, 3])
  })
  it('formats raw as mm with the firmware step multiplier', () => {
    expect(fmtMm(400, 200)).toBe('2.00')
    expect(fmtMm(20, 200)).toBe('0.10')
  })
})
