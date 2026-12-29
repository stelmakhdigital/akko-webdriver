import type { FeatureTransport } from '../protocol/transport'
import {
  FACTORY_MATRIX,
  FACTORY_FN_MATRIX,
  FACTORY_FN_MAC_MATRIX,
  type KeySystem,
} from '../protocol/keymap'

const FN_SYSTEMS = ['win', 'mac', 'android', 'ios'] as const
const KBOPTION_SYSTEMS = ['win', 'mac', 'ios', 'android'] as const

/** Replays recorded captures (research/captures/*.hex). One response queue
 *  per command byte; missing entries answer an all-zero report. */
export class MockTransport implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  private responses: Map<number, Uint8Array[]>
  constructor(responses: Record<number, Uint8Array[]> = {}) {
    this.responses = new Map(Object.entries(responses).map(([k, v]) => [Number(k), v]))
  }

  static fromHexTable(table: Record<number, string>): MockTransport {
    const responses: Record<number, Uint8Array[]> = {}
    for (const [cmd, h] of Object.entries(table)) {
      const bytes = new Uint8Array(h.length / 2)
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
      responses[Number(cmd)] = [bytes]
    }
    return new MockTransport(responses)
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
  }
  async readFeature(): Promise<Uint8Array> {
    const cmd = this.sent.at(-1)?.[0] ?? 0
    const q = this.responses.get(cmd)
    return q?.shift() ?? new Uint8Array(64)
  }
  async close(): Promise<void> {}
}

/** Stateful emulator of the Rongyuan magnetism storage, matching the live
 *  5075 V5 TMR behaviour verified on hardware 2025-12-22:
 *  - GET 0xE5 [param,1,page]  -> 64 B raw, byte off page*64
 *  - SET 0x65 [param,1,page,last] + 56 B at byte off page*56 (u16 per slot)
 *  - SET 0x65 [param,0,slot,last,...bytes] single-slot (mode 0, per-key edits)
 *  - param byte width: KEYMODE(7)=1 B/slot, travel/snap/others = u16 (2 B)
 *  - unknown commands answer an all-zero report, like the device */
export class MagnetismMockTransport implements FeatureTransport {
  readonly sent: Uint8Array[] = []
  /** storage[param] = raw byte array, length = slots * width(param) */
  private mem = new Map<number, Uint8Array>()
  /** user picture: RGB per slot (GET 0x8c / SET 0x0c) */
  private pic = new Uint8Array(128 * 3)
  /** demo/system stores: LEDPARAM frame (bytes 1..7), KBOPTION bytes 1..5,
   *  sleep u16s at 8..15, report-rate enum */
  private led = new Uint8Array([0x87, 1, 2, 4, 1, 0x04, 0xff, 0x00])
  private kbOpt = new Uint8Array([0x89, 0, 0, 0, 0, 0])
  private sleep = [120, 120, 780, 780]
  private rateEnum = 0
  /** macro pages: slot -> 5 chunks of 56 B (GET reads them back at offset 0) */
  private macroPages = new Map<number, Uint8Array[]>()
  /** layer matrices, seeded from the factory matrix */
  private keyMatrices = new Map<number, Uint8Array>()
  /** FN matrices are independent for every (fnIndex, system) context. */
  private fnKeyMatrices = new Map<string, Uint8Array>()
  /** 0x04: the profile the board is running */
  private profile = 0
  /** travel calibration: armed by 0x1e, measured values land in parameter 254 */
  private calibArmed = false
  private calibDone = 0
  /** keys measured per calibration read (0 = the mock never measures by itself) */
  private calibStep = 0
  /** the RF domain answers 0xC5; 0 would mean "no second firmware here" */
  private rfVersion = 1043
  /** responses queued at send time, so concurrent reads get their own reply */
  private queue: Uint8Array[] = []
  /** Play the part of a board that has not replaced the feature buffer yet: the
   *  next N read commands answer their own request frame. WebHID sees this and
   *  has to re-ask (AkkoClient.command echoGuard); without it the guard would
   *  only ever be exercised on hardware. */
  echoReads = 0

  /** KEYMODE (7) and SNAP (9) are 1 byte per slot; other params are u16. */
  private width(param: number): number {
    return param === 7 || param === 9 ? 1 : 2
  }

  constructor(private slots = 128) {}

  /** Seed the physical KBOPTION system using its own (not FN) numbering. */
  setInitialSystem(system: KeySystem): void {
    const code = KBOPTION_SYSTEMS.indexOf(system)
    if (code < 0) throw new Error(`unknown KBOPTION system ${String(system)}`)
    this.kbOpt[1] = code
  }

