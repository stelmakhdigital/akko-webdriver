/** Standard USB HID keyboard input report (usage page 0x07):
 *  byte 0 = modifier bitmask, byte 1 = reserved, bytes 2..7 = up to six
 *  simultaneous keycodes (0 = no key). Public HID specification layout —
 *  not device-specific, so safe to decode without a capture. */
export function parseHidKeyboardReport(data: Uint8Array): number[] {
  if (data.length < 8) return []
  const codes: number[] = []
  for (let i = 2; i < 8; i++) {
    const c = data[i]!
    if (c !== 0 && !codes.includes(c)) codes.push(c)
  }
  return codes
}

/** The board exposes two keyboard interfaces, and a press can arrive on either:
 *  report 0 is the boot layout above, report 1 is a 120-bit bitmap where bit n
 *  stands for usage n (usages 0x00..0x77, so no modifiers). Decoding by report id
 *  is what keeps the bitmap from being read as six keycodes.
 *
 *  Only these two ids are press state, and nothing else is guessed: the vendor
 *  travel frame is 31 bytes long, and reading it as a bitmap is how a live-travel
 *  stream used to scroll through key names that were never pressed. */
export function parseKeyboardInputReport(reportId: number, data: Uint8Array): number[] {
  if (reportId !== 0 && reportId !== 1) return []
  if (reportId === 1) return parseUsageBitmap(data)
  const codes = parseHidKeyboardReport(data)
  // Byte 0 is a modifier bitmask (usage 0xE0..0xE7). Ctrl/Win/Alt/Shift are real
  // keys on this board, and the bitmap interface does not carry them at all.
  if (codes.length || data[0])
    for (let bit = 0; bit < 8; bit++) if (data[0]! & (1 << bit)) codes.unshift(0xe0 + bit)
  return codes
}

/** 1 bit per usage, least significant bit first, usages 0x00..0x77. */
export function parseUsageBitmap(data: Uint8Array): number[] {
  const codes: number[] = []
  const bits = Math.min(data.length * 8, 0x78)
  for (let bit = 0; bit < bits; bit++)
    if (data[bit >> 3]! & (1 << (bit & 7))) codes.push(bit)
  return codes
}

/** One live-travel sample: how far, and which key. */
export interface TravelSample {
  mm: number
  /** magnetic slot index, or null when the frame does not name a key */
  slot: number | null
}

/** Live magnetism channel (vendor input report 5, pushed while a key moves).
 *
 *  Wire layout, confirmed on 226 live frames (2026-12-24):
 *  payload[0] = 0x1b channel marker, payload[1..2] = travel as u16le in wire
 *  units (mm = units / stepMultiplier, 200 -> 0.005 mm on fw >= 1280),
 *  payload[3] = slot index of the key that is moving. The official client only
 *  reads the travel and throws the slot away, but the byte is real: pressing
 *  Escape/F1/Digit3/Digit6 produced slot 0/6/19/37, exactly our keymap's. So the
 *  analog channel does name its key, and the cutaway can follow the finger
 *  without waiting for a digital press to move the selection first.
 *
 *  Bytes 4..30 were zero in every captured frame.
 */
export function parseTravelReport(payload: Uint8Array, stepMultiplier: number): TravelSample | null {
  if (payload.length < 2 || payload[0] !== 0x1b) return null
  const units = stepMultiplier === 10 ? payload[1]! : (payload[2]! << 8) | payload[1]!
  // 128 slots exist; anything beyond that is not a key index we can honour
  const slot = payload.length >= 4 && payload[3]! < 128 ? payload[3]! : null
  return { mm: units / stepMultiplier, slot }
}
