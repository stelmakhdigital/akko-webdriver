import { CMD, Checksum, type Cmd } from './commands'
import { applyChecksum } from './checksum'
import type { FeatureTransport } from './transport'

const REPORT_LEN = 64

export class AkkoClient {
  constructor(private t: FeatureTransport) {}

  /** Send a request and read back the reply (retry while the device
   *  answers an all-zero report, like the official driver does). */
  async command(
    cmd: Cmd,
    extra: Uint8Array = new Uint8Array(),
    checksum: Checksum = Checksum.BIT7,
    { tries = 6, delayMs = 60 } = {},
  ): Promise<Uint8Array> {
    const req = new Uint8Array(REPORT_LEN)
    req[0] = cmd
    req.set(extra.subarray(0, Math.min(extra.length, REPORT_LEN - 1)), 1)
    applyChecksum(req, checksum)
    await this.t.sendFeature(req)
    for (let i = 0; i < tries; i++) {
      const r = await this.t.readFeature()
      if (r[0] !== 0) return r
      await new Promise((s) => setTimeout(s, delayMs))
    }
    throw new Error(`device did not answer 0x${cmd.toString(16)}`)
  }

  // --- read-only commands (layout verified against research/captures) ---

  async getInfo(): Promise<{ modelId: number; fwA: number; fwB: number; raw: Uint8Array }> {
    const r = await this.command(CMD.GET_INFOR)
    return {
      modelId: (r[1]! | (r[2]! << 8) | (r[3]! << 16) | (r[4]! << 24)) >>> 0,
      fwA: r[7]!,
      fwB: r[8]!,
      raw: r,
    }
  }

  async getBattery(): Promise<number> {
    return (await this.command(CMD.GET_BATTERY))[1]!
  }

  async getActiveProfile(): Promise<number> {
    return (await this.command(CMD.GET_PROFILE))[1]!
  }

  async getKbOption(): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_KBOPTION)
    return r.subarray(1, 7)
  }

  async getLedParam(): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_LEDPARAM)
    return r.subarray(1, 7)
  }

  async getDebounce(): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_DEBOUNCE)
    return r.subarray(1)
  }

  async getSleepTime(): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_SLEEPTIME)
    return r.subarray(1)
  }

  async getKeyMatrixPage(page: number): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_KEYMATRIX, new Uint8Array([page]))
    return r.subarray(1)
  }

  async getMacroSlot(slot: number): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_MACRO, new Uint8Array([slot]))
    return r
  }
}
