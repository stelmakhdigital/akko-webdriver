// Contract of the restore path: what a snapshot file may contain, what the diff
// is allowed to claim, and what a write actually leaves on the board.
import { describe, expect, it } from 'vitest'
import { AkkoClient, MagnetParam } from '../src/protocol/client'
import { MagnetismMockTransport } from '../src/device/mock'
import {
  buildSnapshot,
  diffSnapshot,
  MAG_FIELDS,
  mmToRaw,
  parseSnapshot,
  PICTURE_SLOTS,
  sectionLabel,
  snapshotNote,
  SNAPSHOT_KIND,
  SNAPSHOT_SLOTS,
  writeSnapshotSection,
  type CurrentState,
  type SnapshotFile,
} from '../src/protocol/snapshot'

const STEP = 200 // 0.005 mm, the live 5075 V5 TMR
const PAGES = 4 // 128 slots on the wire
const fast = { settleMs: 1 }
const label = (slot: number) => `K${slot}`

const dev = { model: '5075 V5 TMR', firmware: '1298', profile: 'P0', reportRateHz: 8000, rawStep: STEP }

/** Everything main.ts keeps in memory, read straight off the emulated board. */
async function readBoard(client: AkkoClient) {
  const live: Record<number, Uint16Array> = {}
  for (const f of MAG_FIELDS) live[f.param] = await client.getMagnetismArray(f.param, PAGES)
  return {
    client,
    stepMult: STEP,
    live,
    pairs: await client.listSnapPairs(),
    light: await client.getLightSetting(),
    pic: await client.getLightPicBytes(),
    kbOpt: await client.getKbOption(),
    sleep: await client.getSleepTime(),
    rate: await client.getReportRate(),
  }
}

type Board = Awaited<ReturnType<typeof readBoard>>

/** A board with all four travel arrays, pairs, light, picture, options, sleep. */
async function board() {
  const t = new MagnetismMockTransport(SNAPSHOT_SLOTS)
  t.setInitial(MagnetParam.Trigger, new Uint16Array(SNAPSHOT_SLOTS).fill(400))
  t.setInitial(MagnetParam.Release, new Uint16Array(SNAPSHOT_SLOTS).fill(500))
  t.setInitial(MagnetParam.RtTrigger, new Uint16Array(SNAPSHOT_SLOTS).fill(20))
  t.setInitial(MagnetParam.RtRelease, new Uint16Array(SNAPSHOT_SLOTS).fill(30))
  const client = new AkkoClient(t)
  return { t, client, state: () => readBoard(client) }
}

const fileFrom = (st: Board) =>
  buildSnapshot({
    device: { ...dev, reportRateHz: st.rate ?? null, rawStep: st.stepMult },
    stepMult: st.stepMult,
    live: st.live,
    pairs: st.pairs,
    light: st.light,
    pic: st.pic,
    kbOpt: st.kbOpt,
    sleep: st.sleep,
    takenAt: '2026-12-24T10:00:00.000Z',
  })

const section = (secs: ReturnType<typeof diffSnapshot>, id: string) => secs.find((s) => s.id === id)

