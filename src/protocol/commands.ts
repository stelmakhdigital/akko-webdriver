// Rongyuan RY5088 HID command opcodes for the J8 (id 3800) chain
// J8 -> i (ca6eb213) -> t (295b1b1f): neither subclass overrides
// FEA_CMD_*, so the t constants below are authoritative (verified live
// 2026-12-23: KBOPTION 9/137, sleep 17/145, keymatrix 10/138).
export const CMD = {
  SET_RESERT: 0x01,
  SET_PROFILE: 0x04,
  SET_KBOPTION: 0x09,
  SET_REPORT: 0x03,
  SET_LEDPARAM: 0x07,
  SET_SLEDPARAM: 0x08,
  SET_KEYMATRIX: 0x0a,
  SET_MACRO: 0x0b,
  SET_USERPIC: 0x0c,
  SET_FN: 0x10,
  SET_DEBOUNCE: 0x06,
  SET_SLEEPTIME: 0x11,
  SET_MAGNETISM_MODE: 0x1a,
  SET_MAGNETISM_REPOR: 0x1b,
  SET_MAGNETISM_CAL: 0x1c,
  SET_KEY_MAGNETISM_MODE: 0x1d,
  SET_MAGNETISM_CALMAX: 0x1e,
  SET_MAGNETISM_FAST: 0x1f,
  SET_MAGNETISM_BY_ARR: 0x65,

  GET_REV: 0x80,
  GET_REPORT: 0x83,
  GET_PROFILE: 0x84,
  GET_KBOPTION: 0x89,
  GET_LEDPARAM: 0x87,
  GET_SLEDPARAM: 0x88,
  GET_KEYMATRIX: 0x8a,
  GET_MACRO: 0x8b,
  GET_USERPIC: 0x8c,
  GET_INFOR: 0x8f,
  GET_FN: 0x90,
  GET_DEBOUNCE: 0x86,
  GET_SLEEPTIME: 0x91,
  GET_MAGNETISM_CAL: 0x9c,
  GET_KEY_MAGNETISM_MODE: 0x9d,
  GET_MAGNETISM_CALMAX: 0x9e,
  GET_MAGNETISM_FAST: 0x9f,
  GET_MAGNETISM_BY_ARR: 0xe5,
  // 0xC5 in the J8 chain (07fba9e5.js overrides the family default of 128):
  // the firmware of the 2.4 GHz domain, which is not the main MCU version.
  GET_RF_VERSION: 0xc5,
} as const

export type Cmd = (typeof CMD)[keyof typeof CMD]

export const Checksum = { BIT7: 0, BIT8: 1, NONE: 2 } as const
export type Checksum = (typeof Checksum)[keyof typeof Checksum]

// USB identity (confirmed live 2026-12-21).
export const USB = {
  vendorId: 0x38ee,
  productId: 0x0001,
  usagePage: 0xff00, // vendor-defined config collection (interface 2 / hidraw2)
} as const