  /** seed initial storage values (u16 per slot; ignored for 1-byte params) */
  setInitial(param: number, values: Uint16Array): void {
    const b = new Uint8Array(this.slots * this.width(param))
    if (this.width(param) === 2)
      for (let i = 0; i < values.length; i++) {
        b[i * 2] = values[i]! & 0xff
        b[i * 2 + 1] = values[i]! >> 8
      }
    else for (let i = 0; i < values.length; i++) b[i] = values[i]! & 0xff
    this.mem.set(param, b)
  }

  /** Play the part of a hand pressing keys: while the calibration pass is armed,
   *  every read of parameter 254 measures `step` more slots. Without this the
   *  demo board has a calibration screen that never moves. */
  simulateCalibrationPresses(step = 6): void {
    this.calibStep = step
  }

  /** Keys are measured in slot order; two of them stop short of the threshold so
   *  the "not bottomed out yet" colour is reachable without hardware. */
  private advanceCalibration(): void {
    const store = this.bytes(254)
    const total = Math.floor(store.length / this.width(254))
    const to = Math.min(total, this.calibDone + this.calibStep)
    for (let i = this.calibDone; i < to; i++) {
      const raw = i === 42 || i === 78 ? 140 : 300 + ((i * 29) % 64)
      store[i * 2] = raw & 0xff
      store[i * 2 + 1] = raw >> 8
    }
    this.calibDone = to
  }

  private armCalibration(on: boolean): void {
    this.calibArmed = on
    if (!on) return
    // a fresh pass starts from an empty measurement, like the device does
    this.mem.set(254, new Uint8Array(this.slots * this.width(254)))
    this.calibDone = 0
  }

  /** SET_RESERT: everything the board remembers of its own accord is gone. */
  private restoreFactory(): void {
    this.mem.clear()
    this.pic.fill(0)
    this.led = new Uint8Array([0x87, 1, 2, 4, 1, 0x04, 0xff, 0x00])
    this.kbOpt = new Uint8Array([0x89, 0, 0, 0, 0, 0])
    this.sleep = [120, 120, 780, 780]
    this.rateEnum = 0
    this.macroPages.clear()
    this.keyMatrices.clear()
    this.fnKeyMatrices.clear()
    this.profile = 0
    this.armCalibration(false)
  }

  private bytes(param: number): Uint8Array {
    let b = this.mem.get(param)
    if (!b) {
      b = new Uint8Array(this.slots * this.width(param))
      this.mem.set(param, b)
    }
    return b
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    this.sent.push(new Uint8Array(data))
    if (data[0] === 0x04) {
      this.profile = data[1]!
      return
    }
    if (data[0] === 0x01) {
      this.restoreFactory()
      return
    }
    if (data[0] === 0x1c) return // min-travel pass: nothing of its own to store
    if (data[0] === 0x1e) {
      this.armCalibration(data[1]! !== 0)
      return
    }
    if (data[0] === 0x0b) {
      // macro chunk: [0b, slot, page, 56, last] + 56 B at byte 8
      const pages = this.macroPages.get(data[1]!) ?? Array.from({ length: 5 }, () => new Uint8Array(56))
      pages[data[2]!] = new Uint8Array(data.subarray(8, 64))
      this.macroPages.set(data[1]!, pages)
      return
    }
    if (data[0] === 0x07) {
      this.led = new Uint8Array(64)
      this.led.set(data.subarray(0, 8), 0)
      this.led[0] = 0x87
      return
    }
    if (data[0] === 0x09) {
      // SET_KBOPTION does not write the physical system byte.
      this.kbOpt.set(data.subarray(2, 6), 2)
      return
    }
    if (data[0] === 0x11) {
      for (let i = 0; i < 4; i++) this.sleep[i] = data[8 + i * 2]! | (data[9 + i * 2]! << 8)
      return
    }
    if (data[0] === 0x03) {
      this.rateEnum = data[2]!
      return
    }
    if (data[0] === 0x0c) {
      // user picture page: [0c,layer,255,page,size,sizeHi] + 56 B at byte page*56
      const page = data[3]!
      const size = data[4]! // 56, or 42 on the last (page 6) frame
      this.pic.set(data.subarray(8, 64).subarray(0, Math.min(size, this.pic.length - page * 56)), page * 56)
      return
    }
    if (data[0] === 0x0a) {
      // keymatrix quad: [0a, layer, slot, 0, 0, last, seq, 0, q0..q3]
      const m = this.keyMatrix(data[1]!)
      m.set(data.subarray(8, 12), data[2]! * 4)
      return
    }
    if (data[0] === 0x10) {
      // FN quad: [10, fnSystem, fnIndex, slot, 0, 0, 0, checksum, q0..q3]
      const system = FN_SYSTEMS[data[1]!]
      if (system) this.fnKeyMatrix(data[2]!, system).set(data.subarray(8, 12), data[3]! * 4)
      return
    }
    if (data[0] !== 0x65) {
      this.queueReply(data)
      return
    }
    const param = data[1]!
    const mode = data[2]!
    const store = this.bytes(param)
    if (mode === 1) {
      // full-array page write: 56 B at byte off page*56
      const page = data[3]!
      store.set(data.subarray(8, 64).subarray(0, Math.min(56, store.length - page * 56)), page * 56)
    } else {
      // single-slot write: slot index in byte 3, value bytes from byte 8
      const slot = data[3]!
      const off = slot * this.width(param)
      store.set(data.subarray(8, 8 + this.width(param)), off)
    }
    this.queueReply(data)
  }