describe('snapshot file round-trip', () => {
  it('writes and reads the same numbers, in mm', () => {
    const snap = buildSnapshot({
      device: dev,
      stepMult: STEP,
      live: {
        [MagnetParam.Trigger]: new Uint16Array(SNAPSHOT_SLOTS).fill(401),
        [MagnetParam.Release]: new Uint16Array(SNAPSHOT_SLOTS).fill(500),
        [MagnetParam.RtTrigger]: new Uint16Array(SNAPSHOT_SLOTS).fill(21),
        [MagnetParam.RtRelease]: new Uint16Array(SNAPSHOT_SLOTS).fill(30),
      },
      pairs: [{ a: 4, b: 5 }],
    })
    const parsed = parseSnapshot(JSON.stringify(snap))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.snap.kind).toBe(SNAPSHOT_KIND)
    expect(parsed.snap.magnetism.triggerMm[0]).toBeCloseTo(401 / STEP, 6)
    expect(parsed.snap.magnetism.rtDownMm[7]).toBeCloseTo(21 / STEP, 6)
    expect(parsed.snap.snapPairs).toEqual([{ a: 4, b: 5 }])
    expect(parsed.snap.magnetism.triggerMm).toHaveLength(SNAPSHOT_SLOTS)
  })

  it('keeps mm at three decimals so a raw value never drifts on re-read', () => {
    const snap = buildSnapshot({
      device: dev,
      stepMult: STEP,
      live: {
        [MagnetParam.Trigger]: Uint16Array.from({ length: SNAPSHOT_SLOTS }, (_, i) => 300 + i),
        [MagnetParam.Release]: new Uint16Array(SNAPSHOT_SLOTS).fill(500),
        [MagnetParam.RtTrigger]: new Uint16Array(SNAPSHOT_SLOTS).fill(20),
        [MagnetParam.RtRelease]: new Uint16Array(SNAPSHOT_SLOTS).fill(30),
      },
      pairs: [],
    })
    const parsed = parseSnapshot(JSON.stringify(snap))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    for (let slot = 0; slot < SNAPSHOT_SLOTS; slot++)
      expect(mmToRaw(parsed.snap.magnetism.triggerMm[slot]!, STEP)).toBe(300 + slot)
  })

  it('refuses to export a board whose arrays were not all read', () => {
    // an unread Release would otherwise come back as 128 zeros on restore
    expect(() =>
      buildSnapshot({
        device: dev,
        stepMult: STEP,
        live: { [MagnetParam.Trigger]: new Uint16Array(SNAPSHOT_SLOTS).fill(400) },
        pairs: [],
      }),
    ).toThrow(/Отпускание/)
  })

  it('reports the file as unusable rather than guessing', () => {
    const bad = (file: unknown, wants: string) => {
      const r = parseSnapshot(typeof file === 'string' ? file : JSON.stringify(file))
      expect(r.ok).toBe(false)
      if (r.ok) return
      expect(r.error).toContain(wants)
    }
    const base = () => ({
      kind: SNAPSHOT_KIND,
      magnetism: {
        triggerMm: new Array(SNAPSHOT_SLOTS).fill(2),
        releaseMm: new Array(SNAPSHOT_SLOTS).fill(2),
        rtDownMm: new Array(SNAPSHOT_SLOTS).fill(2),
        rtUpMm: new Array(SNAPSHOT_SLOTS).fill(2),
      },
    })
    const mag = (over: Record<string, unknown> = {}) => ({ ...base(), ...over })
    const mags = (over: Record<string, unknown>) => ({ ...base(), magnetism: { ...base().magnetism, ...over } })
    bad('{', 'JSON')
    bad([1, 2], 'не объект')
    bad({ kind: 'akko-other' }, 'это не снимок Akko 5075 V5')
    bad({ kind: SNAPSHOT_KIND }, 'magnetism')
    bad(mags({ triggerMm: [1, 2, 3] }), 'нужно 128')
    bad(mags({ rtUpMm: '0.15' }), 'в снимке нет rtUpMm')
    bad(mags({ releaseMm: new Array(SNAPSHOT_SLOTS).fill('2') }), 'числами в мм')
    bad(mag({ picture: new Array(300).fill(0) }), '384 байт')
    bad(mag({ snapPairs: [{ a: 0, b: 999 }] }), 'слот вне 0..127')
    bad(mag({ snapPairs: ['1:2'] }), 'ожидается пара')
    bad(mag({ snapPairs: 'not a list' }), 'списком пар')
  })

  it('forgives a device block it does not understand', () => {
    const r = parseSnapshot(JSON.stringify({ ...mag(), device: { rawStep: -1 } }))
    expect(r.ok && r.snap.device.rawStep).toBe(200)
    expect(r.ok && r.snap.device.model).toBe(null)
  })
})

