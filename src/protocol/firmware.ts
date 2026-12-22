import { applyChecksum } from './checksum'
import { Checksum } from './commands'

export const FW_HEADER_OFFSET = 20480 // USB: payload = file minus the header
export const FW_PACKET_SIZE = 64
export const FW_MAGIC = [85, 170, 85, 170] as const // 55 AA 55 AA

export function buildBootFrame(): Uint8Array {
  const f = new Uint8Array(64)
  f[0] = 0x7f // SET_BOOTLOADER
  f.set(FW_MAGIC, 1)
  applyChecksum(f, Checksum.BIT7)
  return f
}

export function fwPayload(file: Uint8Array): Uint8Array {
  if (file.length <= FW_HEADER_OFFSET) throw new Error(`firmware file too small (${file.length}B, header is ${FW_HEADER_OFFSET}B)`)
  return file.subarray(FW_HEADER_OFFSET)
}

export function fwPacketCount(payloadLen: number): number {
  return Math.ceil(payloadLen / FW_PACKET_SIZE)
}

export function fwByteSum(payload: Uint8Array): number {
  let s = 0
  for (const b of payload) s = (s + b) >>> 0
  return s >>> 0
}

export function buildStartFrame(packetCount: number, payloadLen: number): Uint8Array {
  const f = new Uint8Array(64)
  f[0] = 0xba
  f[1] = 0xc0
  f[2] = packetCount & 0xff
  f[3] = (packetCount >> 8) & 0xff
  f.set([payloadLen & 0xff, (payloadLen >> 8) & 0xff, (payloadLen >> 16) & 0xff, (payloadLen >> 24) & 0xff], 4)
  applyChecksum(f, Checksum.BIT7)
  return f
}

export function buildVerifyFrame(packetCount: number, byteSum: number, payloadLen: number): Uint8Array {
  const f = new Uint8Array(64)
  f[0] = 0xba
  f[1] = 0xc2
  f[2] = packetCount & 0xff
  f[3] = (packetCount >> 8) & 0xff
  f.set([byteSum & 0xff, (byteSum >> 8) & 0xff, (byteSum >> 16) & 0xff, (byteSum >> 24) & 0xff], 4)
  f.set([payloadLen & 0xff, (payloadLen >> 8) & 0xff, (payloadLen >> 16) & 0xff, (payloadLen >> 24) & 0xff], 8)
  // official sends the verify frame with Checksum.None (no byte-7 checksum)
  return f
}
