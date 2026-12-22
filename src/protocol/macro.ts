/** Macro slots for the Rongyuan RY5088 family (SET 0x0b / GET 0x8b).
 *  Mirrors the official family class (295b1b1f.js): buffToMacroEvents on
 *  decode and macroEventToByte (index.291e3a00.js) on encode.
 *
 *  Buffer layout: u16le repeatCount, then events. A key/mouse action is
 *  paired with a following delay event:
 *    [code, delay | (down ? 0x80 : 0), delayLo, delayHi]
 *  delay <= 127 travels in byte 1 (bit 7 = down); larger delays put
 *  down?0x80:0 in byte 1 and u16le in bytes 2..3. Codes 4..239 = HID
 *  usage, 240..244 = mouse buttons, 249 = mouse_move [249, delay, dx, dy]
 *  (official decode halves byte 1 for mouse_move; mirrored faithfully). */

export type MacroEvent =
  | { type: 'keyboard'; action: 'down' | 'up'; value: number }
  | { type: 'mouse_button'; action: 'down' | 'up'; value: MouseButton }
  | { type: 'mouse_move'; dx: number; dy: number }
  | { type: 'delay'; value: number }

export type MouseButton = 'Left' | 'Right' | 'Middle' | 'Back' | 'Forward'

/** Wire codes for mouse buttons (official uo map, index.291e3a00.js). */
export const MOUSE_CODES: Record<MouseButton, number> = {
  Left: 240,
  Right: 241,
  Middle: 242,
  Back: 243,
  Forward: 244,
}
const MOUSE_BY_CODE: Record<number, MouseButton> = Object.fromEntries(
  Object.entries(MOUSE_CODES).map(([k, v]) => [v, k as MouseButton]),
)

export interface Macro {
  repeatCount: number
  events: MacroEvent[]
}

const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8)

/** Decode the concatenated GET_MACRO pages (4 x 64 B). */
export function decodeMacro(t: Uint8Array): Macro {
  const events: MacroEvent[] = []
  if (t.length < 2) return { repeatCount: 0, events }
  const repeatCount = u16le(t, 0)
  let i = 2
  while (i + 4 <= t.length) {
    const s = t.subarray(i, i + 4)
    i += 4
    if (s[0] === 249) {
      const dx = s[2]! << 24 >> 24 // int8
      const dy = s[3]! << 24 >> 24
      let delay = 0
      if (s[1] !== 0) delay = s[1]! >> 1
      else if (i + 2 <= t.length) {
        delay = u16le(t, i)
        i += 2
      }
      events.push({ type: 'mouse_move', dx, dy }, { type: 'delay', value: delay })
      continue
    }
    if (s[0]! >= 4 && s[0]! <= 239) {
      events.push({ type: 'keyboard', action: s[1]! <= 127 ? 'up' : 'down', value: s[0]! })
    } else if (s[0]! >= 240 && s[0]! <= 244) {
      events.push({
        type: 'mouse_button',
        action: s[1]! <= 127 ? 'up' : 'down',
        value: MOUSE_BY_CODE[s[0]!]!,
      })
    } else {
      break // unknown code: stop, like the official decoder would desync
    }
    if (s[1]! & 0x7f) {
      events.push({ type: 'delay', value: s[1]! & 0x7f })
      i -= 2 // short form consumed only 2 bytes of the 4-byte frame
    } else {
      events.push({ type: 'delay', value: u16le(s, 2) })
    }
  }
  return {
    repeatCount,
    events: events.filter((e) => !(e.type === 'delay' && e.value === 0)),
  }
}

/** Encode action/delay pairs into the wire buffer (256 B max, official cap).
 *  Events must strictly alternate action, delay, action, delay... */
export function encodeMacro(events: MacroEvent[], repeatCount: number): Uint8Array {
  if (events.length % 2 !== 0) throw new Error('macro events must come in action+delay pairs')
  const out: number[] = [repeatCount & 0xff, (repeatCount >> 8) & 0xff]
  for (let r = 0; r < events.length; r += 2) {
    const a = events[r]!
    const d = events[r + 1]!
    if (a.type === 'delay' || d?.type !== 'delay') throw new Error('expected action followed by delay')
    const delay = d.value
    if (a.type === 'mouse_move') {
      out.push(249, delay <= 127 ? delay : 0, a.dx & 0xff, a.dy & 0xff)
      if (delay > 127) out.push(delay & 0xff, (delay >> 8) & 0xff)
    } else {
      out.push(a.type === 'keyboard' ? a.value : MOUSE_CODES[a.value])
      if (delay <= 127) out.push(delay + (a.action === 'down' ? 128 : 0))
      else {
        out.push(a.action === 'down' ? 128 : 0, delay & 0xff, (delay >> 8) & 0xff)
      }
    }
  }
  if (out.length > 256) throw new Error(`macro buffer ${out.length} B exceeds 256 B`)
  const buf = new Uint8Array(256)
  buf.set(out)
  return buf
}
