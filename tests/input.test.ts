import { describe, expect, it } from 'vitest'
import { parseHidKeyboardReport } from '../src/protocol/input'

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
