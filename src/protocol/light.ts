/** RGB lighting for the RY5088 family (FEA_CMD_SET/GET_LEDPARAM 0x07/0x87,
 *  user picture 0x0c/0x8c). Mirrors setLightSetting/getLightSetting/_setLightPic
 *  of the 295b1b1f class `t` with the ca6eb213 class `i` overrides that our
 *  J8 model (id 3800) actually inherits: DAZZLE=7, NORMAL=8,
 *  26-entry LightList and the per-model lightLayout (`ge`) driving the UI.
 *  MAXSPEED is the class `t` value (4): class `i` does NOT override it —
 *  the 3 belongs to `u0 extends i` (ry5088_k0026), a different model. */

/** Wire effect index (t.LightList, 26 entries). */
export const LIGHT_EFFECTS = [
  'LightOff', 'LightAlwaysOn', 'LightBreath', 'LightNeon', 'LightWave',
  'LightRipple', 'LightRaindrop', 'LightSnake', 'LightPressAction', 'LightConverage',
  'LightSineWave', 'LightKaleidoscope', 'LightLineWave', 'LightUserPicture', 'LightLaser',
  'LightCircleWave', 'LightDazzing', 'LightRainDown', 'LightMeteor', 'LightPressActionOff',
  'LightMusicFollow3', 'LightScreenColor', 'LightMusicFollow2', 'LightTrain', 'LightFireWorks',
  'LightUserColor',
] as const
export type LightEffect = (typeof LIGHT_EFFECTS)[number]

/** Class `t` MAXSPEED, which class `i` and our J8 inherit unchanged. */
export const LIGHT_MAX_SPEED = 4
/** Class `i` mode nibbles: 7 = dazzle, 8 = solid rgb (0..6 = palette colour). */
const MODE_DAZZLE = 7
const MODE_NORMAL = 8
/** Class `i` COMMONCOLOR: low nibble 0..6 pins the effect to this colour. */
const OPTION_COLOR: Record<number, number> = {
  0: 0xff0000, 1: 0x00ff00, 2: 0x0000ff, 3: 0xffcc00,
  4: 0x7700ff, 5: 0xffff00, 6: 0xffffff,
}
const WHITE = 0xffffff
const NEAR_WHITE = 0xfafffa // 16449530: wire encoding of pure white

