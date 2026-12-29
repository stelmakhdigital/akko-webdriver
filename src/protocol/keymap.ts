import DEFAULT_MATRIX from '../device/default-matrix.json'
import DEFAULT_FN_MATRIX from '../device/default-fn-matrix.json'
import DEFAULT_FN_MAC_MATRIX from '../device/default-fn-mac-matrix.json'

export type KeySystem = 'win' | 'mac' | 'ios' | 'android'

/** FN commands use a different system numbering from KBOPTION. */
export function fnSystemCode(system: KeySystem): number {
  switch (system) {
    case 'win': return 0
    case 'mac': return 1
    case 'android': return 2
    case 'ios': return 3
    default: throw new Error(`unknown FN system ${String(system)}`)
  }
}

export type Binding =
  | { type: 'key'; usage: number }
  | { type: 'consumer'; usage: number }
  | { type: 'forbidden'; rawQuad?: [number, number, number, number] }
  | { type: 'macro'; macroType: 'repeat_times' | 'on_off' | 'touch_repeat'; macroIndex: number }
  | { type: 'unknown'; quad: [number, number, number, number] }

export const FACTORY_MATRIX = new Uint8Array(DEFAULT_MATRIX as number[])
/** Official J8 FN defaults; these are mock/editor data, not a live factory-read claim. */
export const FACTORY_FN_MATRIX = new Uint8Array(DEFAULT_FN_MATRIX as number[])
export const FACTORY_FN_MAC_MATRIX = new Uint8Array(DEFAULT_FN_MAC_MATRIX as number[])

/** Which of the board's four profiles the matrix frames of this page address.
 *  GET_KEYMATRIX carries a profile byte, but only profile 0 has ever been read
 *  back and written on a live board, so that is the profile the layout editor
 *  reaches: switching the running profile does not move the editor. */
export const MATRIX_PROFILE = 0

const MACRO_TYPES = ['repeat_times', 'on_off', 'touch_repeat'] as const

/** Decode one 4-byte quad, mirroring matrixToConfigs' supported cases. */
export function quadToBinding(q: readonly [number, number, number, number]): Binding {
  if (q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 0)
    return { type: 'forbidden' }
  if ((q[0] === 0 && q[1] === 0 && q[2] === 3 && q[3] === 0) ||
      (q[0] === 255 && q[1] === 255 && q[2] === 255 && q[3] === 255))
    return { type: 'forbidden', rawQuad: [q[0], q[1], q[2], q[3]] }
  if (q[0] === 9 && (q[1] === 0 || q[1] === 1 || q[1] === 2) && q[3] === 0)
    return {
      type: 'macro',
      macroType: MACRO_TYPES[q[1]] ?? 'repeat_times',
      macroIndex: q[2],
    }
  if (q[0] === 0 && q[1] === 0 && q[3] === 0 && q[2] !== 0) return { type: 'key', usage: q[2] }
  if (q[0] === 3 && q[1] === 0 && q[3] === 0) return { type: 'consumer', usage: q[2] }
  return { type: 'unknown', quad: [q[0], q[1], q[2], q[3]] }
}

export function bindingToQuad(b: Binding): [number, number, number, number] {
  switch (b.type) {
    case 'forbidden':
      return b.rawQuad ? [...b.rawQuad] : [0, 0, 0, 0]
    case 'macro':
      return [9, MACRO_TYPES.indexOf(b.macroType), b.macroIndex, 0]
    case 'key':
      return [0, 0, b.usage & 0xff, 0]
    case 'consumer':
      return [3, 0, b.usage & 0xff, 0]
    case 'unknown':
      return [...b.quad]
  }
}

/** What two keys "do the same thing" means. null = nothing worth comparing:
 *  a disabled key is supposed to be duplicated, and an unknown quad cannot be
 *  judged without guessing what the firmware meant. */
export function bindingIdentity(b: Binding): string | null {
  switch (b.type) {
    case 'key':
      return `key:${b.usage}`
    case 'consumer':
      return `consumer:${b.usage}`
    case 'macro':
      return `macro:${b.macroIndex}:${b.macroType}`
    default:
      return null
  }
}

export interface ConflictGroup {
  binding: Binding
  slots: number[]
}

/**
 * Bindings that more than one key carries in the same layer.
 *
 * One macro on several keys is a normal thing to want, so macros are left out;
 * what people actually hunt for is a key that ended up doing what another key
 * already does.
 */
