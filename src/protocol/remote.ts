import { hex, type FeatureTransport } from './transport'

export interface BridgeInput {
  dev: string
  /** report id -> payload bytes, taken from that interface's report descriptor */
  reports: Record<string, number>
  /** report id -> 'kbd' (press state) | 'vendor' (live analog travel) */
  kinds?: Record<string, string>
  listening: boolean
}

export interface BridgeInfo {
  ok: boolean
  bridge: string
  dev: string
  vid: number | null
  pid: number | null
  name: string | null
  opened: boolean
  tokenRequired: boolean
  /** keyboard interfaces whose input reports the bridge mirrors (key presses) */
  inputs?: BridgeInput[]
  inputError?: string | null
}

export interface InputReport {
  reportId: number
  kind: 'kbd' | 'vendor'
  data: Uint8Array
}

const REPORT_HEX = 128
const DEFAULT_TIMEOUT_MS = 4000

/** Browser-side half of scripts/hid-bridge.py.
 *
 *  WebHID is bound to the host that runs the browser, so a keyboard plugged
 *  into another machine can never appear in the chooser. The bridge carries the
 *  identical 64-byte feature-report exchange over HTTP, which keeps AkkoClient
 *  (checksums, retries, read-back verification) untouched. */
export class HttpHidTransport implements FeatureTransport {
  /** set when the bridge has no /input route (older or --no-input bridge) */
  private inputUnsupported = false

  private constructor(
    readonly baseUrl: string,
    private readonly token: string | undefined,
    readonly info: BridgeInfo,
  ) {}

  /** Where the board physically lives, for the device card. */
  get host(): string {
    try {
      return new URL(this.baseUrl).host
    } catch {
      return this.baseUrl
    }
  }

  static normalize(url: string): string {
    return url.replace(/\/+$/, '')
  }

