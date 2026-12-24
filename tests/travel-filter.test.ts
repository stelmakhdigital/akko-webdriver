// The "differs from factory" group: what counts as configured by hand, and what
// a group reset is allowed to touch.
import { describe, expect, it } from 'vitest'
import { MagnetParam } from '../src/protocol/client'
import {
  factoryRaw,
  factoryResetValues,
  nonFactorySlots,
  TRAVEL_PARAMS,
  type TravelLive,
} from '../src/ui/model'

const N = 128
const fill = (v: number) => new Uint16Array(N).fill(v)

/**
 * A board on factory settings everywhere. 400 / 20 are the wire defaults read
 * off the hardware (research/PROTOCOL.md: trigger=release=400, RT=20), which is
 * what "differs" is measured against.
 */
const factoryBoard = (): TravelLive => ({
  [MagnetParam.Trigger]: fill(400),
  [MagnetParam.Release]: fill(400),
  [MagnetParam.RtTrigger]: fill(20),
  [MagnetParam.RtRelease]: fill(20),
})

describe('factory defaults', () => {
  it('names one per travel parameter', () => {
    expect(factoryRaw(MagnetParam.Trigger)).toBe(400)
    expect(factoryRaw(MagnetParam.Release)).toBe(400)
    expect(factoryRaw(MagnetParam.RtTrigger)).toBe(20)
    expect(factoryRaw(MagnetParam.RtRelease)).toBe(20)
  })

  it('is not the same thing as "nothing configured"', () => {
    // a board that answers 0 was not read; 400 is a value a person can set too
    expect(nonFactorySlots({ [MagnetParam.Trigger]: fill(0) })).toEqual([])
    expect(nonFactorySlots({ [MagnetParam.Trigger]: fill(300) })).toHaveLength(N)
  })
})

describe('group of keys that differ from factory', () => {
  it('is empty on an untouched board', () => {
    expect(nonFactorySlots(factoryBoard())).toEqual([])
  })

  it('catches a key moved on any single parameter', () => {
    const live = factoryBoard()
    live[MagnetParam.RtRelease]![7] = 60
    live[MagnetParam.Trigger]![70] = 150
    live[MagnetParam.Release]![100] = 250
    expect(nonFactorySlots(live)).toEqual([7, 70, 100])
  })

  it('does not call an unread key configured', () => {
    const live = factoryBoard()
    live[MagnetParam.Trigger]!.fill(0) // nothing read back at all
    expect(nonFactorySlots(live)).toEqual([])
  })

  it('does not call an unsupported parameter configured', () => {
    const live: TravelLive = {
      [MagnetParam.Trigger]: fill(400),
      [MagnetParam.Release]: fill(400),
      [MagnetParam.RtTrigger]: new Uint16Array(N),
      [MagnetParam.RtRelease]: new Uint16Array(N),
    }
    // firmware without RT: the arrays answer zero, so the group must stay empty
    expect(nonFactorySlots(live)).toEqual([])
  })

  it('looks only at the parameters the page can write', () => {
    const live = factoryBoard()
    // deadzone and keymode differ, but this page neither shows nor resets them
    live[MagnetParam.Deadzone] = fill(15)
    live[MagnetParam.KeyMode] = fill(2)
    expect(nonFactorySlots(live)).toEqual([])
    // restricting the parameters narrows the group
    live[MagnetParam.Release]![3] = 900
    expect(nonFactorySlots(live, [MagnetParam.Trigger])).toEqual([])
    expect(nonFactorySlots(live, [MagnetParam.Release])).toEqual([3])
  })
})

describe('group reset', () => {
  it('writes only the parameters that actually differ', () => {
    const live = factoryBoard()
    live[MagnetParam.Trigger]![9] = 120
    live[MagnetParam.RtTrigger]![9] = 5
    const changes = factoryResetValues(live, [9])
    expect(changes).toEqual([
      { slot: 9, param: MagnetParam.Trigger, raw: 400 },
      { slot: 9, param: MagnetParam.RtTrigger, raw: 20 },
    ])
  })

  it('leaves an unread parameter alone instead of inventing a default', () => {
    const live = factoryBoard()
    live[MagnetParam.RtRelease]![4] = 0 // never reported by this firmware
    live[MagnetParam.Trigger]![4] = 300
    const changes = factoryResetValues(live, [4])
    expect(changes.map((c) => c.param)).toEqual([MagnetParam.Trigger])
  })

  it('writes nothing for keys already on factory settings', () => {
    const live = factoryBoard()
    expect(factoryResetValues(live, nonFactorySlots(live))).toEqual([])
  })

  it('empties the group when applied', () => {
    const live = factoryBoard()
    live[MagnetParam.Trigger]![1] = 100
    live[MagnetParam.Release]![1] = 300
    live[MagnetParam.RtTrigger]![2] = 7
    expect(nonFactorySlots(live)).toEqual([1, 2])
    for (const c of factoryResetValues(live, nonFactorySlots(live), TRAVEL_PARAMS))
      live[c.param]![c.slot] = c.raw
    expect(nonFactorySlots(live)).toEqual([])
  })
})
