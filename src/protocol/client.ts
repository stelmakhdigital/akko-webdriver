import { CMD, Checksum, type Cmd } from './commands'
import { applyChecksum } from './checksum'
import { decodeLight, encodeLight, type LightSetting } from './light'
import { decodeMacro, encodeMacro, type Macro, type MacroEvent } from './macro'
import { buildBootFrame, buildStartFrame, buildVerifyFrame, fwByteSum, fwPacketCount, fwPayload } from './firmware'
import { MATRIX_PROFILE, fnSystemCode, type KeySystem } from './keymap'
import type { FeatureTransport } from './transport'

const REPORT_LEN = 64

function validateFnIndex(fnIndex: number): void {
  if (!Number.isInteger(fnIndex) || fnIndex < 0 || fnIndex > 1)
    throw new Error(`fnIndex ${fnIndex} out of range 0..1`)
}

function validateFnSlot(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot > 127)
    throw new Error(`slot ${slot} out of range 0..127`)
}

/** parameter 254 is read over the same four 64-byte pages as the travel params */
const MAGNET_CAL_PAGES = 4

/** SET_MAGNETISM_REPOR: arm/disarm the analog travel stream (input report 0x05). */
function magnetismReportFrame(on: boolean): Uint8Array {
  const f = new Uint8Array(REPORT_LEN)
  f[0] = CMD.SET_MAGNETISM_REPOR
  f[1] = on ? 1 : 0
  applyChecksum(f, Checksum.BIT7)
  return f
}

/** USB polling rates supported by the family SET/GET_REPORT enums. */
export const REPORT_RATES = [8000, 4000, 2000, 1000, 500, 250, 125] as const

export interface KbOption {
  system: KeySystem | undefined
  fnIndex: number
  /** Win-key lock (official 防误触开关) */
  winLock: boolean
  /** rapid-trigger stability delay, ms (0 | 25..125) */
  rtStabMs: number
  wasdSwap: boolean
}

export interface SleepTime {
  timeBt: number
  time24: number
  deepBt: number
  deep24: number
}

/** Bytes of the user picture the wire can actually change: the official app
 *  sends 7 pages of 56 B with the last one cut at 42 (378 B = 126 keys), so the
 *  tail of the 128*3 store is never written and must not be verified. */
const PICTURE_BYTES = 378

/** How many leading bytes decide "this answer is really our own request".
 *  The header (cmd + params) plus the BIT7 checksum at byte 7: a real payload
 *  would have to reproduce all of it to be mistaken for an echo. */
const ECHO_SIGNATURE = 8

/** True when the answer is the request coming back untouched. The board answers
 *  into the same 64-byte feature buffer the request was written to, so a read
 *  that lands before the device has replaced it returns our own frame. The
 *  hidraw path hides this with a discard read (see scripts/live-write-check.py
 *  `command`); WebHID has no such step, so the caller has to notice it. */
function isRequestEcho(r: Uint8Array, req: Uint8Array): boolean {
  if (r[0] === 0) return false
  for (let i = 0; i < ECHO_SIGNATURE; i++) if (r[i] !== req[i]) return false
  return true
}

/** The user picture went to the board and did not come back the same. It
 *  carries the matrix slot so the UI can name the key instead of a byte index. */
export class LightPicMismatch extends Error {
  readonly slot: number
  constructor(readonly byte: number, readonly got: number, readonly want: number) {
    super(`lightpic verify failed at byte ${byte}: ${got} != ${want}`)
    this.name = 'LightPicMismatch'
    this.slot = Math.floor(byte / 3)
  }
}

export class AkkoClient {
  static readonly REPORT_RATES = REPORT_RATES
  /** device 3800 keeps four profiles (official DB: layer: 4) */
  static readonly PROFILES = 4
  constructor(private t: FeatureTransport) {}

