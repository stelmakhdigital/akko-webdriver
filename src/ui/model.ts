import keymapData from '../device/keymap.json'

export interface KeyDef {
  slot: number
  key: string
  usage: number | null
  knob: boolean
  x: number | null
  y: number | null
  w: number | null
  h: number | null
  label: string
}

export const KEYMAP = keymapData as KeyDef[]

/** Physical travel limits of the 5075 V5 TMR, mm (official DB id 3800:
 *  travel .1–3.4 step .005; firePress/fireLift .005–2.5). */
export const TRAVEL_MIN_MM = 0.1
export const TRAVEL_MAX_MM = 3.4
/** Rapid-trigger sensitivity range, mm of key travel delta. */
export const RT_MIN_MM = 0.005
export const RT_MAX_MM = 2.5

/** Factory defaults on the wire (raw units, fw >= 1280 → ×200). */
export const DEFAULT_RAW = {
  travel: 400, // 2.00 mm (actuation & release)
  rt: 20, // 0.10 mm
}

export const clampRaw = (raw: number, minMm: number, maxMm: number, stepMult: number) =>
  Math.min(Math.round(maxMm * stepMult), Math.max(Math.round(minMm * stepMult), raw))

const hexToRgb = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]

/** Custom rapid trigger: a per-key RT value that differs from the factory
 *  default (20 = 0.10 mm) — the keyboard marks such keys with a dot. */
export const isCustomRt = (raw: number) => raw > 0 && raw !== DEFAULT_RAW.rt

/** Colour of a key by its actuation travel: short travel = hot accent,
 *  long travel = deep slate. Linear in [minRaw..maxRaw]. */
export function colorForTravel(raw: number, minRaw: number, maxRaw: number): string {
  const t = Math.min(1, Math.max(0, (raw - minRaw) / (maxRaw - minRaw)))
  // long travel stays dark slate, short travel warms up; keep mid-range muted
  const e = 1 - Math.pow(t, 1.6)
  const a = hexToRgb('#1c222b') // long travel (cold slate)
  const b = hexToRgb('#ffb000') // short travel (signal amber)
  const mix = a.map((v, i) => Math.round(v + (b[i]! - v) * e))
  return `rgb(${mix[0]},${mix[1]},${mix[2]})`
}

/** Which 28-slot WRITE pages contain a difference between desired and current. */
export function changedWritePages(
  desired: Uint16Array,
  current: Uint16Array,
  slotsPerPage = 28,
): number[] {
  const pages = new Set<number>()
  for (let i = 0; i < desired.length; i++)
    if (desired[i] !== current[i]) pages.add(Math.floor(i / slotsPerPage))
  return [...pages].sort((a, b) => a - b)
}

/** Format raw wire value as mm with 2 decimals (fw >= 1280: ×200). */
export const fmtMm = (raw: number, stepMult: number) =>
  (raw / stepMult).toFixed(2)
