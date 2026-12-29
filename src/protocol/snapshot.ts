/** Snapshot of what the board reports, plus the diff that makes it restorable.
 *
 *  Export and import live in one file on purpose: a file this page writes must
 *  always be readable by this page. Without that, the only way back from a bad
 *  write is rebuilding the config by hand in Akko Cloud, and the tool has no
 *  undo for anything it puts into the keyboard's memory.
 */
import { MagnetParam, type AkkoClient, type KbOption, type SleepTime } from './client'
import { LIGHT_LAYOUT, type LightSetting } from './light'

export const SNAPSHOT_KIND = 'akko-5075-v5-tmr-snapshot'
/** the magnetic array is 128 slots wide on this family */
export const SNAPSHOT_SLOTS = 128
/** ...but the colour store only reaches 126 keys: the official app sends 378 B
 *  per layer and anything past that reads back as 0, on every board of this
 *  family. A snapshot file still carries 128 slots, so a future board that does
 *  store all 128 can be restored without changing the file format. */
export const PICTURE_SLOTS = 126

export interface SnapDevice {
  model: string | null
  firmware: string | null
  profile: string | null
  reportRateHz: number | null
  /** wire units per mm on the firmware that produced the file */
  rawStep: number
}

export interface SnapshotFile {
  kind: typeof SNAPSHOT_KIND
  takenAt: string
  device: SnapDevice
  magnetism: {
    triggerMm: number[]
    releaseMm: number[]
    rtDownMm: number[]
    rtUpMm: number[]
  }
  snapPairs: Array<{ a: number; b: number }>
  light: LightSetting | null
  /** user picture, RGB per slot (128*3) */
  picture: number[] | null
  kbOption: KbOption | null
  sleep: SleepTime | null
}

/** Which magnetic parameter each mm array carries, and what to call it. */
export const MAG_FIELDS = [
  { key: 'triggerMm', param: MagnetParam.Trigger, id: 'mag:trigger', label: 'Точка активации' },
  { key: 'releaseMm', param: MagnetParam.Release, id: 'mag:release', label: 'Отпускание' },
  { key: 'rtDownMm', param: MagnetParam.RtTrigger, id: 'mag:rtdown', label: 'Rapid trigger вниз' },
  { key: 'rtUpMm', param: MagnetParam.RtRelease, id: 'mag:rtup', label: 'Rapid trigger вверх' },
] as const

export type MagKey = (typeof MAG_FIELDS)[number]['key']

/** One value the board would change, in the words a person reads. */
export interface DiffRow {
  /** short subject: key label or field name */
  what: string
  from: string
  to: string
}

/** A group the user can choose to write or leave alone. */
export interface DiffSection {
  id: string
  label: string
  /** what applying it touches, e.g. "12 клавиш" or "весь эффект" */
  detail: string
  rows: DiffRow[]
}

/** What the board reports right now, in wire units. */
export interface CurrentState {
  stepMult: number
  live: Record<number, Uint16Array>
  pairs: Array<{ a: number; b: number }>
  light?: LightSetting
  pic?: Uint8Array
  kbOpt?: KbOption
  sleep?: SleepTime
  rate?: number
}

export interface SnapshotInput {
  device: SnapDevice
  stepMult: number
  live: Record<number, Uint16Array>
  pairs: Array<{ a: number; b: number }>
  light?: LightSetting
  pic?: Uint8Array
  kbOpt?: KbOption
  sleep?: SleepTime
  takenAt?: string
}

const toMm = (raw: Uint16Array | undefined, step: number) =>
  Array.from(raw ?? [], (v) => Number((v / step).toFixed(3)))

/** Everything is stored in mm: raw units mean nothing across firmwares (a
 *  0.005 mm board and a 0.1 mm board disagree on every integer), while mm is
 *  what the sliders show and what the user reasons in.
 *
 *  A missing array is a bug in the caller, not a gap in the file: refusing here
 *  keeps an unread parameter from turning into 128 zeros that a later restore
 *  would write back as a real config. */