const mag = (): SnapshotFile => ({
  kind: SNAPSHOT_KIND,
  takenAt: '',
  device: dev,
  magnetism: {
    triggerMm: new Array(SNAPSHOT_SLOTS).fill(2),
    releaseMm: new Array(SNAPSHOT_SLOTS).fill(2.5),
    rtDownMm: new Array(SNAPSHOT_SLOTS).fill(0.1),
    rtUpMm: new Array(SNAPSHOT_SLOTS).fill(0.15),
  },
  snapPairs: [],
  light: null,
  picture: null,
  kbOption: null,
  sleep: null,
})

/** A board read in full, holding exactly what mag() describes. */
const fullBoard = (): CurrentState => ({
  stepMult: STEP,
  live: {
    [MagnetParam.Trigger]: new Uint16Array(SNAPSHOT_SLOTS).fill(400),
    [MagnetParam.Release]: new Uint16Array(SNAPSHOT_SLOTS).fill(500),
    [MagnetParam.RtTrigger]: new Uint16Array(SNAPSHOT_SLOTS).fill(20),
    [MagnetParam.RtRelease]: new Uint16Array(SNAPSHOT_SLOTS).fill(30),
  },
  pairs: [],
  light: { type: 'LightAlwaysOn', speed: 3, bright: 4, option: 0, rgb: 0x00ff00, dazzle: false },
  pic: new Uint8Array(SNAPSHOT_SLOTS * 3),
  kbOpt: { system: 'win', fnIndex: 0, winLock: false, rtStabMs: 0, wasdSwap: false },
  sleep: { timeBt: 120, time24: 120, deepBt: 780, deep24: 780 },
  rate: 8000,
})

