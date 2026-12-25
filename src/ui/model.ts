import keymapData from '../device/keymap.json'
import { MagnetParam } from '../protocol/client'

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

/** What a matrix slot is called on the case: used wherever an error has to
 *  point at a real key instead of a byte offset. */
export const keyLabel = (slot: number): string =>
  KEYMAP.find((k) => k.slot === slot)?.label ?? `слот ${slot}`

/** Physical travel limits of the 5075 V5 TMR, mm (official DB id 3800:
 *  travel .1–3.4 step .005; firePress/fireLift .005–2.5). */
export const TRAVEL_MIN_MM = 0.1
export const TRAVEL_MAX_MM = 3.4
/** Physical envelope of the stem, mm. The card of model 3800 caps *configurable*
 *  actuation at 3.40, but the switch travels further and the analog channel
 *  reports what it measures: a bottomed-out key reads past 3.40 on the live
 *  board. Anything drawing or carrying a *measurement* is allowed this far;
 *  writing a threshold still stops at the card range by default. */
export const MEASURE_MAX_MM = 4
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

/** The travel parameters this page reads and writes, in the order the UI shows
 *  them. Everything else on the wire (deadzone, keymodes, dynamic actuation)
 *  is not editable here, so it must not decide what "differs" means. */
export const TRAVEL_PARAMS = [
  MagnetParam.Trigger,
  MagnetParam.Release,
  MagnetParam.RtTrigger,
  MagnetParam.RtRelease,
] as const

/** Factory wire value of a travel parameter — what the board ships with. */
export const factoryRaw = (param: MagnetParam) =>
  param === MagnetParam.RtTrigger || param === MagnetParam.RtRelease ? DEFAULT_RAW.rt : DEFAULT_RAW.travel

export type TravelLive = Record<number, Uint16Array | undefined>

/**
 * Keys whose travel config is not what the board shipped with.
 *
 * A slot that reads 0 has never been read (offline, or a parameter this
 * firmware does not keep) — that is not "configured to zero", and calling it
 * differs would hand a group reset to keys nobody ever touched.
 */
export function nonFactorySlots(live: TravelLive, params: readonly MagnetParam[] = TRAVEL_PARAMS): number[] {
  const len = Math.max(0, ...params.map((p) => live[p]?.length ?? 0))
  const slots: number[] = []
  for (let slot = 0; slot < len; slot++) {
    const differs = params.some((p) => {
      const raw = live[p]?.[slot] ?? 0
      return raw > 0 && raw !== factoryRaw(p)
    })
    if (differs) slots.push(slot)
  }
  return slots
}

/** Values that would bring `slots` back to factory settings, leaving alone any
 *  parameter the board never reported. */
export function factoryResetValues(
  live: TravelLive,
  slots: readonly number[],
  params: readonly MagnetParam[] = TRAVEL_PARAMS,
): Array<{ slot: number; param: MagnetParam; raw: number }> {
  const changes: Array<{ slot: number; param: MagnetParam; raw: number }> = []
  for (const slot of slots)
    for (const param of params) {
      const raw = live[param]?.[slot] ?? 0
      if (raw > 0 && raw !== factoryRaw(param)) changes.push({ slot, param, raw: factoryRaw(param) })
    }
  return changes
}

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

/** Russian plural form for a count, so readouts never say "1 клавиш". */
export function plural(n: number, one: string, few: string, many: string): string {
  const tail = n % 100
  if (tail >= 11 && tail <= 14) return many
  const last = tail % 10
  if (last === 1) return one
  return last >= 2 && last <= 4 ? few : many
}

/** Millimetres on a 0.005 mm grid: two decimals when the third is zero, three
 *  when it is not. Rounding 0.005 to "0.01" is a whole step of the protocol, and
 *  tuning at exactly that step is what this page is for. */
export const fmtMmLabel = (mm: number) => {
  const thousandths = Math.round(mm * 1000)
  return thousandths % 10 === 0
    ? (thousandths / 1000).toFixed(2)
    : (thousandths / 1000).toFixed(3)
}

/** Format raw wire value as mm (fw >= 1280: x200, so 0.005 mm per unit). */
export const fmtMm = (raw: number, stepMult: number) => fmtMmLabel(raw / stepMult)
