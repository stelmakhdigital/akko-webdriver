import { Checksum } from './commands'

// Outgoing request checksum, per Rongyuan/akko-cloud convention:
//   BIT7: d[7] = 0xFF - (sum d[0..6] & 0xFF)
//   BIT8: d[8] = 0xFF - (sum d[0..7] & 0xFF)
// Applied in-place on a 64-byte feature report. Returns the same buffer.
export function applyChecksum(d: Uint8Array, type: Checksum): Uint8Array {
  if (type === Checksum.NONE) return d
  const at = type === Checksum.BIT7 ? 7 : 8
  const end = type === Checksum.BIT7 ? 7 : 8
  let sum = 0
  for (let i = 0; i < end; i++) sum += d[i]!
  d[at] = (0xff - (sum & 0xff)) & 0xff
  return d
}

// Validate a *short* GET response that carries its checksum at d[7]
// (REV/BATTERY/PROFILE/KBOPTION/DEBOUNCE/SLEEP/MAGNETISM_MODE captures).
// Not all responses put the checksum there (LEDPARAM, MAGNETISM_BY_ARR do
// not) — callers must only assert this where the layout is known.
export function verifyShortChecksum(d: Uint8Array): boolean {
  let sum = 0
  for (let i = 0; i < 7; i++) sum += d[i]!
  return ((0xff - (sum & 0xff)) & 0xff) === d[7]
}