/** UI metadata = lightLayout `ge` of model 3800 (order as shown officially). */
export interface LightMeta {
  type: LightEffect
  label: string
  maxSpeed: number
  maxValue: number
  rgb: boolean
  dazzle: boolean
  /** per-option labels; index = option nibble, null = not selectable */
  options?: (string | null)[]
}
export const LIGHT_LAYOUT: LightMeta[] = [
  { type: 'LightAlwaysOn', label: 'Постоянный', maxSpeed: 0, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightBreath', label: 'Дыхание', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightMeteor', label: 'Метеоры', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightRipple', label: 'Круги', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightTrain', label: 'Поезд', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightRainDown', label: 'Дождь', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightConverage', label: 'Расхождение', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightSnake', label: 'Змейка', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true, options: ['Зигзаг', 'Петля'] },
  { type: 'LightNeon', label: 'Неон', maxSpeed: 4, maxValue: 4, rgb: false, dazzle: false },
  { type: 'LightWave', label: 'Волна', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true, options: [null, null, 'Вниз', 'Вверх'] },
  { type: 'LightRaindrop', label: 'Капли', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightPressAction', label: 'Отклик на нажатие', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightSineWave', label: 'Синусоида', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightKaleidoscope', label: 'Калейдоскоп', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true, options: ['Наружу', 'Внутрь'] },
  { type: 'LightLineWave', label: 'Линейная волна', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightLaser', label: 'Лазер', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightCircleWave', label: 'Кольца', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true, options: ['Против ч.с.', 'По ч.с.'] },
  { type: 'LightDazzing', label: 'Блик', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightPressActionOff', label: 'Отклик выкл', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true },
  { type: 'LightFireWorks', label: 'Фейерверк', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true, options: ['Вправо', 'Влево'] },
  { type: 'LightUserPicture', label: 'Своя картинка', maxSpeed: 0, maxValue: 4, rgb: false, dazzle: false, options: ['Схема 1', 'Схема 2', 'Схема 3', 'Схема 4', 'Схема 5'] },
  { type: 'LightMusicFollow2', label: 'Музыкальный', maxSpeed: 4, maxValue: 4, rgb: true, dazzle: true, options: ['Вертикаль', 'Раздельно', 'Спектр'] },
  { type: 'LightScreenColor', label: 'Цвет экрана', maxSpeed: 0, maxValue: 4, rgb: false, dazzle: false },
]

export interface LightSetting {
  type: LightEffect
  speed: number // MAXSPEED - byte2 (may exceed UI range on music effects)
  bright: number // byte3 (0..4)
  option: number // high nibble of byte4
  rgb: number
  dazzle: boolean
}

const rgbToNum = (r: number, g: number, b: number) => (r << 16) | (g << 8) | b
const numToRgb = (n: number): [number, number, number] =>
  [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]

/** Decode a GET_LEDPARAM reply (64 B; layout at bytes 1..7). */
export function decodeLight(t: Uint8Array): LightSetting | undefined {
  const name = LIGHT_EFFECTS[t[1]!] as LightEffect | undefined
  if (name === undefined) return undefined
  const speed = LIGHT_MAX_SPEED - t[2]!
  const bright = t[3]!
  const byte4 = t[4]!
  const option = byte4 >> 4
  const mode = byte4 & 0x0f
  let rgb = rgbToNum(t[5]!, t[6]!, t[7]!)
  const isMusic = name === 'LightMusicFollow2' || name === 'LightMusicFollow3'
  // colour of nibble 0..6 overrides rgb for every effect except music 2/3
  if (!isMusic && mode !== MODE_DAZZLE && mode !== MODE_NORMAL) {
    const c = OPTION_COLOR[mode]
    if (c !== undefined) rgb = c
  }
  if (rgb === NEAR_WHITE) rgb = WHITE
  const dazzle = isMusic ? mode === 0 : mode === MODE_DAZZLE
  return { type: name, speed, bright, option, rgb, dazzle }
}

/** Build a SET_LEDPARAM report (needs Checksum.BIT8 before send). */
export function encodeLight(s: LightSetting): Uint8Array {
  const t = new Uint8Array(64)
  t[0] = 0x07
  const idx = LIGHT_EFFECTS.indexOf(s.type)
  t[1] = idx < 0 ? 0 : idx
  let byte4: number
  if (s.type === 'LightUserPicture') byte4 = s.option << 4
  else if (s.type === 'LightMusicFollow2' || s.type === 'LightMusicFollow3')
    byte4 = (s.option << 4) | (s.dazzle ? 0 : 4)
  else if (s.type === 'LightScreenColor') byte4 = 0
  else byte4 = (s.option << 4) | (s.dazzle ? MODE_DAZZLE : MODE_NORMAL)
  t[2] = LIGHT_MAX_SPEED - s.speed
  t[3] = s.bright
  t[4] = byte4
  let c = s.rgb
  if (c === WHITE) c = NEAR_WHITE
  const [r, g, b] = numToRgb(c)
  t[5] = r
  t[6] = g
  t[7] = b
  if (s.type === 'LightUserPicture') {
    t[5] = 0
    t[6] = 200
    t[7] = 200
  }
  return t
}

/** User picture: 3 bytes (RGB) per matrix slot, spread over GET/SET pages. */
export interface KeyColor {
  slot: number
  rgb: number
}

/** Decode concatenated user-picture bytes (RGB per slot) into key colours. */
export function decodeLightPic(bytes: Uint8Array, slots: number): KeyColor[] {
  const out: KeyColor[] = []
  for (let i = 0; i < slots; i++) {
    const rgb = rgbToNum(bytes[i * 3]!, bytes[i * 3 + 1]!, bytes[i * 3 + 2]!)
    out.push({ slot: i, rgb })
  }
  return out
}

/** Encode slot→rgb into the flat R,G,B byte stream the device stores. */
export function encodeLightPic(colors: KeyColor[], slots: number): Uint8Array {
  const b = new Uint8Array(slots * 3)
  for (const { slot, rgb } of colors) {
    const [r, g, bl] = numToRgb(rgb)
    b[slot * 3] = r
    b[slot * 3 + 1] = g
    b[slot * 3 + 2] = bl
  }
  return b
}

export const LIGHT_DEFAULTS: LightSetting = {
  type: 'LightAlwaysOn',
  speed: 3,
  bright: 4,
  option: 0,
  rgb: 0x00ff00,
  dazzle: false,
}