describe('snapshot diff', () => {
  it('says nothing when the board already matches the file', () => {
    const board = fullBoard()
    const snap = mag()
    snap.light = board.light!
    snap.picture = Array.from(board.pic!)
    snap.kbOption = board.kbOpt!
    snap.sleep = board.sleep!
    expect(diffSnapshot(snap, board, label)).toEqual([])
  })

  it('names the keys whose actuation point would move', () => {
    const snap = mag()
    snap.magnetism.triggerMm[2] = 1.5
    snap.magnetism.triggerMm[77] = 3
    const secs = diffSnapshot(snap, fullBoard(), label)
    const sec = section(secs, 'mag:trigger')!
    expect(sec.label).toBe('Точка активации')
    expect(sec.detail).toBe('2 клавиш')
    expect(sec.rows).toEqual([
      { what: 'K2', from: '2.00 мм', to: '1.50 мм' },
      { what: 'K77', from: '2.00 мм', to: '3.00 мм' },
    ])
    expect(secs).toHaveLength(1)
  })

  it('drops a change the board cannot represent anyway', () => {
    const snap = mag()
    snap.magnetism.triggerMm[0] = 2.0024 // rounds to raw 400 on this board
    expect(diffSnapshot(snap, fullBoard(), label)).toEqual([])
  })

  it('counts snap pairs in both directions', () => {
    const snap = mag()
    snap.snapPairs = [{ a: 10, b: 11 }]
    const board = { ...fullBoard(), pairs: [{ a: 20, b: 21 }] }
    expect(section(diffSnapshot(snap, board, label), 'snap')!.rows).toEqual([
      { what: 'K10 ↔ K11', from: 'без пары', to: 'snap-пара' },
      { what: 'K20 ↔ K21', from: 'snap-пара', to: 'без пары' },
    ])
  })

  it('reads a pair written the other way round as the same pair', () => {
    const snap = mag()
    snap.snapPairs = [{ a: 11, b: 10 }]
    expect(diffSnapshot(snap, { ...fullBoard(), pairs: [{ a: 10, b: 11 }] }, label)).toEqual([])
  })

  it('lists a section it could not read instead of writing it in the dark', () => {
    const snap = mag()
    snap.light = { type: 'LightBreath', speed: 1, bright: 1, option: 0, rgb: 0, dazzle: false }
    const board: CurrentState = { stepMult: STEP, live: {}, pairs: [] }
    const rows = section(diffSnapshot(snap, board, label), 'light')!.rows
    expect(rows.every((r) => r.from === 'нет данных')).toBe(true)
    expect(rows.map((r) => r.to)).toEqual(['Дыхание', '1', '1', '0', '#000000', 'выкл'])
  })

  it('describes lighting, colours, options, sleep and rate as their own sections', () => {
    const snap = mag()
    snap.light = { type: 'LightMeteor', speed: 3, bright: 2, option: 0, rgb: 0xff0000, dazzle: false }
    snap.picture = new Array(SNAPSHOT_SLOTS * 3).fill(255)
    snap.kbOption = { system: 'mac', fnIndex: 0, winLock: true, rtStabMs: 50, wasdSwap: false }
    snap.sleep = { timeBt: 30, time24: 30, deepBt: 60, deep24: 60 }
    const board = { ...fullBoard(), rate: 1000, light: undefined }
    const secs = diffSnapshot(snap, board, label)
    expect(secs.map((x) => x.id)).toEqual(['light', 'picture', 'kboption', 'sleep', 'rate'])
    const light = section(secs, 'light')!
    const pic = section(secs, 'picture')!
    const opt = section(secs, 'kboption')!
    const sleep = section(secs, 'sleep')!
    const rate = section(secs, 'rate')!
    expect(light.rows[0]).toEqual({ what: 'Эффект', from: 'нет данных', to: 'Метеоры' })
    expect(light.rows).toHaveLength(6)
    // the file is all white, the board all black: every storable key differs
    expect(pic.detail).toBe(`${PICTURE_SLOTS} клавиш`)
    // only the values that actually differ are listed: Fn-слой and WASD match
    expect(opt.rows.map((r) => r.what)).toEqual(['Система', 'Бlok Win', 'Стабильность RT'])
    expect(sleep.rows).toHaveLength(4)
    expect(sleep.rows[0]).toEqual({ what: 'Сон 2.4 ГГц', from: '120 мин', to: '30 мин' })
    expect(rate.rows).toEqual([{ what: 'Частота', from: '1000 Гц', to: '8000 Гц' }])
  })

  it('renders an unknown KBOPTION system as неизвестна', () => {
    const snap = mag()
    const board = fullBoard()
    snap.kbOption = { ...board.kbOpt!, system: undefined }
    const rows = section(diffSnapshot(snap, board, label), 'kboption')!.rows
    expect(rows).toContainEqual({ what: 'Система', from: 'win', to: 'неизвестна' })
  })

  it('explains where the file came from when the step differs', () => {
    const snap = mag()
    snap.takenAt = '2026-12-20T08:30:00.000Z'
    snap.device = { ...dev, rawStep: 100 }
    const notes = snapshotNote(snap, fullBoard())
    expect(notes[0]).toBe('снимок от 2026-12-20 08:30')
    expect(notes[1]).toBe('прошивка 1298')
    expect(notes[2]).toBe('шаг в файле 0.01 мм — пересчитаю в 0.005 мм')
    // the same step is worth stating too: it is what the mm numbers mean
    snap.device = { ...dev, rawStep: STEP }
    expect(snapshotNote(snap, fullBoard())[2]).toBe('шаг 0.005 мм')
  })
})

