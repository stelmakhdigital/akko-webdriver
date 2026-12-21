import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Load a recorded device response from research/captures/<name>.hex */
export function capture(name: string): Uint8Array {
  const p = fileURLToPath(
    new URL(`../research/captures/${name}.hex`, import.meta.url),
  )
  const hex = readFileSync(p, 'utf8').trim()
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

export function hex(d: Uint8Array): string {
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('')
}
