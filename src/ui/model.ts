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

/** Heat ramp, from the coldest (long travel) to the hottest (short travel).
 *  The mid-tones stay steel on purpose: with a factory-ish board most keys sit
 *  between 1.5 and 2.5 mm, and a single amber interpolation would paint the
 *  whole deck yellow and drown out the selection accent. */
const HEAT_RAMP: ReadonlyArray<readonly [number, string]> = [
  [0, '#1c222b'], // long travel — cold slate
  [0.55, '#2c5663'], // default travel — muted steel
  [0.8, '#c8862c'], // fast travel — warm
  [1, '#ffb000'], // minimum travel — signal amber
]

/** Colour for a warmth fraction: 0 = longest travel, 1 = shortest travel. */
export function colorAtWarmth(w: number): string {
  const u = Math.min(1, Math.max(0, w))
  let lo = HEAT_RAMP[0]!
  let hi = HEAT_RAMP[HEAT_RAMP.length - 1]!
  for (let i = 0; i < HEAT_RAMP.length - 1; i++) {
    if (u >= HEAT_RAMP[i]![0] && u <= HEAT_RAMP[i + 1]![0]) {
      lo = HEAT_RAMP[i]!
      hi = HEAT_RAMP[i + 1]!
      break
    }
  }
  const span = hi[0] - lo[0]
  const k = span === 0 ? 0 : (u - lo[0]) / span
  const a = hexToRgb(lo[1])
  const b = hexToRgb(hi[1])
  const mix = a.map((v, i) => Math.round(v + (b[i]! - v) * k))
  return `rgb(${mix[0]},${mix[1]},${mix[2]})`
}

/** Colour of a key by its actuation travel: short travel = hot amber,
 *  long travel = cold slate. Linear in [minRaw..maxRaw], clamped outside. */
export function colorForTravel(raw: number, minRaw: number, maxRaw: number): string {
  const t = Math.min(1, Math.max(0, (raw - minRaw) / (maxRaw - minRaw)))
  return colorAtWarmth(1 - t)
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

export type HintKind = 'info' | 'busy' | 'ok' | 'warn' | 'err'

/** Write a panel status line together with its semantic colour. The kind is
 *  always explicit at the call site: the UI must never guess success or
 *  failure from the wording of a message. */
export function setHint(el: HTMLElement, text: string, kind: HintKind = 'info') {
  el.textContent = text
  el.classList.remove('is-busy', 'is-ok', 'is-warn', 'is-err')
  if (text && kind !== 'info') el.classList.add(`is-${kind}`)
}

/** Format raw wire value as mm with 2 decimals (fw >= 1280: ×200). */
export const fmtMm = (raw: number, stepMult: number) =>
  (raw / stepMult).toFixed(2)
