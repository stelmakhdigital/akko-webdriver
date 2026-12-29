import { describe, expect, it } from 'vitest'
import { AkkoClient, REPORT_RATES, type KbOption, type SleepTime } from '../src/protocol/client'
import type { FeatureTransport } from '../src/protocol/transport'

/** Stateful mock: KBOPTION/SLEEP/REPORT round-trips, checksum-insensitive. */
class SysMock implements FeatureTransport {
  sent: Uint8Array[] = []
  opt = [0, 0, 0, 0, 0] // sys, fn, lock, rtstab, wasd (bytes 1..5 of the reply)
  sleep = [120, 120, 780, 780] // seconds at offsets 8/10/12/14
  rateEnum = 0
  async open() {}
  async close() {}
  async sendFeature(d: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(d))
    if (d[0] === 0x09) this.opt = [d[1]!, d[2]!, d[3]!, d[4]!, d[5]!]
    if (d[0] === 0x11)
      this.sleep = [
        d[8]! | (d[9]! << 8),
        d[10]! | (d[11]! << 8),
        d[12]! | (d[13]! << 8),
        d[14]! | (d[15]! << 8),
      ]
    if (d[0] === 0x03) this.rateEnum = d[2]!
  }
  async readFeature(): Promise<Uint8Array> {
    const req = this.sent.at(-1)!
    const out = new Uint8Array(64)
    if (req[0] === 0x89) {
      out[0] = 0x89
      out.set(this.opt, 1)
    }
    if (req[0] === 0x91) {
      out[0] = 0x91
      for (const [i, v] of this.sleep.entries()) {
        out[8 + i * 2] = v & 0xff
        out[9 + i * 2] = v >> 8
      }
    }
    if (req[0] === 0x83) {
      out[0] = 0x83
      out[2] = this.rateEnum
    }
    return out
  }
}

const setup = () => {
  const t = new SysMock()
  return { t, c: new AkkoClient(t) }
}

describe('system settings (KBOPTION / sleep / report rate)', () => {
  it('getKbOption decodes the family byte layout', async () => {
    const { t, c } = setup()
    t.opt = [1, 2, 1, 3, 1] // mac, fnIndex 2, win-lock, rtstab raw 3=75ms, wasd
    const o = await c.getKbOption()
    expect(o).toEqual({ system: 'mac', fnIndex: 2, winLock: true, rtStabMs: 75, wasdSwap: true })
  })

  it('returns undefined for an unknown KBOPTION system byte', async () => {
    const { t, c } = setup()
    t.opt = [255, 0, 0, 0, 0]
    expect((await c.getKbOption()).system).toBeUndefined()
  })

  it('rtStab raw >5 decodes as 0 (official quirk)', async () => {
    const { t, c } = setup()
    t.opt = [0, 0, 0, 9, 0]
    expect((await c.getKbOption()).rtStabMs).toBe(0)
  })

  it('setKbOption writes the official frame and verifies via read-back', async () => {
    const { t, c } = setup()
    const o: KbOption = { system: 'win', fnIndex: 0, winLock: true, rtStabMs: 50, wasdSwap: false }
    await c.setKbOption(o, { settleMs: 1 })
    const f = t.sent.find((x) => x[0] === 0x09)!
    expect([f[2], f[3], f[4], f[5]]).toEqual([0, 1, 2, 0]) // rtstab 50ms -> raw 2
    expect(await c.getKbOption()).toEqual(o)
  })

  it('setKbOption rejects an invalid rtStabMs', async () => {
    const { c } = setup()
    await expect(
      c.setKbOption({ system: 'win', fnIndex: 0, winLock: false, rtStabMs: 30, wasdSwap: false }),
    ).rejects.toThrow(/rtStabMs/)
  })

  it('sleep timers round-trip through u16le at bytes 8..15', async () => {
    const { t, c } = setup()
    const s: SleepTime = { timeBt: 300, time24: 900, deepBt: 1200, deep24: 1800 }
    await c.setSleepTime(s, { settleMs: 1 })
    expect(t.sleep).toEqual([300, 900, 1200, 1800])
    expect(await c.getSleepTime()).toEqual(s)
  })

  it('report rate enum round-trips both directions', async () => {
    const { c } = setup()
    for (const hz of REPORT_RATES) {
      expect(await c.setReportRate(hz, { settleMs: 1 })).toBe(true)
      expect(await c.getReportRate()).toBe(hz)
    }
    await expect(c.setReportRate(1000)).resolves.toBeTruthy()
    await expect(c.setReportRate(4321)).rejects.toThrow(/unsupported/)
  })
})
