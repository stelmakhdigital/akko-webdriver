import { describe, expect, it } from 'vitest'
import { AkkoClient, MagnetParam } from '../src/protocol/client'
import { MagnetismMockTransport } from '../src/device/mock'

/** Demo-mode smoke: the mock answers the whole connect() flow without hardware. */
describe('MagnetismMockTransport demo state', () => {
  const demo = () => {
    const t = new MagnetismMockTransport(128)
    t.setInitial(MagnetParam.Trigger, new Uint16Array(128).fill(400))
    t.setInitial(MagnetParam.RtTrigger, new Uint16Array(128).fill(20))
    return new AkkoClient(t)
  }

  it('answers getInfo with model 3800 / fw 1298', async () => {
    const i = await demo().getInfo()
    expect(i.modelId).toBe(3800)
    expect(i.fwVersion).toBe(1298)
  })

  it('answers profile, LED param, kb option, sleep and report rate', async () => {
    const c = demo()
    expect(await c.getActiveProfile()).toBe(0)
    const light = await c.getLightSetting()
    expect(light?.type).toBe('LightAlwaysOn')
    expect(light?.rgb).toBe(0x00ff00)
    expect(await c.getKbOption()).toMatchObject({ system: 'win', winLock: false, rtStabMs: 0 })
    expect(await c.getSleepTime()).toEqual({ timeBt: 120, time24: 120, deepBt: 780, deep24: 780 })
    expect(await c.getReportRate()).toBe(8000)
  })

  it('light / kb option / sleep / rate writes read back', async () => {
    const c = demo()
    await c.setLightSetting({ type: 'LightMeteor', speed: 2, bright: 3, option: 0, rgb: 0xff0000, dazzle: false })
    expect((await c.getLightSetting())?.type).toBe('LightMeteor')
    await c.setKbOption({ system: 'win', fnIndex: 0, winLock: true, rtStabMs: 50, wasdSwap: false }, { settleMs: 1 })
    expect((await c.getKbOption()).winLock).toBe(true)
    await c.setSleepTime({ timeBt: 300, time24: 300, deepBt: 600, deep24: 600 }, { settleMs: 1 })
    expect((await c.getSleepTime()).time24).toBe(300)
    expect(await c.setReportRate(1000, { settleMs: 1 })).toBe(true)
    expect(await c.getReportRate()).toBe(1000)
  })
})