describe('applying a snapshot to a board', () => {
  it('restores every section it is given', async () => {
    const { client, state } = await board()
    const before = await state()
    const snap = fileFrom(before)
    expect(snap.magnetism.triggerMm[0]).toBeCloseTo(2, 6)

    // damage: values, a pair, the effect, options, sleep, rate
    const moved = before.live[MagnetParam.Trigger]!.slice()
    moved[3] = 200
    moved[40] = 600
    await client.setMagnetismSlots(MagnetParam.Trigger, moved, before.live[MagnetParam.Trigger]!, fast)
    await client.setSnapPair(10, 11, fast)
    await client.setLightSetting({ type: 'LightBreath', speed: 1, bright: 1, option: 0, rgb: 0x0000ff, dazzle: false }, fast)
    await client.setKbOption({ system: 'win', fnIndex: 0, winLock: true, rtStabMs: 75, wasdSwap: true }, fast)
    await client.setSleepTime({ timeBt: 15, time24: 15, deepBt: 20, deep24: 20 }, fast)
    expect(await client.setReportRate(1000, fast)).toBe(true)

    for (const id of ['mag:trigger', 'snap', 'light', 'kboption', 'sleep', 'rate'])
      expect(await writeSnapshotSection(await state(), snap, id, PAGES, fast), id).toBe(true)

    const after = await state()
    expect(after.live[MagnetParam.Trigger]).toEqual(before.live[MagnetParam.Trigger])
    expect(after.pairs).toEqual([])
    expect(after.light?.type).toBe('LightAlwaysOn')
    expect(after.kbOpt).toEqual(before.kbOpt)
    expect(after.sleep).toEqual(before.sleep)
    expect(after.rate).toBe(8000)
  })

  it('restores per-key colours and the other three travel arrays', async () => {
    const { state } = await board()
    const before = await state()
    const snap = fileFrom(before)
    snap.magnetism.releaseMm[1] = 1.2
    snap.magnetism.rtDownMm[2] = 0.25
    snap.magnetism.rtUpMm[3] = 0.35
    snap.picture = Array.from({ length: SNAPSHOT_SLOTS * 3 }, (_, i) => (i % 7) + 1)

    for (const id of ['mag:release', 'mag:rtdown', 'mag:rtup', 'picture'])
      expect(await writeSnapshotSection(await state(), snap, id, PAGES, fast), id).toBe(true)

    const after = await state()
    expect(after.live[MagnetParam.Release]![1]).toBe(240)
    expect(after.live[MagnetParam.RtTrigger]![2]).toBe(50)
    expect(after.live[MagnetParam.RtRelease]![3]).toBe(70)
    expect(Array.from(after.pic!).slice(0, 21)).toEqual(snap.picture!.slice(0, 21))
    // keys 127-128 have no colour store: they must not fail the write
    expect(Array.from(after.pic!).slice(PICTURE_SLOTS * 3)).toEqual([0, 0, 0, 0, 0, 0])
    expect(after.live[MagnetParam.Trigger]).toEqual(before.live[MagnetParam.Trigger])
  })

  it('rewrites an existing pair into the one the file holds', async () => {
    const { client, state } = await board()
    await client.setSnapPair(10, 11, fast)
    const snap = fileFrom({ ...(await state()), pairs: [{ a: 30, b: 31 }] })
    expect(await writeSnapshotSection(await state(), snap, 'snap', PAGES, fast)).toBe(true)
    expect((await state()).pairs).toEqual([{ a: 30, b: 31 }])
  })

  it('refuses a section the file says nothing about', async () => {
    const { state } = await board()
    const snap = fileFrom(await state())
    snap.light = null
    snap.picture = null
    expect(await writeSnapshotSection(await state(), snap, 'light', PAGES, fast)).toBe(false)
    expect(await writeSnapshotSection(await state(), snap, 'picture', PAGES, fast)).toBe(false)
    expect(await writeSnapshotSection(await state(), snap, 'nonsense', PAGES, fast)).toBe(false)
  })

  it('leaves the caller holding the read-back, not the wish', async () => {
    const { client, state } = await board()
    const snap = fileFrom(await state())
    const target = await state()
    await writeSnapshotSection(target, snap, 'mag:trigger', PAGES, fast)
    // the caller's state object is what the UI paints: it must carry the answer
    const onBoard = (await client.getMagnetismArray(MagnetParam.Trigger, PAGES))[0]
    expect(target.live[MagnetParam.Trigger]![0]).toBe(onBoard)
    expect(target.live[MagnetParam.Trigger]).not.toBe(snap.magnetism.triggerMm as unknown as Uint16Array)
  })

  it('names every section it can write', () => {
    expect(sectionLabel('mag:rtup')).toBe('Rapid trigger вверх')
    expect(sectionLabel('picture')).toBe('Цвета клавиш')
    expect(sectionLabel('rate')).toBe('Частота опроса')
    expect(sectionLabel('unknown')).toBe('unknown')
  })
})
