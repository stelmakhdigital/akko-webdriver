// Minimal WebHID surface we use (not in TS DOM lib). Matches the WICG spec.
interface HIDReportInfo {
  readonly reportId: number
  readonly type: 'input' | 'output' | 'feature'
  readonly reportSize: number
}
interface HIDDeviceCollection {
  readonly usagePage: number
  readonly usage: number
  readonly reportIds: readonly number[]
  readonly reportInfos?: readonly HIDReportInfo[]
  readonly inputReports?: readonly HIDReportInfo[]
}
interface HIDDevice extends EventTarget {
  readonly vendorId: number
  readonly productId: number
  readonly opened: boolean
  readonly collections: readonly HIDDeviceCollection[]
  open(): Promise<void>
  close(): Promise<void>
  sendFeatureReport(reportId: number, data: BufferSource): Promise<void>
  /** WICG-spec name (Chromium >=89): Promise<DataView> feature report read. */
  receiveFeatureReport?(reportId: number, reportSize: number): Promise<DataView>
  /** Some builds ship this alias instead. */
  getFeatureReport?(reportId: number, reportSize: number): Promise<DataView>
  receiveReport?(): Promise<DataView | undefined>
}
interface HIDDeviceFilter {
  vendorId?: number
  productId?: number
  usagePage?: number
  usage?: number
}
interface HIDDeviceRequestOptions {
  filters: HIDDeviceFilter[]
}
interface HID extends EventTarget {
  requestDevice(options: HIDDeviceRequestOptions): Promise<HIDDevice[]>
  getDevices(): Promise<HIDDevice[]>
  onconnect: ((e: HIDDeviceEvent) => void) | null
  ondisconnect: ((e: HIDDeviceEvent) => void) | null
}
interface Navigator {
  readonly hid?: HID
}

interface HIDDeviceEvent extends Event {
  readonly device: HIDDevice
}

interface HIDInputReportEvent extends Event {
  readonly data: DataView
  readonly reportId: number
  readonly device: HIDDevice
}
