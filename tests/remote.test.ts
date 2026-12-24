import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bridgeCandidates, discoverBridge, HttpHidTransport } from '../src/protocol/remote'

/** Fake bridge: echoes the frame back with the command byte mirrored, so the
 *  tests can assert the transport's hex wire format and error mapping. */
let srv: Server
let base = ''
let lastHeaders: Record<string, string | string[] | undefined> = {}
let lastTx = ''
let failMode: 'none' | 'offline' | 'short' | 'noinput' = 'none'
type QueuedReport = { id: number; hex: string; kind?: string }
let inputQueue: QueuedReport[] = []
/** what /ping claims about the mirrored interfaces (a bridge can describe them
 *  correctly while mislabeling the frames it mirrors) */
let pingInputs: unknown[] = [{ dev: '/dev/hidraw0', reports: { 0: 8 }, listening: true }]

beforeAll(async () => {
  srv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      lastHeaders = req.headers
      const json = (code: number, payload: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(payload))
      }
      const path = (req.url ?? '').split('?')[0]
      if (path === '/ping')
        return json(200, { ok: true, bridge: 'akko-hid-bridge/1', dev: '/dev/hidraw2', vid: 0x38ee, pid: 1, name: 'Akko Keyboard', opened: failMode !== 'offline', tokenRequired: false, inputs: pingInputs })
      if (path === '/send') {
        const tx = (JSON.parse(body || '{}').tx ?? '') as string
        if (!/^[0-9a-f]{128}$/.test(tx)) return json(400, { ok: false, error: 'tx must be 128 hex chars' })
        lastTx = tx
        return json(200, { ok: true })
      }
      if (path === '/read') {
        if (failMode === 'offline') return json(500, { ok: false, error: 'OSError: [Errno 19] No such device' })
        if (failMode === 'short') return json(200, { ok: true, rx: 'aabb' })
        return json(200, { ok: true, rx: '8f' + '00'.repeat(63) })
      }
      if (path === '/reset') return json(200, { ok: true })
      if (path === '/input') {
        if (failMode === 'noinput') return json(404, { ok: false, error: 'unknown path' })
        return json(200, { ok: true, reports: inputQueue.splice(0, 40) })
      }
      return json(404, { ok: false, error: 'unknown path' })
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const addr = srv.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(() => new Promise<void>((r) => srv.close(() => r())))

describe('HttpHidTransport', () => {
  it('pings the bridge and remembers where the board lives', async () => {
    const t = await HttpHidTransport.connect(base + '/')
    expect(t.baseUrl).toBe(base)
    expect(t.host).toBe(new URL(base).host)
    expect(t.info.dev).toBe('/dev/hidraw2')
    expect(t.info.name).toBe('Akko Keyboard')
  })

  it('carries 64-byte feature reports as hex both ways', async () => {
    const t = await HttpHidTransport.connect(base)
    const tx = new Uint8Array(64).fill(0x5a)
    await t.sendFeature(tx)
    const rx = await t.readFeature()
    expect(rx).toHaveLength(64)
    expect(rx[0]).toBe(0x8f)
    await expect(t.sendFeature(new Uint8Array(32))).rejects.toThrow(/64 bytes/)
  })

  it('lets a goodbye frame outlive the page', async () => {
    const t = await HttpHidTransport.connect(base)
    const off = new Uint8Array(64)
    off[0] = 0x1b
    off[7] = 0x80
    await t.sendFeatureFinal(off)
    expect(lastTx).toBe('1b' + '00'.repeat(6) + '80' + '00'.repeat(56))
    await expect(t.sendFeatureFinal(new Uint8Array(8))).rejects.toThrow(/64 bytes/)
  })

  it('reports bridge errors as readable failures', async () => {
    failMode = 'offline'
    const t = await HttpHidTransport.connect(base)
    await expect(t.readFeature()).rejects.toThrow(/No such device/)
    failMode = 'short'
    await expect(t.readFeature()).rejects.toThrow(/не 64 байта/)
    failMode = 'none'
  })

  it('sends the token header when one is configured', async () => {
    await (await HttpHidTransport.connect(base, { token: 's3cr3t' })).readFeature()
    expect(lastHeaders['x-hid-token']).toBe('s3cr3t')
    await (await HttpHidTransport.connect(base)).readFeature()
    expect(lastHeaders['x-hid-token']).toBeUndefined()
  })

  it('drains mirrored key presses, byte-decoding each report', async () => {
    const t = await HttpHidTransport.connect(base)
    expect(t.info.inputs?.[0]?.dev).toBe('/dev/hidraw0')
    inputQueue = [
      { id: 1, hex: '10' + '00'.repeat(14) },
      { id: 0, hex: '0000' + '07' + '00'.repeat(5) },
      { id: 5, kind: 'vendor', hex: '1b9001' + '00'.repeat(28) },
    ]
    const reports = await t.pollInput()
    expect(reports).toHaveLength(3)
    expect(reports[2]!.kind).toBe('vendor')
    expect(reports[0]!.kind).toBe('kbd')
    expect(reports[0]!.reportId).toBe(1)
    expect(reports[0]!.data).toHaveLength(15)
    expect(Array.from(reports[1]!.data.slice(2, 5))).toEqual([7, 0, 0])
    expect(await t.pollInput()).toEqual([]) // drained
    inputQueue = []
  })

  it('trusts the descriptor over a bridge that mislabels a frame', async () => {
    pingInputs = [{ dev: '/dev/hidraw1', reports: { 1: 15, 5: 31 }, kinds: { 1: 'kbd', 5: 'vendor' }, listening: true }]
    const t = await HttpHidTransport.connect(base)
    expect(t.kindOf(5)).toBe('vendor')
    expect(t.kindOf(1)).toBe('kbd')
    expect(t.kindOf(9)).toBeNull() // an id the bridge never described
    inputQueue = [{ id: 5, kind: 'kbd', hex: '1b9001' + '00'.repeat(28) }] // the lie
    const [report] = await t.pollInput()
    expect(report!.kind).toBe('vendor') // corrected by the descriptor
    inputQueue = []
    pingInputs = [{ dev: '/dev/hidraw0', reports: { 0: 8 }, listening: true }]
  })

  it('treats a bridge without /input as "no press animation", once', async () => {
    failMode = 'noinput'
    const t = await HttpHidTransport.connect(base)
    expect(await t.pollInput()).toEqual([])
    expect(await t.pollInput()).toEqual([]) // stays quiet, no repeated 404 spam
    failMode = 'none'
  })

  it('turns an unreachable bridge into a "start the bridge" hint', async () => {
    await expect(HttpHidTransport.connect('http://127.0.0.1:1')).rejects.toThrow(/hid-bridge\.py/)
  })
})

describe('bridge discovery', () => {
  it('prefers loopback and adds the page host only when it is remote', () => {
    expect(bridgeCandidates('')).toEqual(['http://127.0.0.1:3815', 'http://localhost:3815'])
    expect(bridgeCandidates('localhost:5173')).toEqual(['http://127.0.0.1:3815', 'http://localhost:3815'])
    expect(bridgeCandidates('192.168.1.114:5173')).toEqual([
      'http://127.0.0.1:3815',
      'http://localhost:3815',
      'http://192.168.1.114:3815',
    ])
  })

  it('returns the first candidate that answers with an open device', async () => {
    const info = { ok: true, bridge: 'akko-hid-bridge/1', dev: '/dev/hidraw2', vid: 0x38ee, pid: 1, name: 'Akko Keyboard', opened: true, tokenRequired: false }
    const match = await discoverBridge([base, 'http://127.0.0.1:1'], {
      probe: async (url) => (url === base ? info : null),
    })
    expect(match?.url).toBe(base)
    expect(match?.info.name).toBe('Akko Keyboard')
  })

  it('finds nothing when no candidate answers', async () => {
    expect(await discoverBridge(['http://127.0.0.1:1', 'http://127.0.0.1:2'])).toBeNull()
  })

  it('ignores a foreign service answering on the same port', async () => {
    const info = { ok: true, bridge: 'something-else/9', dev: '/dev/null', vid: 0, pid: 0, name: 'other', opened: true, tokenRequired: false }
    expect(await discoverBridge([base], { probe: async () => info })).toBeNull()
  })
})
