// Which of the board's interfaces actually carries our commands.
//
// A keyboard of this family shows up as several HID interfaces, and only one of
// them answers GET_INFOR; the others take the request into their feature buffer
// and reply with nothing. A 2.4 GHz receiver is the same story from the other
// side: it exposes the vendor collection even while the keyboard is switched to
// another channel, and then it is silent. So the interface is chosen by asking,
// not by guessing from the report descriptor.

import { AkkoClient } from './client'
import { CMD, Checksum } from './commands'
import {
  collSummary,
  deviceLabel,
  type FeatureTransport,
  LoggingTransport,
  NoAnswerError,
} from './transport'

/** What a probe was sent to: id plus the collections it claims to carry. */
const probeLabel = (dev: HIDDevice) => `${deviceLabel(dev)} ${collSummary(dev)}`

/** Something that can carry commands and names the interface it belongs to. */
export interface Candidate extends FeatureTransport {
  readonly device: HIDDevice
}

type FrameLog = (e: { dir: 'tx' | 'rx'; hex: string }) => void

/** One command, a few retries: enough to hear an interface that is alive. */
async function answers(candidate: Candidate, log?: FrameLog) {
  const kb = new AkkoClient(new LoggingTransport(candidate, log))
  try {
    await kb.command(CMD.GET_INFOR, new Uint8Array(), Checksum.BIT7, { tries: 3, delayMs: 40 })
    return true
  } catch {
    return false
  }
}

/** Send one probe to every candidate and keep the first that answers.
 *  Silent candidates are closed: they are not the working interface, and an
 *  open handle on them only ties up the device. Both outcomes land in the frame
 *  log, because "which interface stayed quiet" is the first thing a live report
 *  needs to show. */
export async function bindBoard<T extends Candidate>(
  candidates: T[],
  log?: FrameLog,
): Promise<T> {
  for (const candidate of candidates) {
    log?.({ dir: 'tx', hex: `PROBE ${probeLabel(candidate.device)}` })
    if (await answers(candidate, log)) {
      log?.({ dir: 'tx', hex: `BIND ${probeLabel(candidate.device)} — отвечает` })
      return candidate
    }
    log?.({ dir: 'tx', hex: `PROBE ${probeLabel(candidate.device)} — молчит` })
    await candidate.close().catch(() => undefined)
  }
  throw new NoAnswerError(candidates.map((c) => c.device))
}
