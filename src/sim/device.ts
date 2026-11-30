/**
 * A fake BluetoothDevice over a SimTag: exactly the Web Bluetooth surface
 * transport.ts and ota.ts touch, handed to link.attach(), so everything after
 * the chooser is the real code path.
 *
 * The GATT server holds what the tag is running, as on the chip: the app has
 * only the 0x2446 service, the AppLoader only the OTA service. A missing
 * service throws NotFoundError, as Chrome does.
 *
 * Sim setting staleGatt: the browser is a Mac's, which keeps the app's
 * services and first name for the address, so on the AppLoader's link it
 * still offers 0x2446 (whose writes go nowhere) and no OTA service.
 *
 * Sim setting macForget: Chrome on a Mac forgets a device it hasn't heard
 * advertise for 3 minutes unless connected; gatt.connect() then fails at once
 * with "Bluetooth Device is no longer in range." until a chooser hears it.
 */
import { GATT, OTA } from '../lib/protocol.ts'
import { simLink } from './flag.ts'
import type { SimLink, SimOtaLink, SimTag } from './tag.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Web Bluetooth's canonical form: 16-bit aliases expand, strings go lowercase. */
const canonical = (u: number | string): string =>
  typeof u === 'number' ? `0000${u.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb` : u.toLowerCase()
const APP_SERVICE = canonical(GATT.service)
const APP_CHR = canonical(GATT.characteristic)

const toU8 = (data: BufferSource): Uint8Array =>
  data instanceof Uint8Array ? data
    : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data as ArrayBuffer)

/* Chrome on a Mac (macForget): when a scan last heard each device, by id.
 * Chromium's BluetoothAdapterMac drops any device that isn't paired or
 * GATT-connected and hasn't been heard for 180 s; only adverts heard during a
 * scan (in stable Chrome, only the chooser's) move the time. A dropped device
 * can't be connected until a scan hears it again, and a connect still waiting
 * when it's dropped is never answered (inferred from Chromium's code). */
const lastSeen = new Map<string, number>()

/** The simulated tag's device id: the same for every device made for it. */
export const simDeviceId = (tag: SimTag) => `birb-sim-${tag.uid.toString(16).padStart(6, '0')}`

/** How long a Mac's Chrome keeps a device it doesn't hear: 180 s against the
 *  firmware's 300 s connection timeout, so scaled with the sim's (capMs). */
export const macForgetMs = (tag: SimTag) => tag.getSettings().capMs * 0.6

/** A scan heard the tag: a Mac's Chrome keeps it for macForgetMs more. */
export function simHeard(tag: SimTag) { lastSeen.set(simDeviceId(tag), Date.now()) }

/** For the sim's panel: whether this browser (as a Mac's) has forgotten the
 *  tag, or when it will, with no link up; null when the model is off. */
export function simBrowserMemory(tag: SimTag, connected: boolean): { forgotten: boolean; inMs: number } | null {
  if (!tag.getSettings().macForget) return null
  const left = (lastSeen.get(simDeviceId(tag)) ?? 0) + macForgetMs(tag) - Date.now()
  return { forgotten: !connected && left < 0, inMs: Math.max(0, left) }
}

/** Dropped from the cache of a Mac's Chrome: not connected, not heard for macForgetMs. */
function forgottenBy(d: SimDevice): boolean {
  if (!d.tag.getSettings().macForget || d.gatt.connected) return false
  return Date.now() - (lastSeen.get(d.id) ?? 0) > macForgetMs(d.tag)
}

const noLongerInRange = () => new DOMException('Bluetooth Device is no longer in range.', 'NetworkError')

const disconnected = () =>
  new DOMException('GATT Server is disconnected. Cannot perform GATT operations. (Re)connect first with `device.gatt.connect`.', 'NetworkError')

class SimCharacteristic extends EventTarget {
  readonly uuid = APP_CHR
  readonly properties = { read: false, write: true, writeWithoutResponse: false, notify: true }
  value: DataView | null = null
  private gatt: SimGatt
  constructor(gatt: SimGatt) { super(); this.gatt = gatt }

  async startNotifications(): Promise<this> { return this }

  async writeValueWithResponse(data: BufferSource): Promise<void> {
    const link = this.gatt.link
    if (!link) throw disconnected()
    try {
      await link.write(toU8(data))
    } catch (e) {
      throw new DOMException((e as Error).message, 'NetworkError')
    }
  }

  /** Tag -> host. Every notification gets its own buffer: the transport keeps
   *  views over it in its FIFO. */
  deliver(bytes: Uint8Array) {
    this.value = new DataView(bytes.slice().buffer)
    this.dispatchEvent(new Event('characteristicvaluechanged'))
  }
}