export function buildSnapshot(i: SnapshotInput): SnapshotFile {
  const magnetism: SnapshotFile['magnetism'] = { triggerMm: [], releaseMm: [], rtDownMm: [], rtUpMm: [] }
  for (const f of MAG_FIELDS) {
    const raw = i.live[f.param]
    if (!raw || raw.length < SNAPSHOT_SLOTS)
      throw new Error(`снимок не собрать: нет массива ${f.label} (${SNAPSHOT_SLOTS} клавиш)`)
    magnetism[f.key] = toMm(raw, i.stepMult)
  }
  return {
    kind: SNAPSHOT_KIND,
    takenAt: i.takenAt ?? new Date().toISOString(),
    device: i.device,
    magnetism,
    snapPairs: i.pairs.map((p) => ({ a: p.a, b: p.b })),
    light: i.light ? { ...i.light } : null,
    picture: i.pic ? Array.from(i.pic) : null,
    kbOption: i.kbOpt ? { ...i.kbOpt } : null,
    sleep: i.sleep ? { ...i.sleep } : null,
  }
}

export type Parsed = { ok: true; snap: SnapshotFile } | { ok: false; error: string }

const isNumArray = (v: unknown, min: number): v is number[] =>
  Array.isArray(v) && v.length >= min && v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)

const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** Validates shape hard enough to refuse a file that would write nonsense into
 *  128 slots, but stays silent about values (a 0.02 mm actuation is the user's
 *  business; the device itself is the last authority on whether it is legal). */
export function parseSnapshot(text: string): Parsed {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'файл не читается как JSON' }
  }
  if (!obj(raw)) return { ok: false, error: 'внутри файла не объект' }
  if (raw.kind !== SNAPSHOT_KIND)
    return { ok: false, error: `это не снимок Akko 5075 V5 (kind: ${String(raw.kind ?? 'отсутствует')})` }
  if (!obj(raw.magnetism)) return { ok: false, error: 'в снимке нет секции magnetism' }

  const mag = raw.magnetism
  for (const f of MAG_FIELDS) {
    const arr = mag[f.key]
    if (!Array.isArray(arr)) return { ok: false, error: `в снимке нет ${f.key}` }
    if (arr.length < SNAPSHOT_SLOTS)
      return { ok: false, error: `${f.label}: ${arr.length} значений, нужно ${SNAPSHOT_SLOTS} — снимок от другой модели` }
    if (!isNumArray(arr, SNAPSHOT_SLOTS)) return { ok: false, error: `${f.label}: значения должны быть числами в мм` }
  }

  const pairs: Array<{ a: number; b: number }> = []
  if (raw.snapPairs !== undefined) {
    if (!Array.isArray(raw.snapPairs)) return { ok: false, error: 'snapPairs должен быть списком пар' }
    for (const p of raw.snapPairs) {
      if (!obj(p) || typeof p.a !== 'number' || typeof p.b !== 'number')
        return { ok: false, error: 'snapPairs: ожидается пара {a, b} с номерами слотов' }
      if (p.a < 0 || p.b < 0 || p.a >= SNAPSHOT_SLOTS || p.b >= SNAPSHOT_SLOTS)
        return { ok: false, error: `snapPairs: слот вне 0..${SNAPSHOT_SLOTS - 1}` }
      pairs.push({ a: p.a, b: p.b })
    }
  }

  let picture: number[] | null = null
  if (raw.picture != null) {
    if (!isNumArray(raw.picture, SNAPSHOT_SLOTS * 3) || (raw.picture as number[]).length !== SNAPSHOT_SLOTS * 3)
      return { ok: false, error: `picture должна быть списком из ${SNAPSHOT_SLOTS * 3} байт RGB` }
    picture = raw.picture as number[]
  }

  const dev = obj(raw.device) ? raw.device : {}
  return {
    ok: true,
    snap: {
      kind: SNAPSHOT_KIND,
      takenAt: typeof raw.takenAt === 'string' ? raw.takenAt : '',
      device: {
        model: dev.model == null ? null : String(dev.model),
        firmware: dev.firmware == null ? null : String(dev.firmware),
        profile: dev.profile == null ? null : String(dev.profile),
        reportRateHz: typeof dev.reportRateHz === 'number' ? dev.reportRateHz : null,
        rawStep: typeof dev.rawStep === 'number' && dev.rawStep > 0 ? dev.rawStep : 200,
      },
      magnetism: {
        triggerMm: mag.triggerMm as number[],
        releaseMm: mag.releaseMm as number[],
        rtDownMm: mag.rtDownMm as number[],
        rtUpMm: mag.rtUpMm as number[],
      },
      snapPairs: pairs,
      light: obj(raw.light) ? (raw.light as unknown as LightSetting) : null,
      picture,
      kbOption: obj(raw.kbOption) ? (raw.kbOption as unknown as KbOption) : null,
      sleep: obj(raw.sleep) ? (raw.sleep as unknown as SleepTime) : null,
    },
  }
}

