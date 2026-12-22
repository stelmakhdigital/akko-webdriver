import DEFAULT_MATRIX from '../device/default-matrix.json'

export type Binding =
  | { type: 'key'; usage: number }
  | { type: 'forbidden' }
  | { type: 'macro'; macroType: 'repeat_times' | 'on_off' | 'touch_repeat'; macroIndex: number }
  | { type: 'unknown'; quad: [number, number, number, number] }

export const FACTORY_MATRIX = new Uint8Array(DEFAULT_MATRIX as number[])

const MACRO_TYPES = ['repeat_times', 'on_off', 'touch_repeat'] as const

/** Decode one 4-byte quad, mirroring matrixToConfigs' supported cases. */
export function quadToBinding(q: readonly [number, number, number, number]): Binding {
  if ((q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 0) || (q[0] === 0 && q[1] === 0 && q[2] === 3 && q[3] === 0))
    return { type: 'forbidden' }
  if (q[0] === 9)
    return {
      type: 'macro',
      macroType: MACRO_TYPES[q[1]] ?? 'repeat_times',
      macroIndex: q[2],
    }
  if (q[0] === 0 && q[1] === 0 && q[3] === 0 && q[2] !== 0) return { type: 'key', usage: q[2] }
  return { type: 'unknown', quad: [q[0], q[1], q[2], q[3]] }
}

export function bindingToQuad(b: Binding): [number, number, number, number] {
  switch (b.type) {
    case 'forbidden':
      return [0, 0, 0, 0]
    case 'macro':
      return [9, MACRO_TYPES.indexOf(b.macroType), b.macroIndex, 0]
    case 'key':
      return [0, 0, b.usage & 0xff, 0]
    case 'unknown':
      return [...b.quad]
  }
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

export function bindingLabel(b: Binding): string {
  switch (b.type) {
    case 'forbidden':
      return 'Отключена'
    case 'macro':
      return `Макрос ${b.macroIndex} (${b.macroType})`
    case 'key':
      return `Клавиша 0x${b.usage.toString(16)}`
    case 'unknown':
      return `Нестандартный квад [${b.quad.join(', ')}]`
  }
}
