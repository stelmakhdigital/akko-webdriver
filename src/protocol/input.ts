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
