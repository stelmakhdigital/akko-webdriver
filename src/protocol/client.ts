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

  async getInfo(): Promise<{ modelId: number; fwA: number; fwB: number; fwVersion: number; raw: Uint8Array }> {
    const r = await this.command(CMD.GET_INFOR)
    return {
      modelId: (r[1]! | (r[2]! << 8) | (r[3]! << 16) | (r[4]! << 24)) >>> 0,
      fwA: r[7]!,
      fwB: r[8]!,
      // official: getUSBVersion() = e[8]<<8|e[7]
      fwVersion: (r[8]! << 8) | r[7]!,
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

  /** Per-key magnetic parameter array (u16, UI-units — see magnetRawToMm).
   *  READ pages carry 32 slots (64 B); read ceil(slots/32) pages. */
  async getMagnetismArray(
    param: MagnetParam,
    pages: number,
  ): Promise<Uint16Array> {
    const out = new Uint16Array(32 * pages)
    for (let p = 0; p < pages; p++) {
      const r = await this.command(CMD.GET_MAGNETISM_BY_ARR, new Uint8Array([param, 1, p]))
      for (let i = 0; i < 32; i++)
        out[p * 32 + i] = r[i * 2]! | (r[i * 2 + 1]! << 8)
    }
    return out
  }

  /** Write one 28-slot chunk (aligned) of a magnetic parameter array.
   *
   *  WRITE addressing is BYTE-based, not slot-page based: each 0x65 report
   *  carries an 8-byte header (cmd,param,1,page,last,0,0,cksum) plus 56 B of
   *  u16 values; byte offset = page*56, so only 28-slot aligned chunks are
   *  addressable. READ pages (64 B / 32 slots) therefore straddle WRITE
   *  pages. Verified live 2025-12-22 (write slot0 -> read back -> restore
   *  matched original snapshot byte-for-byte).
   */
  static readonly SLOTS_PER_WRITE_PAGE = 28

  async setMagnetismChunk(
    param: MagnetParam,
    values: Uint16Array, // exactly 28 slots (last chunk may be shorter)
    startSlot: number, // must be a multiple of 28
    { settleMs = 350 }: { settleMs?: number } = {},
  ): Promise<void> {
    if (startSlot % AkkoClient.SLOTS_PER_WRITE_PAGE !== 0)
      throw new Error(`write must start at a ${AkkoClient.SLOTS_PER_WRITE_PAGE}-slot boundary`)
    if (values.length > AkkoClient.SLOTS_PER_WRITE_PAGE)
      throw new Error('chunk exceeds one write page (28 slots)')
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_MAGNETISM_BY_ARR
    f[1] = param
    f[2] = 1
    f[3] = startSlot / AkkoClient.SLOTS_PER_WRITE_PAGE
    f[4] = 1 // single-report batch: always last
    for (let i = 0; i < values.length; i++) {
      f[8 + i * 2] = values[i]! & 0xff
      f[8 + i * 2 + 1] = values[i]! >> 8
    }
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((s) => setTimeout(s, settleMs))
  }

  /** Diff-write: rewrites only the 28-slot chunks containing changed slots. */
  async setMagnetismSlots(
    param: MagnetParam,
    desired: Uint16Array,
    current: Uint16Array,
    opts?: { settleMs?: number },
  ): Promise<number[]> {
    const SPW = AkkoClient.SLOTS_PER_WRITE_PAGE
    const changed: number[] = []
    const chunks = new Set<number>()
    for (let i = 0; i < desired.length; i++)
      if (desired[i] !== current[i]) {
        changed.push(i)
        chunks.add(Math.floor(i / SPW))
      }
    for (const ch of [...chunks].sort((a, b) => a - b)) {
      const from = ch * SPW
      const len = Math.min(SPW, desired.length - from)
      await this.setMagnetismChunk(
        param,
        desired.slice(from, from + len),
        from,
        opts,
      )
    }
    return changed
  }
}

/** Rongyuan per-key parameter ids (extracted from official web-driver). */
export const MagnetParam = {
  Trigger: 0, // actuation point
  Release: 1,
  RtTrigger: 2, // rapid-trigger down
  RtRelease: 3, // rapid-trigger up
  DynStart: 4,
  MtHold: 5,
  Deadzone: 6,
  KeyMode: 7,
  DynFlag: 8,
  Snap: 9, // MG-Snap / SOCD-ish flags
} as const
export type MagnetParam = (typeof MagnetParam)[keyof typeof MagnetParam]

/** Step multiplier of the official app, keyed by firmware version
 *  (d[7] | d[8]<<8 of GET_INFOR). Raw wire value = UI mm * multiplier,
 *  so the wire unit is 1/multiplier mm. Source: get磁轴行程步进倍数 in
 *  research/akko-cloud-v4/app/dist/js/295b1b1f.js. Live 5075 V5 TMR reports
 *  version 1298 -> 200 -> 0.005 mm steps (round-trip verified 2026-12-22). */
export function magnetStepMultiplier(fwVersion: number): number {
  return fwVersion >= 1280 ? 200 : fwVersion >= 768 ? 100 : 10
}

/** Wire unit for travel params on fwVersion >= 1280: 0.005 mm. */
export const MAGNET_UNIT_MM = 0.005

export const magnetRawToMm = (raw: number, fwVersion: number): number =>
  raw / magnetStepMultiplier(fwVersion)
export const magnetMmToRaw = (mm: number, fwVersion: number): number =>
  Math.round(mm * magnetStepMultiplier(fwVersion))
