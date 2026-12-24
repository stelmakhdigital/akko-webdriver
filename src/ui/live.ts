import { parseKeyboardInputReport, parseTravelReport } from '../protocol/input'
import type { KeyboardView } from './keyboard'
import { KEYMAP, type KeyDef } from './model'

const slotByUsage = new Map(KEYMAP.filter((k) => k.usage !== null).map((k) => [k.usage!, k.slot]))

/** At or below this depth the frame is the board's idle beat, not a moving
 *  finger. Following those frames is what made the cutaway hop to another key
 *  mid-press, where the very same depth then read as pressed and released. */
const IDLE_MM = 0.05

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
  /** analog depth of the key the board is moving, mm */
  travel?: (mm: number) => void
  /** wire units per mm on this firmware (200 from fw 1280, 10 below) */
  stepMult?: () => number
}

export interface LivePresses {
  /** feed one input report (report id + payload, WebHID layout).
   *  `source` names the interface it arrived on: the board speaks through more
   *  than one, and each keeps its own claim on a key. */
  apply: (reportId: number, data: Uint8Array, kind?: 'kbd' | 'vendor', source?: string) => void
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
  /** One claim per (interface, report id).
   *
   *  The board's keyboard interfaces arrive as separate devices, and each reports
   *  what it sees. A key is down while any interface still claims it, and a
   *  release frees only the claim it belongs to. Keying by report id alone let an
   *  empty report from the second interface wipe the first one's held key every
   *  other frame, which is what made a key you were holding flicker between
   *  pressed and released.
   */
  const claims = new Map<string, Set<number>>()
  const claimOf = (source: string, reportId: number) => `${source}|${reportId}`

  function union(): Set<number> {
    const all = new Set<number>()
    for (const set of claims.values()) for (const u of set) all.add(u)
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

  /** One analog frame, one decision: which key it belongs to, and whether the
   *  cutaway should move to it.
   *
   *  The frame names its own key, and the cutaway animates the key being shown,
   *  so a frame about another key may not paint this one. Doing that anyway is
   *  what made a held key flip: the board keeps pushing idle frames for keys that
   *  are not moving (depth 0), and each of them dropped the stem to rest while the
   *  finger was still at the bottom.
   */
  function applyTravel(mm: number, slot: number | null) {
    const shown = h.view.currentSlot()
    if (slot === null || slot === shown) {
      h.travel?.(mm)
      return
    }
    // A frame that shows no movement is not a finger: it stays where it belongs.
    if (mm <= IDLE_MM || h.typing()) return
    const key = KEYMAP.find((k) => k.slot === slot)
    if (!key) return
    h.pick(key)
    h.travel?.(mm)
  }

  return {
    apply(reportId, data, kind = 'kbd', source = 'page') {
      // the analog channel says nothing about press state; feeding it through the
      // key-decoder would invent phantom presses
      if (kind === 'vendor') {
        const t = parseTravelReport(data, h.stepMult?.() ?? 200)
        if (!t) return
        applyTravel(t.mm, t.slot)
        return
      }
      const before = union()
      claims.set(claimOf(source, reportId), new Set(parseKeyboardInputReport(reportId, data)))
      const after = union()
      for (const u of before) if (!after.has(u)) setKeyLive(u, false)
      for (const u of after) if (!before.has(u)) setKeyLive(u, true)
      const slot = h.view.currentSlot()
      h.chip(slot !== null && [...after].some((u) => slotByUsage.get(u) === slot))
    },
    clear() {
      const held = union()
      claims.clear()
      for (const u of held) setKeyLive(u, false)
      h.chip(false)
    },
    held: union,
  }
}
