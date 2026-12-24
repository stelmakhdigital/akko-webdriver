/** Keys the browser answers itself instead of leaving them to the board:
 *  page scroll (arrows, Space, PgUp/PgDn, Home/End) and the function row, where
 *  F5 is a reload landing in the middle of tuning an actuation point.
 *
 *  Map key -> what to call it in the readout. F1-F12 are matched separately. */
const HELD_KEYS: ReadonlyMap<string, string> = new Map([
  [' ', 'Space'],
  ['PageUp', 'PgUp'],
  ['PageDown', 'PgDn'],
  ['ArrowUp', 'Up'],
  ['ArrowDown', 'Down'],
  ['ArrowLeft', 'Left'],
  ['ArrowRight', 'Right'],
  ['Home', 'Home'],
  ['End', 'End'],
])
const HELD_FUNCTION = /^F(?:[1-9]|1[0-2])$/

/** Keys here are typing, so they belong to the field: text inputs, textarea,
 *  contenteditable. A range slider, a select, a colour well and a checkbox are
 *  deliberately NOT among them - an arrow there moves a value, which is exactly
 *  the silent change a person tuning travel must not get from a stray press. */
const PAGE_KEYS_ARE_NOT_TYPING = new Set([
  'range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color',
])

/** The focus sits somewhere a key means text. */
export function isTypingTarget(el: Element | null): boolean {
  if (!el) return false
  if ((el as HTMLElement).isContentEditable === true) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA') return true
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
    return !PAGE_KEYS_ARE_NOT_TYPING.has(type)
  }
  return false
}

/** Ctrl/Cmd/Alt means the person is aiming at the browser (reload, new tab,
 *  find): those combinations are never ours to eat. */
const hasModifier = (e: KeyboardEvent) => e.ctrlKey || e.metaKey || e.altKey

export type BoardPresence = 'real' | 'demo' | 'none'

export interface KeyGuardDom {
  input: HTMLInputElement
  state: HTMLElement
}

export interface KeyGuardHooks {
  /** is what the panel is talking to a board, a mock, or nothing at all */
  board: () => BoardPresence
  /** the switch moved (the panel may want to say something about it) */
  onChange?: (on: boolean) => void
}

export interface KeyGuard {
  /** refresh chip/checkbox after the link or the store changed */
  sync(): void
  /** feed a keydown; true when it was held back */
  handle(e: KeyboardEvent): boolean
  dispose(): void
}

const STORE = 'akko.keyguard'
const FLASH_MS = 2200

/** Hold the page still while a person presses real keys.
 *
 *  Tuning travel means pressing the same key over and over, and the browser is
 *  delighted to join in: an arrow scrolls the dashboard out of view, F5 reloads
 *  the tab and loses the read that was in flight. The guard is capture-phase, so
 *  it only cancels the browser's default answer - the app's own handlers still
 *  see the press and keep animating the cutaway.
 */
export function createKeyGuard(dom: KeyGuardDom, h: KeyGuardHooks): KeyGuard {
  const { input, state } = dom
  let on = localStorage.getItem(STORE) !== '0'
  let flashTimer = 0
  let disposed = false

  const board = (): BoardPresence => (disposed ? 'none' : h.board())

  const label = (mode: BoardPresence) =>
    mode === 'real' ? (on ? 'Держим' : 'Отпущены') : mode === 'demo' ? 'Демо без железа' : 'Нужна клавиатура'

  function sync() {
    const mode = board()
    input.disabled = mode !== 'real'
    input.checked = on
    state.textContent = label(mode)
    state.dataset.mode = mode === 'real' ? (on ? 'on' : 'off') : 'device'
  }

  /** Name the key that was just held, briefly, so the switch is not a promise
   *  nobody can verify. */
  function flash(name: string) {
    if (board() !== 'real') return
    state.textContent = `Держим ${name}`
    window.clearTimeout(flashTimer)
    flashTimer = window.setTimeout(() => {
      if (!disposed) state.textContent = label('real')
    }, FLASH_MS)
  }

  function handle(e: KeyboardEvent): boolean {
    if (!on || board() !== 'real') return false
    if (hasModifier(e)) return false
    if (isTypingTarget(document.activeElement)) return false
    const name = HELD_KEYS.get(e.key) ?? (HELD_FUNCTION.test(e.key) ? e.key : null)
    if (!name) return false
    e.preventDefault()
    flash(name)
    return true
  }

  const onKeyDown = (e: KeyboardEvent) => void handle(e)
  const onChange = () => {
    on = input.checked
    localStorage.setItem(STORE, on ? '1' : '0')
    sync()
    h.onChange?.(on)
  }
  window.addEventListener('keydown', onKeyDown, true)
  input.addEventListener('change', onChange)
  sync()

  return {
    sync,
    handle,
    dispose() {
      disposed = true
      window.clearTimeout(flashTimer)
      window.removeEventListener('keydown', onKeyDown, true)
      input.removeEventListener('change', onChange)
    },
  }
}
