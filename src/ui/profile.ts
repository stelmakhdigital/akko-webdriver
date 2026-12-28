import { setHint, type HintKind } from './model'

export interface ProfileHooks {
  /** a board is here and can answer writes */
  ready: () => boolean
  /** the profile the board answers with (0x84); -1 while unknown */
  activeProfile: () => number
  /** point the board at another profile (0x04); the caller has to read 0x84
   *  back inside this call - the board answers nothing to the write itself */
  switchTo: (index: number) => Promise<void>
  /** the profile the layout editor can actually reach */
  editableProfile: () => number
}

/** The profiles are Profile1..4 on the case and 0..3 in the firmware. The
 *  keyboard switches the same thing without the browser, so the tooltip can
 *  name the shortcut a press here stands in for. */
const hotkeyOf = (index: number) => `Fn + F${9 + index}`

/**
 * The profile the keyboard is running, as a control rather than a caption.
 *
 * A profile is one of the four configurations kept in the board's memory. The
 * layout editor reaches one profile only - the one matrix access has been
 * verified against on a live board, see MATRIX_PROFILE - so the row carries a
 * mark for it: choosing another digit makes the board answer with that profile,
 * while the editor keeps working where it is known to work.
 */
export function createProfileSwitch(host: HTMLElement, profiles: number, h: ProfileHooks) {
  host.innerHTML = `
    <span class="context-label">Профиль</span>
    <span class="seg profile-seg" role="group" aria-label="Профиль, которым отвечает клавиатура" data-seg></span>
    <span class="profile-note" data-note role="status"></span>
  `
  const note = host.querySelector<HTMLElement>('[data-note]')!
  const buttons: HTMLButtonElement[] = []
  let busy = false
  /** the answer to the last press. It outlives the repaints around the write and
   *  then steps aside, so a standing line about the editable profile can be read
   *  again; a refusal has nowhere to step aside to, so it stays until the next
   *  press — it is the more urgent of the two. */
  let message: { text: string; kind: HintKind } | null = null
  let messageTimer = 0

  for (let i = 0; i < profiles; i++) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = String(i)
    b.dataset.index = String(i)
    b.addEventListener('click', () => void press(i))
    buttons.push(b)
    host.querySelector('[data-seg]')!.append(b)
  }

  async function press(index: number) {
    if (busy || !h.ready() || index === h.activeProfile()) return
    busy = true
    message = null
    repaint()
    window.clearTimeout(messageTimer)
    try {
      await h.switchTo(index)
      message = { text: `клавиатура отвечает ${index} ✓`, kind: 'ok' }
      messageTimer = window.setTimeout(() => {
        message = null
        repaint()
      }, 5000)
    } catch (e) {
      // switchTo reads the board back, so a refusal here is what it really runs
      message = { text: e instanceof Error ? e.message : String(e), kind: 'err' }
    } finally {
      busy = false
      repaint()
    }
  }

  function repaint() {
    const live = h.ready()
    const active = live ? h.activeProfile() : -1
    const editable = h.editableProfile()
    for (const [i, b] of buttons.entries()) {
      b.disabled = busy || !live || i === active
      b.setAttribute('aria-pressed', String(i === active))
      b.dataset.editable = String(i === editable)
      b.title =
        `Профиль ${i} · ${hotkeyOf(i)} · на клавишах Profile${i + 1}` +
        (i === editable ? ' · здесь редактор раскладки' : '')
    }
    if (busy) setHint(note, 'переключаю…', 'busy')
    else if (message) setHint(note, message.text, message.kind)
    else if (!live) setHint(note, 'не подключено', 'info')
    // 0x84 stayed quiet: say that instead of a number we do not have
    else if (active < 0) setHint(note, 'профиль не читается', 'info')
    // a pressed digit says "active" on its own: the line is here for the one
    // case where the pressed profile and the editable one are not the same
    else if (active !== editable) setHint(note, `раскладка — в профиле ${editable}`, 'warn')
    else setHint(note, '', 'info')
  }

  repaint()
  return { repaint }
}