  private keyMatrix(layer: number): Uint8Array {
    let m = this.keyMatrices.get(layer)
    if (!m) {
      m = FACTORY_MATRIX.slice()
      this.keyMatrices.set(layer, m)
    }
    return m
  }

  private fnKeyMatrix(fnIndex: number, system: KeySystem): Uint8Array {
    const key = `${fnIndex}:${system}`
    let m = this.fnKeyMatrices.get(key)
    if (!m) {
      m = (system === 'mac' ? FACTORY_FN_MAC_MATRIX : FACTORY_FN_MATRIX).slice()
      this.fnKeyMatrices.set(key, m)
    }
    return m
  }

  async readFeature(): Promise<Uint8Array> {
    return this.queue.shift() ?? new Uint8Array(64)
  }

  /** Build the reply for a read command at send time and queue it, so a
   *  second command sent before the first is read still gets its own reply
   *  (mirrors the device, which answers requests in order). */
  private queueReply(data: Uint8Array): void {
    const GETS = [0xe5, 0x8f, 0x84, 0x87, 0x89, 0x91, 0x8a, 0x8b, 0x83, 0x8c, 0x90, 0xc5]
    if (!GETS.includes(data[0]!)) return
    if (this.echoReads > 0) {
      this.echoReads--
      this.queue.push(new Uint8Array(data))
      return
    }
    this.queue.push(this.computeResponse(data))
  }

  private computeResponse(req: Uint8Array): Uint8Array {
    const out = new Uint8Array(64)
    // one read *pass* (page 0 of four) stands for one round of pressing keys
    if (req[0] === 0xe5 && req[1] === 254 && req[3] === 0 && this.calibArmed && this.calibStep > 0)
      this.advanceCalibration()
    if (req[0] === 0xe5) {
      const param = req[1]!
      const page = req[3]!
      out.set(this.bytes(param).subarray(page * 64, Math.min(page * 64 + 64, this.slots * this.width(param))))
    }
    if (req[0] === 0x8f) {
      out[0] = 0x8f
      out.set([0xd8, 0x0e, 0, 0], 1) // model id 3800 LE
      out[7] = 1298 & 0xff
      out[8] = 1298 >> 8
    }
    if (req[0] === 0x84) {
      out[0] = 0x84
      out[1] = this.profile
    }
    if (req[0] === 0xc5) {
      out[0] = 0xc5
      out[1] = this.rfVersion & 0xff
      out[2] = this.rfVersion >> 8
    }
    if (req[0] === 0x87) out.set(this.led, 0)
    if (req[0] === 0x89) out.set(this.kbOpt, 0)
    if (req[0] === 0x91) {
      out[0] = 0x91
      for (const [i, v] of this.sleep.entries()) {
        out[8 + i * 2] = v & 0xff
        out[9 + i * 2] = v >> 8
      }
    }
    if (req[0] === 0x8a) {
      // keymatrix page: request [8a, 0, 255, page, layer] -> raw page data
      out.set(this.keyMatrix(req[4]!).subarray(req[3]! * 64, req[3]! * 64 + 64))
    }
    if (req[0] === 0x90) {
      // FN page: request [90, fnSystem, fnIndex, 255, page] -> raw page data
      const system = FN_SYSTEMS[req[1]!]
      if (system)
        out.set(this.fnKeyMatrix(req[2]!, system).subarray(req[4]! * 64, req[4]! * 64 + 64))
    }
    if (req[0] === 0x8b) {
      // macro page: request [8b, slot, page], chunk at offset 0
      const chunk = this.macroPages.get(req[1]!)?.[req[2]!]
      if (chunk) out.set(chunk, 0)
    }
    if (req[0] === 0x83) {
      out[0] = 0x83
      out[2] = this.rateEnum
    }
    if (req[0] === 0x8c) {
      // picture page: request [8c,layer,255,page]
      const page = req[3]!
      out.set(this.pic.subarray(page * 64, Math.min(page * 64 + 64, this.pic.length)))
    }
    return out
  }

  async close(): Promise<void> {}
}