/** The AppLoader's control (1 byte, with response only) and data characteristics. */
class SimOtaCharacteristic extends EventTarget {
  readonly uuid: string
  readonly properties: { read: boolean; write: boolean; writeWithoutResponse: boolean; notify: boolean }
  private gatt: SimGatt
  private which: 'control' | 'data'
  /** Chrome allows one GATT operation per characteristic at a time. */
  private busy = false
  constructor(gatt: SimGatt, which: 'control' | 'data') {
    super()
    this.gatt = gatt
    this.which = which
    this.uuid = which === 'control' ? OTA.control : OTA.data
    this.properties = { read: false, write: true, writeWithoutResponse: which === 'data', notify: false }
  }

  writeValueWithResponse(data: BufferSource): Promise<void> { return this.write(data, true) }

  writeValueWithoutResponse(data: BufferSource): Promise<void> {
    if (this.which === 'control') return Promise.reject(new DOMException('GATT operation not permitted.', 'NotSupportedError'))
    return this.write(data, false)
  }

  private async write(data: BufferSource, withResponse: boolean): Promise<void> {
    const ota = this.gatt.otaLink
    if (!ota) throw disconnected()
    if (this.busy) throw new DOMException('GATT operation already in progress.', 'NetworkError')
    const bytes = toU8(data).slice()
    this.busy = true
    try {
      if (this.which === 'control') await ota.control(bytes)
      else await ota.data(bytes, withResponse)
    } catch (e) {
      const err = e as Error & { code?: number; lost?: boolean }
      if (err.lost) throw disconnected()
      // Chrome on Android says "GATT Error Unknown." for every AppLoader code;
      // the sim adds the code so the page can show what a desktop might.
      throw new DOMException(err.code !== undefined ? `GATT Error Unknown. (AppLoader 0x${err.code.toString(16)}: ${err.message})` : err.message,
        err.code !== undefined ? 'NotSupportedError' : 'InvalidModificationError')
    } finally {
      this.busy = false
    }
  }
}

class SimService {
  readonly uuid: string
  private chrs: Record<string, EventTarget>
  constructor(uuid: string, chrs: Record<string, EventTarget>) { this.uuid = uuid; this.chrs = chrs }
  async getCharacteristic(u: number | string): Promise<EventTarget> {
    const c = this.chrs[canonical(u)]
    if (!c) throw new DOMException(`No Characteristics matching UUID ${canonical(u)} found in Service with UUID ${this.uuid}.`, 'NotFoundError')
    return c
  }
}

class SimGatt {
  connected = false
  /** The app's link, or the AppLoader's -- whichever the tag was running. */
  link: SimLink | null = null
  otaLink: SimOtaLink | null = null
  readonly chr = new SimCharacteristic(this)
  readonly otaCtrl = new SimOtaCharacteristic(this, 'control')
  readonly otaData = new SimOtaCharacteristic(this, 'data')
  private device: SimDevice
  private pending: Promise<this> | null = null
  /** Bumped by disconnect(): a connect still waiting is aborted, as in Chrome. */
  private attempt = 0
  constructor(device: SimDevice) { this.device = device }

  connect(): Promise<this> {
    if (this.connected) return Promise.resolve(this)
    // A Mac's Chrome that has forgotten the device: refused at once.
    if (forgottenBy(this.device)) return Promise.reject(noLongerInRange())
    if (!this.pending) this.pending = this.open().finally(() => { this.pending = null })
    return this.pending
  }

  private async open(): Promise<this> {
    const my = ++this.attempt
    const aborted = () => new DOMException('Connection attempt aborted.', 'AbortError')
    const tag = this.device.tag
    // Like a real connect, wait for the tag to advertise: it stops while it
    // paints, and out of range the connect waits too. Asleep or in stealth it
    // is refused at once (SimTag.connect), and the page's connect tries again.
    const waiting = () => tag.getView().phase === 'booting' || tag.getView().phase === 'off' || tag.advPaused || tag.away
    // A Mac's Chrome dropping the device while this waits: never answered,
    // not even by disconnect(). The next connect() is refused at once.
    const hang = () => { this.pending = null; return new Promise<never>(() => {}) }
    let t = 0
    for (;;) {
      for (; t < 90_000 && waiting(); t += 100) {
        await sleep(100)
        if (my !== this.attempt) throw aborted()
        if (forgottenBy(this.device)) return hang()
      }
      await sleep(120)                                 // a little connection latency
      t += 120
      if (my !== this.attempt) throw aborted()
      // It stopped advertising meanwhile (a paint began): a real connect has
      // seen no advert to answer yet, so it goes on waiting.
      if (!waiting() || t >= 90_000) break
    }
    try {
      if (tag.getView().phase === 'bootloader') {
        this.otaLink = tag.otaConnect(() => this.dropped())
      } else {
        this.link = tag.connect((bytes) => this.chr.deliver(bytes), () => this.dropped())
        simLink.attached = true
      }
    } catch (e) {
      throw new DOMException((e as Error).message, 'NetworkError')
    }
    this.connected = true
    return this
  }