  static async connect(url: string, opts: { token?: string; timeoutMs?: number } = {}): Promise<HttpHidTransport> {
    const base = HttpHidTransport.normalize(url)
    let res: Response
    try {
      res = await fetch(`${base}/ping`, {
        headers: HttpHidTransport.headers(opts.token),
        signal: signal(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      })
    } catch (e) {
      throw new Error(
        `HID-мост не отвечает по ${base} (${e instanceof Error ? e.message : e}). ` +
          `Запустите на компьютере с клавиатурой: python3 scripts/hid-bridge.py`,
      )
    }
    if (!res.ok) throw new Error(`HID-мост ответил ${res.status} на /ping`)
    const info = (await res.json()) as BridgeInfo
    if (!info.ok) throw new Error('HID-мост ответил, но устройство не открыто')
    if (info.tokenRequired && !opts.token)
      throw new Error(`HID-мост ${new URL(base).host} требует токен — добавьте его в поле «Токен»`)
    return new HttpHidTransport(base, opts.token, info)
  }

  private static headers(token?: string): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) h['X-Hid-Token'] = token
    return h
  }

  private async rpc(path: string, body: Record<string, string> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Record<string, unknown>> {
    let res: Response
    try {
      res = await fetch(this.baseUrl + path, {
        method: 'POST',
        headers: HttpHidTransport.headers(this.token),
        body: JSON.stringify(body),
        signal: signal(timeoutMs),
      })
    } catch (e) {
      throw new Error(
        `HID-мост ${this.host} недоступен (${e instanceof Error ? e.message : e}). ` +
          `Проверьте, что python3 scripts/hid-bridge.py ещё запущен.`,
      )
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok || data.ok === false)
      throw new Error(`HID-мост ${this.host}: ${String(data.error ?? `HTTP ${res.status}`)}`)
    return data
  }

  async sendFeature(data: Uint8Array): Promise<void> {
    if (data.length !== REPORT_HEX / 2) throw new Error(`feature report must be 64 bytes, got ${data.length}`)
    await this.rpc('/send', { tx: hex(data) })
  }

  async sendFeatureFinal(data: Uint8Array): Promise<void> {
    if (data.length !== REPORT_HEX / 2) throw new Error(`feature report must be 64 bytes, got ${data.length}`)
    // keepalive is the whole point: the browser finishes this after the page is gone.
    // text/plain keeps it a CORS "simple request", so no preflight is needed at a
    // moment when the page cannot answer one; the token still rides along when set.
    const headers: Record<string, string> = { 'Content-Type': 'text/plain;charset=UTF-8' }
    if (this.token) headers['X-Hid-Token'] = this.token
    await fetch(this.baseUrl + '/send', {
      method: 'POST',
      headers,
      body: JSON.stringify({ tx: hex(data) }),
      keepalive: true,
    })
  }

  async readFeature(): Promise<Uint8Array> {
    const { rx: value } = (await this.rpc('/read')) as { rx?: string }
    if (typeof value !== 'string' || value.length !== REPORT_HEX)
      throw new Error('HID-мост вернул не 64 байта')
    const out = new Uint8Array(64)
    for (let i = 0; i < 64; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16)
    return out
  }

  async close(): Promise<void> {
    await this.rpc('/reset').catch(() => undefined)
  }

  /** Channel kind per report id, read off the descriptors the bridge reported.
   *  The report id alone decides the kind, so this is the truth to trust when a
   *  bridge mislabels the frames it mirrors (one did, and the analog channel
   *  arrived as a key bitmap). Empty when the bridge gave no kinds at all. */
  kindOf(reportId: number): InputReport['kind'] | null {
    let known = false
    for (const node of this.info.inputs ?? []) {
      for (const [id, kind] of Object.entries(node.kinds ?? {})) {
        if (Number(id) !== reportId) continue
        known = true
        if (kind === 'vendor' || kind === 'kbd') return kind
      }
    }
    return known ? 'kbd' : null
  }

  /** Drain the key presses the bridge mirrored since the last call.
   *  Input reports never pass through the feature-report lock, so polling stays
   *  cheap and cannot slow a write down. A bridge without an input watcher (or
   *  an older one) answers 404, which means "no press animation", not an error. */
  async pollInput(limit = 40): Promise<InputReport[]> {
    if (this.inputUnsupported) return []
    let res: Response
    try {
      res = await fetch(this.baseUrl + '/input', {
        method: 'POST',
        headers: HttpHidTransport.headers(this.token),
        body: JSON.stringify({ limit }),
        signal: signal(DEFAULT_TIMEOUT_MS),
      })
    } catch {
      return [] // a dropped poll only loses frames, the next one catches up
    }
    if (res.status === 404) {
      this.inputUnsupported = true
      return []
    }
    const data = (await res.json().catch(() => ({}))) as {
      reports?: { id: number; hex: string; kind?: string }[]
    }
    const out: InputReport[] = []
    for (const r of data.reports ?? []) {
      if (typeof r.hex !== 'string' || r.hex.length % 2) continue
      const bytes = new Uint8Array(r.hex.length / 2)
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(r.hex.slice(i * 2, i * 2 + 2), 16)
      const fromMap = this.kindOf(r.id)
      out.push({ reportId: r.id, kind: fromMap ?? (r.kind === 'vendor' ? 'vendor' : 'kbd'), data: bytes })
    }
    return out
  }
}

function signal(timeoutMs: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
    ? AbortSignal.timeout(timeoutMs)
    : undefined
}

/** Ask the bridge whether the board is visible where it is plugged in. Used to
 *  tell "no device on this browser's computer" apart from "no device at all". */
export async function probeBridge(url: string, token?: string): Promise<BridgeInfo | null> {
  try {
    const t = await HttpHidTransport.connect(url, { token, timeoutMs: 1500 })
    return t.info
  } catch {
    return null
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** Places an unannounced bridge is likely to listen: loopback first (a refused
 *  socket fails instantly), then the host that served the page. */
export function bridgeCandidates(pageHost = '', port = 3815): string[] {
  const host = pageHost.replace(/:\d+$/, '')
  const out = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
  if (host && !LOOPBACK.has(host)) out.push(`http://${host}:${port}`)
  return [...new Set(out)]
}

export interface BridgeMatch {
  url: string
  info: BridgeInfo
}

/** First bridge that answers with the device open. Candidates are probed at
 *  once, so the wait is the slowest answer rather than the sum. */
export async function discoverBridge(
  candidates: string[],
  opts: {
    token?: string
    probe?: (url: string, token?: string) => Promise<BridgeInfo | null>
  } = {},
): Promise<BridgeMatch | null> {
  const probe = opts.probe ?? probeBridge
  const found = await Promise.all(
    candidates.map(async (url) => {
      const info = await probe(url, opts.token)
      // some other service could answer on the port: only trust our own banner
      const ours = /akko-hid-bridge/i.test(info?.bridge ?? '')
      return info && info.ok && ours ? { url: HttpHidTransport.normalize(url), info } : null
    }),
  )
  return found.find((m): m is BridgeMatch => m !== null) ?? null
}