export function findConflicts(
  matrix: Uint8Array,
  opts: { exclude?: ReadonlySet<number>; includeMacros?: boolean } = {},
): ConflictGroup[] {
  if (matrix.length !== 512) throw new Error(`matrix must be 512 bytes, got ${matrix.length}`)
  const exclude = opts.exclude ?? KNOB_SLOT_SET
  const groups = new Map<string, ConflictGroup>()
  for (let slot = 0; slot < 128; slot++) {
    if (exclude.has(slot)) continue
    const q = matrix.subarray(slot * 4, slot * 4 + 4)
    const b = quadToBinding([q[0]!, q[1]!, q[2]!, q[3]!])
    if (!opts.includeMacros && b.type === 'macro') continue
    const id = bindingIdentity(b)
    if (id === null) continue
    const g = groups.get(id) ?? { binding: b, slots: [] }
    g.slots.push(slot)
    groups.set(id, g)
  }
  return [...groups.values()].filter((g) => g.slots.length > 1).sort((a, b) => a.slots[0]! - b.slots[0]!)
}

export interface SlotDiff {
  slot: number
  a: Binding
  b: Binding
}

/** Keys whose binding differs between two layers of the same board. */
export function diffMatrices(a: Uint8Array, b: Uint8Array): SlotDiff[] {
  if (a.length !== 512 || b.length !== 512) throw new Error('matrices must be 512 bytes')
  const out: SlotDiff[] = []
  for (let slot = 0; slot < 128; slot++) {
    const qa = a.subarray(slot * 4, slot * 4 + 4)
    const qb = b.subarray(slot * 4, slot * 4 + 4)
    if (qa[0] === qb[0] && qa[1] === qb[1] && qa[2] === qb[2] && qa[3] === qb[3]) continue
    out.push({
      slot,
      a: quadToBinding([qa[0]!, qa[1]!, qa[2]!, qa[3]!]),
      b: quadToBinding([qb[0]!, qb[1]!, qb[2]!, qb[3]!]),
    })
  }
  return out
}

export interface KeyDiff {
  slot: number
  binding: Binding
}

/** Diffs between the live matrix and the factory one (only changed slots). */
export function decodeKeymap(live: Uint8Array, factory: Uint8Array = FACTORY_MATRIX): KeyDiff[] {
  if (live.length !== 512 || factory.length !== 512) throw new Error(`matrix must be 512 bytes, got ${live.length}`)
  const diffs: KeyDiff[] = []
  for (let slot = 0; slot < 128; slot++) {
    const l = live.subarray(slot * 4, slot * 4 + 4)
    const f = factory.subarray(slot * 4, slot * 4 + 4)
    if (l[0] === f[0] && l[1] === f[1] && l[2] === f[2] && l[3] === f[3]) continue
    diffs.push({ slot, binding: quadToBinding([l[0]!, l[1]!, l[2]!, l[3]!]) })
  }
  return diffs
}

/** HID usage page 0x0C (consumer control) codes offered for the knob. */
export const CONSUMER_KEYS: { usage: number; label: string }[] = [
  { usage: 232, label: 'Mute' },
  { usage: 233, label: 'Громкость +' },
  { usage: 234, label: 'Громкость −' },
  { usage: 205, label: 'Play/Pause' },
  { usage: 197, label: 'Следующий трек' },
  { usage: 198, label: 'Предыдущий трек' },
  { usage: 204, label: 'Stop' },
  { usage: 224, label: 'Home' },
  { usage: 222, label: 'Calculator' },
  { usage: 220, label: 'Search' },
]

/** Knob slots in the matrix: rotation left/right and press. */
export const KNOB_SLOTS = [
  { slot: 90, label: 'Крутилка влево' },
  { slot: 91, label: 'Крутилка вправо' },
  { slot: 92, label: 'Нажатие крутилки' },
] as const

/** Slots owned by the rotary encoder: the knob repeats key/media bindings by
 *  design, so it must not count as a duplicate of the key it mirrors. */
export const KNOB_SLOT_SET: ReadonlySet<number> = new Set(KNOB_SLOTS.map((k) => k.slot))

export function bindingLabel(b: Binding): string {
  switch (b.type) {
    case 'forbidden':
      return 'Отключена'
    case 'macro':
      return `Макрос ${b.macroIndex} (${b.macroType})`
    case 'consumer':
      return `${CONSUMER_KEYS.find((c) => c.usage === b.usage)?.label ?? `Consumer 0x${b.usage.toString(16)}`}`
    case 'key':
      return `Клавиша 0x${b.usage.toString(16)}`
    case 'unknown':
      return `Нестандартный квад [${b.quad.join(', ')}]`
  }
}
