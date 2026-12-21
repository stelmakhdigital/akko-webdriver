// Minimal WebHID surface we use (not in TS DOM lib). Matches the WICG spec.
interface HIDDeviceCollection {
  readonly usagePage: number
  readonly usage: number
  readonly reportIds: readonly number[]
}
interface HIDDevice extends EventTarget {
  readonly vendorId: number
  readonly productId: number
  readonly opened: boolean
  readonly collections: readonly HIDDeviceCollection[]
  open(): Promise<void>
  close(): Promise<void>
  sendFeatureReport(reportId: number, data: BufferSource): Promise<void>
  receiveReport(): Promise<DataView | undefined>
}
interface HIDDeviceRequestOptions {
  filters: { vendorId?: number; productId?: number; usagePage?: number }[]
}
interface HID extends EventTarget {
  requestDevice(options: HIDDeviceRequestOptions): Promise<HIDDevice[]>
  getDevices(): Promise<HIDDevice[]>
}
interface Navigator {
  readonly hid?: HID
}
