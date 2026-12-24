// The two things a layout review has to answer: does this function live on more
// than one key, and how is this layer different from that one.
import { describe, expect, it } from 'vitest'
import {
  diffMatrices,
  FACTORY_MATRIX,
  findConflicts,
  KNOB_SLOTS,
  quadToBinding,
} from '../src/protocol/keymap'
import { KEYMAP } from '../src/ui/model'

const usageOf = (label: string) => KEYMAP.find((k) => k.label === label)!.usage!
const slotOf = (label: string) => KEYMAP.find((k) => k.label === label)!.slot

/** put a plain key usage on a slot of a copy of the factory matrix */
const bind = (matrix: Uint8Array, slot: number, usage: number) => {
  const m = new Uint8Array(matrix)
  m.set([0, 0, usage & 0xff, 0], slot * 4)
  return m
}

describe('conflict check', () => {
  it('finds nothing on an untouched layer', () => {
    expect(findConflicts(FACTORY_MATRIX)).toEqual([])
  })

  it('reports a function that got a second key', () => {
    const esc = usageOf('Esc')
    const m = bind(FACTORY_MATRIX, slotOf('Tab'), esc)
    const found = findConflicts(m)
    expect(found).toHaveLength(1)
    expect(found[0]!.slots).toEqual([slotOf('Esc'), slotOf('Tab')])
    expect(quadToBinding([0, 0, esc, 0])).toMatchObject({ type: 'key', usage: esc })
  })

  it('lists every key of a group, in deck order', () => {
    const esc = usageOf('Esc')
    let m = FACTORY_MATRIX
    for (const label of ['Tab', 'Caps', 'F1']) m = bind(m, slotOf(label), esc)
    const found = findConflicts(m)
    expect(found).toHaveLength(1)
    expect(found[0]!.slots).toEqual([slotOf('Esc'), slotOf('Tab'), slotOf('Caps'), slotOf('F1')].sort((a, b) => a - b))
  })

  it('does not call the knob a duplicate of the key it mirrors', () => {
    const esc = usageOf('Esc')
    const knob = KNOB_SLOTS[2].slot
    const m = bind(FACTORY_MATRIX, knob, esc)
    expect(findConflicts(m)).toEqual([])
    // asked to look at the knob too, it sees the pair
    expect(findConflicts(m, { exclude: new Set() })[0]!.slots).toEqual([slotOf('Esc'), knob])
  })

  it('ignores switched-off keys, unknown quads and macros used twice', () => {
    let m = FACTORY_MATRIX
    for (const label of ['Tab', 'Caps']) m = bind(m, slotOf(label), 0) // disabled
    m.set([7, 9, 1, 2], slotOf('F2') * 4) // a quad this page cannot decode
    m.set([9, 0, 3, 0], slotOf('F3') * 4) // macro 3 twice...
    m.set([9, 0, 3, 0], slotOf('F4') * 4)
    expect(findConflicts(m)).toEqual([])
    const macros = findConflicts(m, { includeMacros: true })
    expect(macros).toHaveLength(1)
    expect(macros[0]!.slots).toEqual([slotOf('F3'), slotOf('F4')])
  })

  it('counts consumer codes as functions too', () => {
    const mute = [3, 0, 232, 0]
    const m = new Uint8Array(FACTORY_MATRIX)
    m.set(mute, slotOf('F5') * 4) // Mute on one key...
    m.set(mute, slotOf('F6') * 4) // ...and on a second one
    expect(findConflicts(m).some((g) => g.binding.type === 'consumer')).toBe(true)

    // a knob that mirrors a media key does it on purpose
    const knob = KNOB_SLOTS[2].slot
    const m2 = new Uint8Array(FACTORY_MATRIX)
    m2.set(mute, slotOf('F5') * 4)
    m2.set(mute, knob * 4)
    expect(findConflicts(m2)).toEqual([])
    expect(findConflicts(m2, { exclude: new Set() })[0]!.slots).toEqual(
      [slotOf('F5'), knob].sort((a, b) => a - b),
    )
  })

  it('refuses a matrix that is not a matrix', () => {
    expect(() => findConflicts(new Uint8Array(64))).toThrow(/512/)
  })
})

describe('layer comparison', () => {
  it('is empty between two identical layers', () => {
    expect(diffMatrices(FACTORY_MATRIX, new Uint8Array(FACTORY_MATRIX))).toEqual([])
    expect(diffMatrices(FACTORY_MATRIX, FACTORY_MATRIX)).toEqual([])
  })

  it('shows both sides of a moved key', () => {
    const esc = usageOf('Esc')
    const tab = slotOf('Tab')
    const other = bind(FACTORY_MATRIX, tab, esc)
    const diff = diffMatrices(FACTORY_MATRIX, other)
    expect(diff).toHaveLength(1)
    expect(diff[0]).toEqual({
      slot: tab,
      a: { type: 'key', usage: usageOf('Tab') },
      b: { type: 'key', usage: esc },
    })
  })

  it('sees a key that only exists on one layer', () => {
    const slot = slotOf('F6')
    const off = new Uint8Array(FACTORY_MATRIX)
    off.set([0, 0, 0, 0], slot * 4)
    const diff = diffMatrices(FACTORY_MATRIX, off)
    expect(diff).toHaveLength(1)
    expect(diff[0]!.slot).toBe(slot)
    expect(diff[0]!.b).toEqual({ type: 'forbidden' })
  })

  it('checks both matrices', () => {
    expect(() => diffMatrices(FACTORY_MATRIX, new Uint8Array(16))).toThrow(/512/)
  })
})