  /** The tag dropped us (cap, reboot, sleep, DFU, batteries, the AppLoader's 0x04). */
  private dropped() {
    if (this.link) simLink.attached = false
    this.link = null
    this.otaLink = null
    this.connected = false
    this.device.dispatchEvent(new Event('gattserverdisconnected'))
  }

  async getPrimaryService(u: number | string): Promise<SimService> {
    if (!this.connected) throw new DOMException('GATT Server is disconnected. Cannot retrieve services. (Re)connect first with `device.gatt.connect`.', 'NetworkError')
    const id = canonical(u)
    const stale = this.device.tag.getSettings().staleGatt
    if ((this.link || (stale && this.otaLink)) && id === APP_SERVICE) return new SimService(id, { [APP_CHR]: this.chr })
    if (this.otaLink && !stale && id === OTA.service) return new SimService(id, { [OTA.control]: this.otaCtrl, [OTA.data]: this.otaData })
    throw new DOMException(`No Services matching UUID ${id} found in Device.`, 'NotFoundError')
  }

  disconnect() {
    this.attempt++
    if (!this.connected) return
    const l = this.link, o = this.otaLink
    if (l) simLink.attached = false
    this.link = null
    this.otaLink = null
    this.connected = false
    l?.close()
    o?.close()
    this.device.dispatchEvent(new Event('gattserverdisconnected'))
  }
}

/** The first app name a "Mac" saw for each address, as CoreBluetooth keeps
 *  it (and Windows): what staleGatt reports whatever the tag is called now. */
const firstNames = new Map<string, string>()

export class SimDevice extends EventTarget {
  readonly tag: SimTag
  readonly gatt: SimGatt
  readonly id: string
  constructor(tag: SimTag) {
    super()
    this.tag = tag
    this.gatt = new SimGatt(this)
    this.id = simDeviceId(tag)
  }
  /** The AppLoader advertises as "OTA"; the app as its name, OD + that in Home
   *  Assistant's window. With staleGatt, the first name the browser saw. */
  get name(): string {
    const app = this.tag.advName
    if (!firstNames.has(this.id)) firstNames.set(this.id, app)
    if (this.tag.getSettings().staleGatt) return firstNames.get(this.id)!
    return this.tag.getView().phase === 'bootloader' ? OTA.name : app
  }
}

/** The fake, typed as what OdLink.attach() expects: the device a chooser
 *  hands over, so its scan has just heard the tag (macForget). */
export function simBluetoothDevice(tag: SimTag): BluetoothDevice {
  simHeard(tag)
  return new SimDevice(tag) as unknown as BluetoothDevice
}

/** Whether a scan can hear the tag now: advertising (its app, not painting
 *  and not in stealth; or its AppLoader, as "OTA", with no phone on it) and
 *  in range. */
function audible(tag: SimTag): boolean {
  const v = tag.getView()
  if (tag.away) return false
  if (v.phase === 'advertising') return !tag.advPaused && !v.stealth && !v.resting
  return v.phase === 'bootloader' && !v.ota?.connected
}

const COMPANY_ID = 0x2446

/** A requestDevice() filter against what the device advertises: its name,
 *  services, and the manufacturer data of its app (company 0x2446). */
function matches(o: RequestDeviceOptions, d: SimDevice): boolean {
  if ('acceptAllDevices' in o && o.acceptAllDevices) return true
  const name = d.name
  const app = d.tag.getView().phase !== 'bootloader'
  const services = [app ? APP_SERVICE : canonical(OTA.service)]
  const filters: BluetoothLEScanFilter[] = 'filters' in o ? o.filters : []
  return filters.some((f) =>
    (f.name === undefined || f.name === name)
    && (f.namePrefix === undefined || name.startsWith(f.namePrefix))
    && (!f.services || f.services.every((u) => services.includes(canonical(u))))
    && (!f.manufacturerData || (app && f.manufacturerData.every((m) => m.companyIdentifier === COMPANY_ID))))
}

/**
 * A stand-in for the browser's chooser: it scans for `scanMs`, hears every tag
 * that is advertising, and hands over the first whose advert matches the
 * filters, as a user picking it at once would. Nothing matching: the
 * NotFoundError of a chooser closed with nothing picked. The transport's
 * DevChooser for the simulated tag (sim/connect.ts), and requestDevice in tests.
 */
export function simChooser(tags: () => SimTag[], scanMs = 0): (o: RequestDeviceOptions) => Promise<BluetoothDevice> {
  return async (o) => {
    if (scanMs > 0) await sleep(scanMs)
    const heard = tags().filter(audible)
    for (const t of heard) simHeard(t)
    for (const t of heard) {
      const d = new SimDevice(t)
      if (matches(o, d)) return d as unknown as BluetoothDevice
    }
    throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
  }
}