  /** Send a request and read back the reply (retry while the device
   *  answers an all-zero report, like the official driver does). */
  async command(
    cmd: Cmd,
    extra: Uint8Array = new Uint8Array(),
    checksum: Checksum = Checksum.BIT7,
    {
      tries = 6,
      delayMs = 60,
      acceptZero = false,
      echoGuard = false,
    }: { tries?: number; delayMs?: number; acceptZero?: boolean; echoGuard?: boolean } = {},
  ): Promise<Uint8Array> {
    const req = new Uint8Array(REPORT_LEN)
    req[0] = cmd
    req.set(extra.subarray(0, Math.min(extra.length, REPORT_LEN - 1)), 1)
    applyChecksum(req, checksum)
    await this.t.sendFeature(req)
    let echoes = 0
    for (let i = 0; i < tries; i++) {
      const r = await this.t.readFeature()
      if (echoGuard && isRequestEcho(r, req)) {
        // still our own frame: ask again, the device needs another round to
        // replace the feature buffer with the real answer
        echoes++
        await this.t.sendFeature(req)
        await new Promise((s) => setTimeout(s, delayMs))
        continue
      }
      if (acceptZero || r[0] !== 0) return r
      await new Promise((s) => setTimeout(s, delayMs))
    }
    if (echoes)
      throw new Error(
        `device answers 0x${cmd.toString(16)} only with our own request (${echoes} stale reads)`,
      )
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

  /** 2.4 GHz domain firmware (0xC5: e[2]<<8|e[1]). The board answers an all-zero
   *  report when it has no RF domain, so a missing version is not a failure. */
  async getRFVersion(): Promise<number | undefined> {
    try {
      const r = await this.command(CMD.GET_RF_VERSION)
      const v = (r[2]! << 8) | r[1]!
      return v === 0 ? undefined : v
    } catch {
      return undefined
    }
  }

  async getActiveProfile(): Promise<number> {
    return (await this.command(CMD.GET_PROFILE))[1]!
  }

  /** Switch the profile the board runs (0x04 [index]); the board answers nothing
   *  to the write, so the read-back of 0x84 is the only proof it took. */
  async setActiveProfile(index: number, { settleMs = 400 }: { settleMs?: number } = {}): Promise<number> {
    if (!Number.isInteger(index) || index < 0 || index > AkkoClient.PROFILES - 1)
      throw new Error(`profile ${index} out of range 0..${AkkoClient.PROFILES - 1}`)
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_PROFILE
    f[1] = index
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((r) => setTimeout(r, settleMs))
    const back = await this.getActiveProfile()
    if (back !== index) throw new Error(`profile verify failed: board runs ${back}, wanted ${index}`)
    return back
  }

  /** Factory reset (SET_RESERT): the board forgets travel, colour, macros and
   *  remaps of its own accord. There is no reply to check — re-read everything. */
  async resetFactory({ settleMs = 2000 }: { settleMs?: number } = {}): Promise<void> {
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_RESERT
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((r) => setTimeout(r, settleMs))
  }

  async getLedParam(): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_LEDPARAM)
    return r.subarray(1, 7)
  }

  /** Full RGB light setting (0x87 -> decode). undefined if device answers junk. */
  async getLightSetting(): Promise<LightSetting | undefined> {
    const r = await this.command(CMD.GET_LEDPARAM)
    return decodeLight(r)
  }

  /** Write the RGB light setting (0x07, checksum BIT8 — unlike most writes). */
  async setLightSetting(s: LightSetting, { settleMs = 400 }: { settleMs?: number } = {}): Promise<void> {
    const f = encodeLight(s)
    applyChecksum(f, Checksum.BIT8)
    await this.t.sendFeature(f)
    await new Promise((r) => setTimeout(r, settleMs))
  }

  /** Per-key colour storage (user picture). Family _getLightPic: request
   *  [8c, layer, 255, page] read over 6 pages of 64 B -> 128*3 RGB bytes.
   *  Every page is read behind the echo guard: this is the read that came back
   *  as its own request in the browser (byte 0 = 0x8c), which made a perfectly
   *  good write look like a corrupt keyboard. */
  async getLightPicBytes(layer = 0, pages = 6): Promise<Uint8Array> {
    const out = new Uint8Array(64 * pages)
    for (let p = 0; p < pages; p++) {
      const r = await this.command(
        CMD.GET_USERPIC,
        new Uint8Array([layer, 255, p]),
        Checksum.BIT7,
        { acceptZero: true, echoGuard: true, delayMs: 80 },
      )
      out.set(r.subarray(0, 64), p * 64)
    }
    return out
  }

  /** Write the user picture (0x0c): family _setLightPic header
   *  [0c, layer, 255, page, size, sizeHi] + 56 B at byte 8, checksum BIT7;
   *  size = 56 except the last page (378-56*6=42, hi=1 — 126-key layout byte
   *  count, sent verbatim by the official app).
   *
   *  `pages` restricts the write to the given byte pages (0..6). Painting a few
   *  keys does not need 126 keys resent from a cache: a byte that is not
   *  written cannot be corrupted by a stale cache or a lagging read-back.
   *  Verification compares the pages we just wrote only — the caller's buffer
   *  may legitimately hold other values elsewhere.
   *
   *  Returns the read-back that passed verification (the full 128*3 store).
   *  That is the only value the caller may keep as the board's state: reading
   *  again right after a successful write is another chance to pull a stale
   *  buffer through the 2.4G relay, and a stale copy is what silently erased
   *  the previously painted key on the next fill. */
  async setLightPicBytes(
    bytes: Uint8Array,
    { layer = 0, settleMs = 60, pages }: { layer?: number; settleMs?: number; pages?: readonly number[] } = {},
  ): Promise<Uint8Array> {
    if (bytes.length !== 128 * 3) throw new Error('user picture must be 128*3 bytes')
    const list = [...(pages ?? [0, 1, 2, 3, 4, 5, 6])].sort((a, b) => a - b)
    for (const p of list)
      if (!Number.isInteger(p) || p < 0 || p > 6) throw new Error(`picture page ${p} out of range 0..6`)
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_USERPIC
    f[1] = layer
    f[2] = 255
    for (const p of list) {
      f[3] = p
      f[4] = p === 6 ? 42 : 56
      f[5] = p === 6 ? 1 : 0
      f.fill(0, 6, REPORT_LEN)
      f.set(bytes.subarray(p * 56, p * 56 + 56), 8)
      applyChecksum(f, Checksum.BIT7)
      await this.t.sendFeature(f)
      await new Promise((s) => setTimeout(s, settleMs))
    }
    // the store lands in flash: read it back a few times before blaming the write
    for (let attempt = 0; ; attempt++) {
      await new Promise((s) => setTimeout(s, settleMs))
      const back = await this.getLightPicBytes(layer)
      let first = -1
      for (const p of list) {
        const hi = Math.min(p * 56 + (p === 6 ? 42 : 56), PICTURE_BYTES)
        for (let i = p * 56; i < hi; i++)
          if (back[i] !== bytes[i]) {
            first = i
            break
          }
        if (first >= 0) break
      }
      if (first < 0) return back
      if (attempt === 2) throw new LightPicMismatch(first, back[first]!, bytes[first]!)
    }
  }

  async getDebounce(): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_DEBOUNCE)
    return r.subarray(1)
  }

  // --- system settings (family class t: report rate / KBOPTION / sleep) ---

  /** USB polling rate in Hz (0x83 response byte 2, enum 0..6 = 8k..125). */
  async getReportRate(): Promise<number> {
    const r = await this.command(CMD.GET_REPORT)
    return AkkoClient.REPORT_RATES[r[2]!] ?? 0
  }

  /** Set polling rate (0x03 [0,0,enum]); returns false if the read-back failed
   *  (the device may briefly re-enumerate on rate change — not an error). */
  async setReportRate(hz: number, { settleMs = 300 }: { settleMs?: number } = {}): Promise<boolean> {
    const idx = AkkoClient.REPORT_RATES.indexOf(hz as (typeof AkkoClient.REPORT_RATES)[number])
    if (idx < 0) throw new Error(`unsupported report rate ${hz}`)
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_REPORT
    f[2] = idx
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((s) => setTimeout(s, settleMs))
    try {
      return (await this.getReportRate()) === hz
    } catch {
      return false
    }
  }

  /** Keyboard options (0x89): system layer, Fn row, win-lock, RT stability, WASD swap. */
  async getKbOption(): Promise<KbOption> {
    const r = await this.command(CMD.GET_KBOPTION)
    return {
      system: (['win', 'mac', 'ios', 'android'] as const)[r[1]!] ?? undefined,
      fnIndex: r[2]!,
      winLock: r[3]! !== 0,
      rtStabMs: r[4]! > 5 ? 0 : r[4]! * 25,
      wasdSwap: r[5]! === 1,
    }
  }

  /** Write KBOPTION (0x09 [0,0,fn,lock,rtstab/25,wasd]) then read-back verify. */
  async setKbOption(
    o: KbOption,
    { settleMs = 120 }: { settleMs?: number } = {},
  ): Promise<void> {
    if (o.rtStabMs % 25 !== 0 || o.rtStabMs > 125)
      throw new Error(`rtStabMs must be 0..125 step 25, got ${o.rtStabMs}`)
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_KBOPTION
    f[2] = o.fnIndex
    f[3] = o.winLock ? 1 : 0
    f[4] = o.rtStabMs / 25
    f[5] = o.wasdSwap ? 1 : 0
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((s) => setTimeout(s, settleMs))
    const back = await this.getKbOption()
    if (
      back.fnIndex !== o.fnIndex ||
      back.winLock !== o.winLock ||
      back.rtStabMs !== o.rtStabMs ||
      back.wasdSwap !== o.wasdSwap
    )
      throw new Error(`kboption verify failed: ${JSON.stringify(back)}`)
  }

  /** Sleep timers, seconds (0x91: u16le at bytes 8/10/12/14). */
  async getSleepTime(): Promise<SleepTime> {
    const r = await this.command(CMD.GET_SLEEPTIME)
    const u16 = (i: number) => r[i]! | (r[i + 1]! << 8)
    return { timeBt: u16(8), time24: u16(10), deepBt: u16(12), deep24: u16(14) }
  }

  /** Write sleep timers (0x11, same offsets) then read-back verify. */
  async setSleepTime(
    s: SleepTime,
    { settleMs = 120 }: { settleMs?: number } = {},
  ): Promise<void> {
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_SLEEPTIME
    const put = (i: number, v: number) => {
      f[i] = v & 0xff
      f[i + 1] = v >> 8
    }
    put(8, s.timeBt)
    put(10, s.time24)
    put(12, s.deepBt)
    put(14, s.deep24)
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((r) => setTimeout(r, settleMs))
    const back = await this.getSleepTime()
    if (JSON.stringify(back) !== JSON.stringify(s))
      throw new Error(`sleep verify failed: ${JSON.stringify(back)}`)
  }

  /** Read a whole 512-byte layer matrix: [8a, profile, 255, page, layer]
   *  x8 pages, in MATRIX_PROFILE - the only profile this frame has been
   *  verified against on a live board. The reply is raw page data with no
   *  header/echo (first byte is matrix data, often 0), so acceptZero is
   *  required. */
  async getKeyMatrix(layer: number): Promise<Uint8Array> {
    const out = new Uint8Array(512)
    for (let page = 0; page < 8; page++) {
      const req = new Uint8Array([MATRIX_PROFILE, 255, page, layer])
      const r = await this.command(CMD.GET_KEYMATRIX, req, Checksum.BIT7, { acceptZero: true })
      out.set(r.subarray(0, 64), page * 64)
    }
    return out
  }

  /** Write one slot quad: [0a, layer, slot, 0, 0, last=1, seq=0, 0, q0..q3],
   *  then read the layer back and verify the quad. */
  async setKeyMatrixQuad(layer: number, slot: number, quad: readonly [number, number, number, number], opts: { settleMs?: number } = {}): Promise<void> {
    if (slot < 0 || slot > 127) throw new Error(`slot ${slot} out of range 0..127`)
    const f = new Uint8Array(64)
    f[0] = CMD.SET_KEYMATRIX
    f[1] = layer
    f[2] = slot
    f[5] = 1
    f.set(quad, 8)
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((r) => setTimeout(r, opts.settleMs ?? 30))
    const back = await this.getKeyMatrix(layer)
    const got = back.subarray(slot * 4, slot * 4 + 4)
    if (!quad.every((b, i) => got[i] === b))
      throw new Error(`keymatrix verify failed at slot ${slot}: got [${[...got]}] want [${[...quad]}]`)
  }

  /** Read one of the two J8 FN layers in an explicit system context. Each
   *  reply is raw page data, including a legitimate all-zero page. */
  async getFnKeyMatrix(fnIndex: number, system: KeySystem): Promise<Uint8Array> {
    validateFnIndex(fnIndex)
    const systemCode = fnSystemCode(system)
    const out = new Uint8Array(512)
    for (let page = 0; page < 8; page++) {
      const req = new Uint8Array([systemCode, fnIndex, 255, page])
      const r = await this.command(CMD.GET_FN, req, Checksum.BIT7, { acceptZero: true })
      out.set(r.subarray(0, 64), page * 64)
    }
    return out
  }

  /** Write one FN slot quad in the requested system context, then read that
   *  same context back. There is deliberately no full-matrix SET_FN path. */
  async setFnKeyMatrixQuad(
    fnIndex: number,
    slot: number,
    quad: readonly [number, number, number, number],
    opts: { system: KeySystem; settleMs?: number },
  ): Promise<void> {
    validateFnIndex(fnIndex)
    validateFnSlot(slot)
    if (!opts?.system) throw new Error('system is required for an FN write')
    const system = opts.system
    const systemCode = fnSystemCode(system)
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_FN
    f[1] = systemCode
    f[2] = fnIndex
    f[3] = slot
    // Single-quad SET_FN has no last flag in byte 5.
    f.set(quad, 8)
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((r) => setTimeout(r, opts.settleMs ?? 30))
    const back = await this.getFnKeyMatrix(fnIndex, system)
    const got = back.subarray(slot * 4, slot * 4 + 4)
    if (!quad.every((b, i) => got[i] === b))
      throw new Error(`fnkeymatrix verify failed at slot ${slot}: got [${[...got]}] want [${[...quad]}]`)
  }

  /** Send the SET_BOOTLOADER magic (55 AA 55 AA). The device re-enumerates
   *  in boot mode; reconnect via WebHidTransport.reconnect() afterwards. */
  async enterBootMode(): Promise<void> {
    await this.t.sendFeature(buildBootFrame())
  }

  /** Flash a firmwareFile.bin payload on an already-booted transport:
   *  start frame (retry), raw 64-byte chunks (no checksum), verify frame.
   *  Throws on any failure — an interrupted flash needs a manual recovery. */
  async flashFirmwarePayload(file: Uint8Array, onProgress?: (done: number) => void, opts: { startRetries?: number; retryDelayMs?: number } = {}): Promise<void> {
    const payload = fwPayload(file)
    const count = fwPacketCount(payload.length)
    onProgress?.(0)
    let started = false
    for (let attempt = 0; attempt < (opts.startRetries ?? 10) && !started; attempt++) {
      await this.t.sendFeature(buildStartFrame(count, payload.length))
      const r = await this.t.readFeature().catch(() => null)
      started = r !== null
      if (!started) await new Promise((res) => setTimeout(res, opts.retryDelayMs ?? 1000))
    }
    if (!started) throw new Error('bootloader did not accept the start frame')
    for (let i = 0; i < count; i++) {
      const chunk = new Uint8Array(64)
      chunk.set(payload.subarray(i * 64, Math.min((i + 1) * 64, payload.length)))
      await this.t.sendFeature(chunk)
      onProgress?.((i + 1) / count)
    }
    await this.t.sendFeature(buildVerifyFrame(count, fwByteSum(payload), payload.length))
    const r = await this.t.readFeature().catch(() => null)
    if (!r || r[4] !== 85) throw new Error('bootloader rejected the firmware (verify failed)')
  }

  async getMacroSlot(slot: number): Promise<Uint8Array> {
    const r = await this.command(CMD.GET_MACRO, new Uint8Array([slot]))
    return r
  }

  /** Read a macro slot: 4 pages [8b, slot, page], stop at an all-zero or
   *  all-0xFF page (empty slot on real hardware is 0xFF-filled), then decode. */
  async getMacro(slot: number): Promise<Macro> {
    const pages: Uint8Array[] = []
    for (let p = 0; p < 4; p++) {
      const r = await this.command(CMD.GET_MACRO, new Uint8Array([slot, p]), Checksum.BIT7, { acceptZero: true })
      if (r.every((b) => b === 0) || r.every((b) => b === 0xff)) break
      pages.push(r)
    }
    const flat = new Uint8Array(pages.reduce((a, p) => a + p.length, 0))
    let off = 0
    for (const p of pages) {
      flat.set(p, off)
      off += p.length
    }
    return decodeMacro(flat)
  }

  /** Write a macro: 56-byte chunks [0b, slot, page, 56, last], only chunks
   *  with data (official behaviour). Empty macros are a no-op here — use
   *  clearMacro to erase a slot. */
  async setMacro(
    slot: number,
    events: MacroEvent[],
    repeatCount = 0,
    { settleMs = 60 }: { settleMs?: number } = {},
  ): Promise<void> {
    const buf = encodeMacro(events, repeatCount)
    const chunks: number[] = []
    for (let p = 0; p < 5; p++)
      if (buf.subarray(p * 56, p * 56 + 56).some((b) => b !== 0)) chunks.push(p)
    if (chunks.length === 0) throw new Error('empty macro: use clearMacro to erase a slot')
    for (const [idx, p] of chunks.entries()) {
      const f = new Uint8Array(REPORT_LEN)
      f[0] = CMD.SET_MACRO
      f[1] = slot
      f[2] = p
      f[3] = 56
      f[4] = idx === chunks.length - 1 ? 1 : 0
      f.fill(0, 5, REPORT_LEN)
      f.set(buf.subarray(p * 56, p * 56 + 56), 8)
      applyChecksum(f, Checksum.BIT7)
      await this.t.sendFeature(f)
      await new Promise((s) => setTimeout(s, settleMs))
    }
  }

  /** Erase a slot: one zero chunk (page 0, last=1). Device behaviour on
   *  clear is unverified on hardware — the official app never sends it. */
  async clearMacro(slot: number, { settleMs = 60 }: { settleMs?: number } = {}): Promise<void> {
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_MACRO
    f[1] = slot
    f[2] = 0
    f[3] = 56
    f[4] = 1
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    await new Promise((s) => setTimeout(s, settleMs))
  }

  /** Switch the board's live magnetism channel (SET_MAGNETISM_REPOR, 0x1b).
   *
   *  With it on, the keyboard pushes input report 5 on its vendor interface for
   *  the key being moved, carrying the analog travel of that key. That is what
   *  lets the cutaway descend gradually and only flip to "actuated" when travel
   *  actually passes the configured point, instead of jumping on the digital
   *  report. The official client uses the same switch for its travel test
   *  (磁轴.模拟测试 in research/akko-cloud-v4), and nothing is read back here:
   *  the arrival of report 5 is the only honest proof the channel is live. */
  async setKeyMagnetismReport(on: boolean, { settleMs = 150 }: { settleMs?: number } = {}): Promise<void> {
    await this.t.sendFeature(magnetismReportFrame(on))
    await new Promise((s) => setTimeout(s, settleMs))
  }

  /** Same switch, no settle wait: for the moment the page is going away, where
   *  the board keeps the travel channel armed until it is told to stop. */
  async releaseKeyMagnetismReport(): Promise<void> {
    const send = this.t.sendFeatureFinal ?? this.t.sendFeature
    await send.call(this.t, magnetismReportFrame(false))
  }

  // --- travel calibration (行程校准) ---
  //
  // The official sequence (295b1b1f.js setJiaoZhunKaiGuan) is: min-travel
  // calibration on, wait, min off, then maximum-travel calibration on. From that
  // moment the board records, in parameter 254, the deepest travel it saw on
  // every key, and a plain 0xe5 read is what publishes it. Turning the max pass
  // off is the only thing that stops the recording, so it has to happen even
  // when the page is going away.

  private calFrame(cmd: Cmd, on: boolean): Uint8Array {
    const f = new Uint8Array(REPORT_LEN)
    f[0] = cmd
    f[1] = on ? 1 : 0
    applyChecksum(f, Checksum.BIT7)
    return f
  }

  async setTravelCalibrationMin(on: boolean, { settleMs = 200 }: { settleMs?: number } = {}): Promise<void> {
    await this.t.sendFeature(this.calFrame(CMD.SET_MAGNETISM_CAL, on))
    await new Promise((s) => setTimeout(s, settleMs))
  }

  async setTravelCalibrationMax(on: boolean, { settleMs = 200 }: { settleMs?: number } = {}): Promise<void> {
    await this.t.sendFeature(this.calFrame(CMD.SET_MAGNETISM_CALMAX, on))
    await new Promise((s) => setTimeout(s, settleMs))
  }

  /** Measured travel per slot (parameter 254, u16, 4 pages). Zero means "this
   *  key has not been pressed to the bottom since calibration started". */
  async getMeasuredTravel(): Promise<Uint16Array> {
    return this.getMagnetismArray(MagnetParam.Measured, MAGNET_CAL_PAGES)
  }

  /** Un-arms the recording without waiting: the board would otherwise keep
   *  measuring after the page is gone. */
  async releaseTravelCalibration(): Promise<void> {
    const send = this.t.sendFeatureFinal ?? this.t.sendFeature
    await send.call(this.t, this.calFrame(CMD.SET_MAGNETISM_CALMAX, false))
  }

  /** Per-key magnetic parameter array (u16, UI-units — see magnetRawToMm).
   *  READ pages carry 32 slots (64 B); read ceil(slots/32) pages. */
  async getMagnetismArray(
    param: MagnetParam,
    pages: number,
  ): Promise<Uint16Array> {
    const out = new Uint16Array(32 * pages)
    for (let p = 0; p < pages; p++) {
      // all-zero pages are legitimate storage (empty slots), not a missing reply
      const r = await this.command(CMD.GET_MAGNETISM_BY_ARR, new Uint8Array([param, 1, p]), Checksum.BIT7, { acceptZero: true })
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
    // KEYMODE (7) is stored 1 byte/slot; every other param is u16le.
    // Chunk addressing is byte-based (page*56), so a KEYMODE chunk holds
    // 56 slots, not 28 — callers must keep startSlot on the byte boundary.
    if (param === MagnetParam.KeyMode) {
      for (let i = 0; i < values.length; i++) f[8 + i] = values[i]! & 0xff
    } else {
      for (let i = 0; i < values.length; i++) {
        f[8 + i * 2] = values[i]! & 0xff
        f[8 + i * 2 + 1] = values[i]! >> 8
      }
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

  /** GET pages as raw bytes. KEYMODE (7) stores ONE byte per slot — decode
   *  mode = b & 0x7f, fire = b & 0x80 (official _decodeMagnetismKeyModes). */
  async getMagnetismBytes(param: MagnetParam, pages: number): Promise<Uint8Array> {
    const out = new Uint8Array(64 * pages)
    for (let p = 0; p < pages; p++) {
      const r = await this.command(CMD.GET_MAGNETISM_BY_ARR, new Uint8Array([param, 1, p]), Checksum.BIT7, { acceptZero: true })
      out.set(r.subarray(0, 64), p * 64)
    }
    return out
  }

  /** Per-slot SIMPLE write: 8-byte header [65, param, 0, slot, last, 0, 0,
   *  checksum] + value bytes at offset 8 (verified live 2026-12-23: value
   *  at offset 5 was read as zeros and wiped the slot).
   *
   *  s[2]=0 selects slot mode (s[2]=1 is the full-array page mode above);
   *  value width follows the device: travel params = u16le, KEYMODE = 1 B,
   *  SNAP = 1 B (partner slot <= 127). Official _sendMagnetismInfoSimpleCMD
   *  (295b1b1f.js) — used for all per-key mode/snap edits. */
  async setMagnetismSlotSimple(
    param: MagnetParam,
    slot: number,
    valueBytes: number[],
    { last = true, settleMs = 350 }: { last?: boolean; settleMs?: number } = {},
  ): Promise<void> {
    const f = new Uint8Array(REPORT_LEN)
    f[0] = CMD.SET_MAGNETISM_BY_ARR
    f[1] = param
    f[2] = 0
    f[3] = slot
    f[4] = last ? 1 : 0
    f.set(valueBytes, 8)
    applyChecksum(f, Checksum.BIT7)
    await this.t.sendFeature(f)
    if (last) await new Promise((s) => setTimeout(s, settleMs))
  }

  /** KEYMODE byte per slot (u8 x128 across 2 GET pages). */
  async getKeyModes(): Promise<Uint8Array> {
    return this.getMagnetismBytes(MagnetParam.KeyMode, 2)
  }

  /** SNAP partner array: 1 byte/slot (live-verified 2026-12-23: param 9
   *  storage is byte-addressed; 0xFF = unpaired, the device default).
   *  Two GET pages cover all 128 slots. */
  async getSnapMap(): Promise<Uint8Array> {
    return this.getMagnetismBytes(MagnetParam.Snap, 2)
  }

  /** Active snap pairs (both keymodes == snap, partners cross-referenced). */
  async listSnapPairs(): Promise<Array<{ a: number; b: number }>> {
    const modes = await this.getKeyModes()
    const snap = await this.getSnapMap()
    const pairs: Array<{ a: number; b: number }> = []
    for (let a = 0; a < 128; a++) {
      if ((modes[a]! & 0x7f) !== KeyMode.Snap) continue
      const b = snap[a]!
      if (b > a && b < 128 && (modes[b]! & 0x7f) === KeyMode.Snap && snap[b] === a)
        pairs.push({ a, b })
    }
    return pairs
  }

  /** Bind two keys as a snap (fast-stop SOCD) pair, then verify by re-read. */
  async setSnapPair(
    a: number,
    b: number,
    { fire, settleMs = 350 }: { fire?: boolean; settleMs?: number } = {},
  ): Promise<void> {
    // bit7 of a keymode byte is that key's rapid-trigger switch (official
    // _magnetismModesOptionToNum: mode | 128 when "fire"). Writing a mode without
    // it turns RT off on the key, so carry the bit over unless asked otherwise.
    const before = await this.getKeyModes()
    const byteFor = (slot: number) =>
      KeyMode.Snap | ((fire ?? Boolean(before[slot]! & 0x80)) ? 0x80 : 0)
    await this.setMagnetismSlotSimple(MagnetParam.KeyMode, a, [byteFor(a)], { last: false, settleMs })
    await this.setMagnetismSlotSimple(MagnetParam.KeyMode, b, [byteFor(b)], { last: false, settleMs })
    await this.setMagnetismSlotSimple(MagnetParam.Snap, a, [b], { last: false, settleMs })
    await this.setMagnetismSlotSimple(MagnetParam.Snap, b, [a], { last: true, settleMs })
    const modes = await this.getKeyModes()
    const snap = await this.getSnapMap()
    if ((modes[a]! & 0x7f) !== KeyMode.Snap || (modes[b]! & 0x7f) !== KeyMode.Snap || snap[a] !== b || snap[b] !== a)
      throw new Error(`snap pair verify failed: modes=${modes[a]}/${modes[b]} snap=${snap[a]}/${snap[b]}`)
  }

  /** Unbind a snap pair: keymodes back to normal on both keys. The stale
   *  SNAP bytes stay (official behaviour — the mode governs). */
  async clearSnapPair(
    a: number,
    b: number,
    { settleMs = 350 }: { settleMs?: number } = {},
  ): Promise<void> {
    const before = await this.getKeyModes()
    const normal = (slot: number) => KeyMode.Normal | (before[slot]! & 0x80)
    await this.setMagnetismSlotSimple(MagnetParam.KeyMode, a, [normal(a)], { last: false, settleMs })
    await this.setMagnetismSlotSimple(MagnetParam.KeyMode, b, [normal(b)], { last: true, settleMs })
    const modes = await this.getKeyModes()
    if ((modes[a]! & 0x7f) === KeyMode.Snap || (modes[b]! & 0x7f) === KeyMode.Snap)
      throw new Error('snap clear verify failed: keymode still snap')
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
  Measured: 254, // deepest travel seen since calibration started (read-only)
} as const
export type MagnetParam = (typeof MagnetParam)[keyof typeof MagnetParam]

/** Per-key behaviour modes (KEYMODE byte, low 7 bits; bit7 = "fire").
 *  Official switch table in _decodeMagnetismKeyModes / _magnetismModesOptionToNum. */
export const KeyMode = {
  Normal: 0,
  Dks: 2,
  Mt: 3,
  TglHold: 4,
  TglDots: 5,
  Snap: 7, // snap/fast-stop SOCD pair, partner index lives in the SNAP array
} as const
export type KeyMode = (typeof KeyMode)[keyof typeof KeyMode]

/** Step multiplier of the official app, keyed by firmware version
 *  (d[7] | d[8]<<8 of GET_INFOR). Raw wire value = UI mm * multiplier,
 *  so the wire unit is 1/multiplier mm. Source: get磁轴行程步进倍数 in
 *  research/akko-cloud-v4/app/dist/js/295b1b1f.js. Live 5075 V5 TMR reports
 *  version 1298 -> 200 -> 0.005 mm steps (round-trip verified 2026-12-22). */
export function magnetStepMultiplier(fwVersion: number): number {
  return fwVersion >= 1280 ? 200 : fwVersion >= 768 ? 100 : 10
}

/** Raw travel value the official driver counts as "this key was measured"
 *  (6a0d293b.js: threshold 300, or 1 on firmware before 768, whose wire step is
 *  0.1 mm). At the modern 0.005 mm step that is 1.50 mm of bottomed-out travel. */
export function calibrationDoneRaw(fwVersion: number): number {
  return fwVersion >= 768 ? 300 : 1
}

/** Wire unit for travel params on fwVersion >= 1280: 0.005 mm. */
export const MAGNET_UNIT_MM = 0.005

export const magnetRawToMm = (raw: number, fwVersion: number): number =>
  raw / magnetStepMultiplier(fwVersion)
export const magnetMmToRaw = (mm: number, fwVersion: number): number =>
  Math.round(mm * magnetStepMultiplier(fwVersion))