/** mm in the file -> wire units for the firmware the board runs now. */
export const mmToRaw = (mm: number, step: number) => Math.round(mm * step)

const mmText = (mm: number) => `${mm.toFixed(2)} мм`

/** One compared value. `have === undefined` means the board was never read for
 *  this part: the review still lists it, as "нет данных", rather than hiding a
 *  write the user could not see coming. */
const field = (what: string, have: string | undefined, want: string): DiffRow | null =>
  have === undefined || have !== want ? { what, from: have ?? 'нет данных', to: want } : null

const rows = (...r: Array<DiffRow | null>) => r.filter((x): x is DiffRow => x !== null)

/** Compares two whole settings rendered as ordered "label: value" pairs, so a
 *  section shows every field the user can see in the UI, in the UI's order. */
const pairRows = (
  want: ReadonlyArray<readonly [string, string]>,
  have: ReadonlyArray<readonly [string, string]> | undefined,
): DiffRow[] =>
  rows(...want.map(([what, to]) => field(what, have?.find((h) => h[0] === what)?.[1], to)))
const rgbText = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`

const effectLabel = (type: string) => LIGHT_LAYOUT.find((l) => l.type === type)?.label ?? type

/** Only report a change when it survives the step the board actually has: a
 *  file written by a 0.005 mm firmware and opened on a 0.1 mm one differs in
 *  every slot otherwise, and the user would be asked to review 512 no-ops. */
function magnetRows(
  fileMm: number[],
  currentRaw: Uint16Array | undefined,
  step: number,
  labelOf: (slot: number) => string,
): DiffRow[] {
  const rows: DiffRow[] = []
  for (let slot = 0; slot < SNAPSHOT_SLOTS; slot++) {
    const to = mmToRaw(fileMm[slot] ?? 0, step)
    const from = currentRaw?.[slot]
    if (from === undefined || from === to) continue
    rows.push({ what: labelOf(slot), from: mmText(from / step), to: mmText(to / step) })
  }
  return rows
}

const pairKey = (p: { a: number; b: number }) => (p.a < p.b ? `${p.a}:${p.b}` : `${p.b}:${p.a}`)

const lightText = (l: LightSetting) =>
  [
    ['Эффект', effectLabel(l.type)],
    ['Скорость', String(l.speed)],
    ['Яркость', String(l.bright)],
    ['Вариант', String(l.option)],
    ['Цвет', rgbText((l.rgb >> 16) & 255, (l.rgb >> 8) & 255, l.rgb & 255)],
    ['Радужный', l.dazzle ? 'вкл' : 'выкл'],
  ] as const

function lightRows(want: LightSetting | null, have: LightSetting | undefined): DiffRow[] {
  if (!want) return []
  return pairRows(lightText(want), have && lightText(have))
}

const OPTION_LABELS: Record<keyof KbOption, string> = {
  system: 'Система',
  fnIndex: 'Fn-слой',
  winLock: 'Бlok Win',
  rtStabMs: 'Стабильность RT',
  wasdSwap: 'WASD ↔ стрелки',
}

const optionText = (o: KbOption) =>
  [
    [OPTION_LABELS.system, o.system ?? 'неизвестна'],
    [OPTION_LABELS.fnIndex, String(o.fnIndex)],
    [OPTION_LABELS.winLock, o.winLock ? 'вкл' : 'выкл'],
    [OPTION_LABELS.rtStabMs, `${o.rtStabMs} мс`],
    [OPTION_LABELS.wasdSwap, o.wasdSwap ? 'вкл' : 'выкл'],
  ] as const

function optionRows(want: KbOption | null, have: KbOption | undefined): DiffRow[] {
  if (!want) return []
  return pairRows(optionText(want), have && optionText(have))
}

const sleepText = (t: SleepTime) =>
  [
    ['Сон 2.4 ГГц', `${t.time24} мин`],
    ['Сон Bluetooth', `${t.timeBt} мин`],
    ['Глубокий сон 2.4', `${t.deep24} мин`],
    ['Глубокий сон BT', `${t.deepBt} мин`],
  ] as const

function sleepRows(want: SleepTime | null, have: SleepTime | undefined): DiffRow[] {
  if (!want) return []
  return pairRows(sleepText(want), have && sleepText(have))
}

function pictureRows(want: number[] | null, have: Uint8Array | undefined, labelOf: (s: number) => string): DiffRow[] {
  if (!want) return []
  if (!have) return [{ what: 'Цвета клавиш', from: 'нет данных', to: `${PICTURE_SLOTS} клавиш из снимка` }]
  const out: DiffRow[] = []
  for (let slot = 0; slot < PICTURE_SLOTS; slot++) {
    const i = slot * 3
    if (have[i] === want[i] && have[i + 1] === want[i + 1] && have[i + 2] === want[i + 2]) continue
    out.push({
      what: labelOf(slot),
      from: rgbText(have[i] ?? 0, have[i + 1] ?? 0, have[i + 2] ?? 0),
      to: rgbText(want[i]!, want[i + 1]!, want[i + 2]!),
    })
  }
  return out
}

/** What would change if this file were written onto what the board reports now.
 *  The caller owns the writing; this only describes it. */
export function diffSnapshot(
  snap: SnapshotFile,
  cur: CurrentState,
  labelOf: (slot: number) => string,
): DiffSection[] {
  const sections: DiffSection[] = []

  for (const f of MAG_FIELDS) {
    const rows = magnetRows(snap.magnetism[f.key], cur.live[f.param], cur.stepMult, labelOf)
    if (rows.length) sections.push({ id: f.id, label: f.label, detail: `${rows.length} клавиш`, rows })
  }

  const have = new Map(cur.pairs.map((p) => [pairKey(p), p]))
  const want = new Map(snap.snapPairs.map((p) => [pairKey(p), p]))
  const snapRows: DiffRow[] = []
  for (const [k, p] of want)
    if (!have.has(k)) snapRows.push({ what: `${labelOf(p.a)} ↔ ${labelOf(p.b)}`, from: 'без пары', to: 'snap-пара' })
  for (const [k, p] of have)
    if (!want.has(k)) snapRows.push({ what: `${labelOf(p.a)} ↔ ${labelOf(p.b)}`, from: 'snap-пара', to: 'без пары' })
  if (snapRows.length)
    sections.push({ id: 'snap', label: 'SOCD / Snap-пары', detail: `${snapRows.length} изменений`, rows: snapRows })

  const lRows = lightRows(snap.light, cur.light)
  if (lRows.length) sections.push({ id: 'light', label: 'Эффект подсветки', detail: 'общие настройки', rows: lRows })

  const pRows = pictureRows(snap.picture, cur.pic, labelOf)
  if (pRows.length) sections.push({ id: 'picture', label: 'Цвета клавиш', detail: `${pRows.length} клавиш`, rows: pRows })

  const oRows = optionRows(snap.kbOption, cur.kbOpt)
  if (oRows.length) sections.push({ id: 'kboption', label: 'Системные настройки', detail: 'клавиатура целиком', rows: oRows })

  const sRows = sleepRows(snap.sleep, cur.sleep)
  if (sRows.length) sections.push({ id: 'sleep', label: 'Таймеры сна', detail: 'клавиатура целиком', rows: sRows })

  if (snap.device.reportRateHz) {
    const row = field('Частота', cur.rate ? `${cur.rate} Гц` : undefined, `${snap.device.reportRateHz} Гц`)
    if (row) sections.push({ id: 'rate', label: 'Частота опроса', detail: 'клавиатура целиком', rows: [row] })
  }

  return sections
}

/** How the file was produced, in one line under the diff. A snapshot from other
 *  firmware is still usable (mm survive the step), but the user should know. */
export function snapshotNote(snap: SnapshotFile, cur: CurrentState): string[] {
  const notes: string[] = []
  if (snap.takenAt) notes.push(`снимок от ${snap.takenAt.replace('T', ' ').slice(0, 16)}`)
  if (snap.device.firmware) notes.push(`прошивка ${snap.device.firmware}`)
  notes.push(
    snap.device.rawStep === cur.stepMult
      ? `шаг ${1 / cur.stepMult} мм`
      : `шаг в файле ${1 / snap.device.rawStep} мм — пересчитаю в ${1 / cur.stepMult} мм`,
  )
  return notes
}

/** The parts of a board a snapshot can carry. Everything on this list is
 *  addressable per key or wholesale, and nothing else is in the file. */
export const SNAPSHOT_SECTION_IDS = [
  'mag:trigger',
  'mag:release',
  'mag:rtdown',
  'mag:rtup',
  'snap',
  'light',
  'picture',
  'kboption',
  'sleep',
  'rate',
] as const

export type SnapshotSectionId = (typeof SNAPSHOT_SECTION_IDS)[number]

/** What a write may change on the board, and where the read-back lands. Passed
 *  in rather than copied: the caller's state object is the one the UI paints. */
export interface SnapshotTarget {
  client: AkkoClient
  stepMult: number
  live: Record<number, Uint16Array>
  pairs: Array<{ a: number; b: number }>
  light?: LightSetting
  pic?: Uint8Array
  kbOpt?: KbOption
  sleep?: SleepTime
  rate?: number
}

type MagField = (typeof MAG_FIELDS)[number]
const MAG_BY_ID: Map<string, MagField> = new Map(MAG_FIELDS.map((f) => [f.id as string, f] as [string, MagField]))

/** Applies one section and puts the board's answer back into `t`.
 *
 *  Every branch finishes with a read-back: the board normalises values it does
 *  not like, and a restore that reported what it *wanted* to write would be
 *  lying about the state of the keyboard.
 *
 *  `settleMs` exists for tests against the emulator; on hardware the defaults
 *  are the ones the official app uses, and shortening them loses writes. */
export async function writeSnapshotSection(
  t: SnapshotTarget,
  snap: SnapshotFile,
  id: string,
  pages: number,
  opts?: { settleMs?: number },
): Promise<boolean> {
  const mag = MAG_BY_ID.get(id)
  if (mag) {
    const current = t.live[mag.param] ?? new Uint16Array(SNAPSHOT_SLOTS)
    const desired = current.slice()
    for (let i = 0; i < desired.length; i++) desired[i] = mmToRaw(snap.magnetism[mag.key][i] ?? 0, t.stepMult)
    await t.client.setMagnetismSlots(mag.param, desired, current, opts)
    t.live[mag.param] = await t.client.getMagnetismArray(mag.param, pages)
    return true
  }

  if (id === 'snap') {
    const have = new Map(t.pairs.map((p) => [pairKey(p), p]))
    const want = new Map(snap.snapPairs.map((p) => [pairKey(p), p]))
    for (const [, p] of have) if (!want.has(pairKey(p))) await t.client.clearSnapPair(p.a, p.b, opts)
    for (const [, p] of want) if (!have.has(pairKey(p))) await t.client.setSnapPair(p.a, p.b, opts)
    t.pairs = await t.client.listSnapPairs()
    return true
  }

  if (id === 'light' && snap.light) {
    await t.client.setLightSetting(snap.light, opts)
    t.light = (await t.client.getLightSetting()) ?? snap.light
    return true
  }

  if (id === 'picture' && snap.picture) {
    // beyond key 126 the store does not exist; writing there would fail the
    // read-back check and stop a restore the user did not ask to stop
    const bytes = new Uint8Array(SNAPSHOT_SLOTS * 3)
    bytes.set(new Uint8Array(snap.picture).subarray(0, PICTURE_SLOTS * 3))
    // the verified read-back the write returns is the board's state; a second
    // read right after the write could come back stale through the radio relay
    t.pic = await t.client.setLightPicBytes(bytes, opts)
    return true
  }

  if (id === 'kboption' && snap.kbOption) {
    await t.client.setKbOption(snap.kbOption, opts)
    t.kbOpt = await t.client.getKbOption()
    return true
  }

  if (id === 'sleep' && snap.sleep) {
    await t.client.setSleepTime(snap.sleep, opts)
    t.sleep = await t.client.getSleepTime()
    return true
  }

  if (id === 'rate' && snap.device.reportRateHz) {
    const ok = await t.client.setReportRate(snap.device.reportRateHz, opts)
    t.rate = ok ? snap.device.reportRateHz : undefined
    return ok
  }

  return false // the file carries nothing for this section
}

/** Human name of a section, for progress lines and failure reports. */
export function sectionLabel(id: string): string {
  return MAG_BY_ID.get(id)?.label ?? diffLabel(id)
}

const STATIC_LABELS: Record<string, string> = {
  snap: 'SOCD / Snap-пары',
  light: 'Эффект подсветки',
  picture: 'Цвета клавиш',
  kboption: 'Системные настройки',
  sleep: 'Таймеры сна',
  rate: 'Частота опроса',
}

function diffLabel(id: string) {
  return STATIC_LABELS[id] ?? id
}
