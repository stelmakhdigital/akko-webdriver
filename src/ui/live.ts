import { parseKeyboardInputReport } from '../protocol/input'
import type { KeyboardView } from './keyboard'
import { KEYMAP, type KeyDef } from './model'

const slotByUsage = new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k.slot]))

export interface LiveHooks {
  view: Pick<KeyboardView, 'held' | 'currentSlot'>
  /** the cutaway animates the selected key only */
  editor: { press: (slot: number, down: boolean) => void }
  /** select the pressed key exactly as a click would (tab routing included) */
  pick: (key: KeyDef) => void
  /** caret is inside a field: switching keys would throw away that edit */
  typing: () => boolean
  /** the selected key is (no longer) actuated by the device itself */
  chip: (on: boolean) => void
  /** vendor channel report: analog travel of the key the board is moving */
  travel?: (reportId: number, payload: Uint8Array) => void
}

export interface LivePresses {
  /** feed one input report (report id + payload, WebHID layout) */
  apply: (reportId: number, data: Uint8Array, kind?: 'kbd' | 'vendor') => void
  /** the link died: nothing may stay highlighted */
  clear: () => void
  /** usages the device currently reports as actuated */
  held: () => Set<number>
}

/** Turn HID keyboard reports into on-screen state: cap highlight, travel
 *  animation, and a selection that follows the finger.
 *
 *  The board has two keyboard interfaces and a press can arrive on either one:
 *  the boot report (id 0) carries modifiers plus six keycodes, the N-key report
 *  (id 1) is a 120-bit bitmap without modifiers. Each is only a complete state
 *  for its own scope, so "what is held" is the union across report ids. Taking
 *  the last report instead would drop a held Ctrl the moment the bitmap spoke.
 */
export function createLivePresses(h: LiveHooks): LivePresses {
  const pressedBySource = new Map<number, Set<number>>()

  function union(): Set<number> {
    const all = new Set<number>()
    for (const set of pressedBySource.values()) for (const u of set) all.add(u)
    return all
  }

  function setKeyLive(usage: number, down: boolean) {
    const slot = slotByUsage.get(usage)
    if (slot === undefined) return
    if (down) {
      // A press is the clearest possible answer to "which key do you mean", and
      // the cutaway animates the selected key only: follow the finger first,
      // otherwise the very press that moved the selection never gets animated.
      const key = KEYMAP.find((k) => k.slot === slot)
      if (key && h.view.currentSlot() !== slot && !h.typing()) h.pick(key)
    }
    h.view.held(slot, down)
    h.editor.press(slot, down)
  }

  return {
    apply(reportId, data, kind = 'kbd') {
      // the analog channel says nothing about press state; feeding it through the
      // key-decoder would invent phantom presses
      if (kind === 'vendor') {
        h.travel?.(reportId, data)
        return
      }
      const before = union()
      pressedBySource.set(reportId, new Set(parseKeyboardInputReport(reportId, data)))
      const after = union()
      for (const u of before) if (!after.has(u)) setKeyLive(u, false)
      for (const u of after) if (!before.has(u)) setKeyLive(u, true)
      const slot = h.view.currentSlot()
      h.chip(slot !== null && [...after].some((u) => slotByUsage.get(u) === slot))
    },
    clear() {
      const held = union()
      pressedBySource.clear()
      for (const u of held) setKeyLive(u, false)
      h.chip(false)
    },
    held: union,
  }
}
