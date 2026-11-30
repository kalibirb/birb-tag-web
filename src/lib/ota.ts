/**
 * Firmware update over Web Bluetooth, through the tag's Silicon Labs AppLoader.
 *
 * The sequence (ota-ota.md section 6; scripts/ble_ota.py, silabs-ble-ota):
 *
 *   check      parse the .gbl (lib/gbl.ts); the link must be unlocked
 *   enter      ENTER_DFU (0x0051) on the app link. The tag acks, closes the
 *              link itself and resets into its AppLoader, which advertises as
 *              "OTA" at the SAME address -- so the same BluetoothDevice
 *              reconnects without a second chooser, provided OTA_SERVICE was in
 *              the first chooser's optionalServices (transport.ts does that)
 *   reconnect  connect to the AppLoader. A connect that never comes up is
 *              retried for up to 45 s; the first link that does come up is
 *              the only chance, because the AppLoader boots the old app again
 *              as soon as that link drops (no data written yet). So if its
 *              service can't be found on that link, the update ends there
 *   start      control <- 0x00
 *   send       data <- 244 B chunks (a multiple of 4; the last one padded with
 *              0xFF), each acknowledged. The AppLoader writes straight over
 *              the old app: from the first chunk on, the tag can only boot
 *              its bootloader until an update completes
 *   finish     control <- 0x03; the write response is the verdict (image
 *              complete, CRC ok)
 *   reboot     control <- 0x04 (best effort), then disconnect: the AppLoader
 *              reboots into the new app once the link drops
 *   verify     reconnect to the app (it may paint its boot screen first, up
 *              to ~90 s), read the version, unlock again with this session's PIN
 *
 * A tag left in its AppLoader ("OTA") is never bricked: it waits there, with
 * no timeout, for a full upload -- recoverFromBootloader(). If no data had been
 * written yet, merely connecting to it and leaving boots the old app again.
 *
 * Apple's Bluetooth (Chrome on a Mac, Bluefy on an iPhone) keeps a copy of a
 * device's services and name per address, and firmware before 0.28 has no
 * Service Changed characteristic to tell it they changed. The AppLoader, at
 * the same address, then shows up with the app's services: no OTA service
 * (NotFoundError), and the tag is back on its app the moment we let go.
 * Nothing on this side clears that copy: such a tag is updated once from
 * Chrome on Android, then the Mac's Bluetooth restarted once
 * (transport.ts staleServicesAdvice).
 *
 * From an iPhone or iPad (Bluefy) an update doesn't work, whatever the tag's
 * firmware: IOS_NO_UPDATE.
 */
import { appleBluetooth, link, nameMemos } from './transport.ts'
import { GATT, OTA, OTA_ERRORS, OTA_OP, TAG_NAME_RE, isReservedTagName, type FirmwareVersion } from './protocol.ts'
import { LEGACY_NAME_PREFIX, TAG_NAME_PREFIX } from './bootscreen.ts'
import { parseGbl } from './gbl.ts'
import { isIOS } from './platform.ts'

export const OTA_SERVICE: string = OTA.service
export const OTA_CONTROL: string = OTA.control
export const OTA_DATA: string = OTA.data
/** What the AppLoader advertises as. Every tag in its bootloader has this name. */
export const OTA_NAME: string = OTA.name

/** Shown on an iPhone or iPad wherever an update starts or fails. */
export const IOS_NO_UPDATE = "Updates don't work from an iPhone or iPad (Bluefy). Use Chrome on Android, or Chrome or Edge on a computer."

export type OtaStage = 'check' | 'enter' | 'reconnect' | 'start' | 'send' | 'finish' | 'reboot' | 'verify' | 'done'

export interface OtaProgress {
  stage: OtaStage
  /** Bytes of the image acknowledged so far. */
  sent: number
  /** Bytes to send (the file, padded to a multiple of 4). */
  total: number
  message: string
}

export class OtaError extends Error {
  stage: OtaStage
  /** The tag is left in its AppLoader, advertising as "OTA", and needs
   *  recoverFromBootloader() (pickBootloader() finds it again). */
  stuckInBootloader: boolean
  /** The AppLoader's error code (0x80..0x89, see OTA_ERRORS) when the browser
   *  passed it on; Chrome on Android never does. */
  code?: number
  /** This browser showed the app's services in place of the AppLoader's (its
   *  stale copy, see the top of this file): trying again from here stops at
   *  the same step. The tag is back on its old firmware. */
  staleServices: boolean
  constructor(stage: OtaStage, message: string, opts: { stuck?: boolean; code?: number; stale?: boolean; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'OtaError'
    this.stage = stage
    this.stuckInBootloader = opts.stuck ?? false
    this.staleServices = opts.stale ?? false
    if (opts.code !== undefined) this.code = opts.code
  }
}

export interface OtaOptions {
  onProgress: (p: OtaProgress) => void
  /** Aborting stops sending and disconnects. Once data was written the tag
   *  stays in its bootloader (OtaError.stuckInBootloader). */
  signal?: AbortSignal
  /** Acknowledge only every 8th chunk (Android-style): about twice as fast.
   *  Ignored on macOS and iOS, where Chrome's write-without-response has no
   *  back-pressure and silently drops chunks. */
  fast?: boolean
}

/** Delays and deadlines, in ms. Mutable so tests can run the flow quickly. */
export const OTA_TIMING = {
  /** The tag closes the link after acking ENTER_DFU; after this we close it. */
  dfuCloseMs: 5_000,
  /** Before the first AppLoader connect: the reset, and its first adverts. */
  settleMs: 2_000,
  /** Keep trying to reach the AppLoader for this long. */
  reconnectMs: 45_000,
  /** One connect attempt. Chrome's connect() can hang; cancelled after this. */
  connectMs: 15_000,
  /** Each lookup of the AppLoader's service and characteristics: discovery
   *  can hang too. */
  discoverMs: 10_000,
  /** Between connect attempts that never came up. */
  retryMs: 1_500,
  /** The update never reached the bootloader: putting the app link back
   *  (connect, unlock) gets this long before the error is shown. */
  restoreMs: 20_000,
  /** Simplicity Connect's pauses before 0x00 and before 0x03. */
  startDelayMs: 200,
  endDelayMs: 500,
  /** One data write; the 0x03 verdict. */
  chunkMs: 10_000,
  endMs: 15_000,
  /** After 0x04, before we drop the link ourselves. */
  closeMs: 1_000,
  /** Wait for the app after the reboot: it may paint its boot screen first. */
  appBackMs: 90_000,
  /** Cancelling before any data: one connect-and-leave, which boots the old app. */
  releaseMs: 8_000,
}

/** Write sizes: 244 fits ATT MTU 247. If even the first write fails -- a
 *  smaller MTU, turning it into a long write the AppLoader may not take --
 *  restart with smaller ones. All multiples of 4. */
const CHUNK_SIZES = [OTA.maxWrite, 180, 20]
/** Fast mode: 7 writes without response, then 1 with (silabs-ble-ota FAST_WINDOW). */
const FAST_WINDOW = 8

class Aborted extends Error {
  constructor() { super('Cancelled.'); this.name = 'AbortError' }
}
/** A write that got no answer in time (as opposed to one the tag refused). */
class TimedOut extends Error {
  constructor(m: string) { super(m); this.name = 'TimeoutError' }
}
class FirstChunkFailed extends Error {
  readonly error: unknown
  constructor(e: unknown) { super(msg(e)); this.error = e }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const errName = (e: unknown) => (e as { name?: string } | null)?.name ?? ''

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Aborted()); return }
    const on = () => { clearTimeout(t); reject(new Aborted()) }
    const t = setTimeout(() => { signal?.removeEventListener('abort', on); resolve() }, Math.max(0, ms))
    signal?.addEventListener('abort', on, { once: true })
  })
}

/** Reject after `ms` (calling onTimeout first, e.g. to cancel a connect). */
function withTimeout<T>(p: Promise<T>, ms: number, what: string, onTimeout?: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      try { onTimeout?.() } catch { /* ignore */ }
      reject(new TimedOut(`${what}: no answer after ${Math.round(ms / 1000)} s`))
    }, ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

/** Stop waiting as soon as the signal fires; `p` itself carries on. */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p
  return new Promise((resolve, reject) => {
    if (signal.aborted) { p.catch(() => {}); reject(new Aborted()); return }
    const on = () => reject(new Aborted())
    signal.addEventListener('abort', on, { once: true })
    p.then((v) => { signal.removeEventListener('abort', on); resolve(v) },
      (e) => { signal.removeEventListener('abort', on); reject(e) })
  })
}

/** An AppLoader error code in a rejected write, if the browser passed one on
 *  ("GATT Error: 0x80", "0x0480", ...). */
function codeOf(e: unknown): number | undefined {
  const m = /\b0x(?:04)?(8[0-9a-f])\b/i.exec(msg(e))
  return m ? parseInt(m[1], 16) : undefined
}


/** The file padded with 0xFF to a multiple of 4: the AppLoader ignores
 *  whatever follows the END tag. */
function padImage(gbl: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(Math.ceil(gbl.length / 4) * 4).fill(0xff)
  out.set(gbl)
  return out
}

/** `simulated`: the tag is the simulator's, the one place a sim test image
 *  (random program data, lib/gbl.ts SIM_PRODUCT_ID) may go. */
function checkFile(gbl: Uint8Array, simulated: boolean): void {
  const info = parseGbl(gbl)
  if (info.errors.length) {
    const more = info.errors.length > 1 ? ` (and ${info.errors.length - 1} more problem${info.errors.length > 2 ? 's' : ''})` : ''
    throw new OtaError('check', `This firmware file can't be used: ${info.errors[0]}${more}`)
  }
  if (info.isSim && !simulated) throw new OtaError('check', 'This is test firmware for the simulated tag, not for a real one.')
}

const quietDisconnect = (d: BluetoothDevice) => { try { if (d.gatt?.connected) d.gatt.disconnect() } catch { /* ignore */ } }

/** The AppLoader's control and data characteristics on a connected server,
 *  each lookup bounded. The data characteristic exists only in the AppLoader:
 *  finding it is the proof we are talking to the bootloader. NotFoundError:
 *  the tag's app answered -- or this browser's stale copy of its services. */
async function findAppLoader(server: BluetoothRemoteGATTServer, signal?: AbortSignal) {
  const step = <T>(p: Promise<T>, what: string) => abortable(withTimeout(p, OTA_TIMING.discoverMs, what), signal)
  const svc = await step(server.getPrimaryService(OTA.service), 'looking for the update service')
  const control = await step(svc.getCharacteristic(OTA.control), 'looking for the update control point')
  const data = await step(svc.getCharacteristic(OTA.data), 'looking for the update data point')
  return { control, data }
}

/** First firmware whose GATT has Service Changed, so a Mac or an iPhone drops
 *  its copy of the tag's services when the AppLoader takes over. */
const SERVICE_CHANGED_SINCE = { major: 0, minor: 28 }
/** The tag's firmware has Service Changed; false when older or unknown. */
const hasServiceChanged = (fw: { major: number; minor: number } | null) =>
  !!fw && (fw.major > SERVICE_CHANGED_SINCE.major || (fw.major === SERVICE_CHANGED_SINCE.major && fw.minor >= SERVICE_CHANGED_SINCE.minor))

/** The one step that makes this browser's Bluetooth forget its copy of a
 *  tag's services. */
function restartBluetooth(): string {
  return appleBluetooth() ? "turn this Mac's Bluetooth off and on (or run: sudo pkill bluetoothd)" : "turn this computer's Bluetooth off and on"
}

/** The AppLoader looked like the app, on firmware without Service Changed:
 *  this browser's old copy of the services. Trying again from here can't help. */
const staleServices = () =>
  "This browser is using an old copy of the tag's Bluetooth services, so it can't see the update service the tag offers "
  + 'in update mode. That is typical of a Mac with tag firmware before 0.28. The tag has gone back to its '
  + 'normal firmware: nothing was changed. Update it once from Chrome on Android to 0.28 or later, then '
  + `${restartBluetooth()} so it forgets the old copy; after that, updates from here work.`

/** The same, on firmware that does tell the browser its services changed: a
 *  copy kept regardless, which a Bluetooth restart clears. Worth another try. */
const staleDespiteServiceChanged = () =>
  "This browser still showed the tag's normal Bluetooth services while the tag was in update mode, so the update "
  + "couldn't start. The tag has gone back to its normal firmware: nothing was changed. "
  + `${restartBluetooth().replace(/^./, (c) => c.toUpperCase())}, then try again — or update from Chrome on Android.`

/** The same on an iPhone or iPad, where trying again can't help; the dialog
 *  adds what does (IOS_NO_UPDATE). */
const notFromIOS = () => "The update couldn't start. The tag has gone back to its normal firmware: nothing was changed."

let running = false

// ------------------------------------------------------------------ session
/** One transfer to one device, from the AppLoader connect onwards. */
class Session {
  readonly device: BluetoothDevice
  readonly opts: OtaOptions
  readonly total: number
  /** The tag was already in its bootloader when we started (recovery): an
   *  abort or failure leaves it there whatever happened. */
  readonly startedStuck: boolean
  /** The tag acked ENTER_DFU: it certainly reset into its AppLoader. */
  readonly dfuAcked: boolean
  /** The firmware it was running before, if it said: whether its GATT has
   *  Service Changed. */
  readonly fwBefore: { major: number; minor: number } | null
  stage: OtaStage = 'enter'
  sent = 0
  /** A data write went out: the old app is (being) overwritten. */
  dataWritten = false
  /** A link came up after ENTER_DFU. Once it drops, an AppLoader whose old
   *  app is still whole boots that app: there is no second try. */
  linkUp = false
  /** Connected to the AppLoader and found its characteristics. */
  reachedAppLoader = false
  /** 0x03 didn't get an answer because the link dropped: the image may or may
   *  not have been installed. */
  uncertain = false
  private ctrl: BluetoothRemoteGATTCharacteristic | null = null
  private data: BluetoothRemoteGATTCharacteristic | null = null

  constructor(device: BluetoothDevice, opts: OtaOptions, total: number, startedStuck: boolean,
    entered: { dfuAcked: boolean; fwBefore: { major: number; minor: number } | null } = { dfuAcked: false, fwBefore: null }) {
    this.device = device
    this.opts = opts
    this.total = total
    this.startedStuck = startedStuck
    this.dfuAcked = entered.dfuAcked
    this.fwBefore = entered.fwBefore
  }

  report(stage: OtaStage, message: string) {
    this.stage = stage
    try { this.opts.onProgress({ stage, sent: this.sent, total: this.total, message }) } catch { /* a UI bug must not kill a flash */ }
  }

  get signal() { return this.opts.signal }

  /** The tag closes the app link itself after the ack; give it a moment. */
  async waitForAppClose(): Promise<void> {
    const g = this.device.gatt
    if (!g?.connected) return
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(t); this.device.removeEventListener('gattserverdisconnected', done); resolve() }
      const t = setTimeout(done, OTA_TIMING.dfuCloseMs)
      this.device.addEventListener('gattserverdisconnected', done)
    })
    quietDisconnect(this.device)
  }

  /** Reach the AppLoader: connect, and find its service and both characteristics. */
  async connectAppLoader(settle: boolean): Promise<void> {
    this.report('reconnect', 'Waiting for the tag to restart in its bootloader')
    if (settle) await sleep(OTA_TIMING.settleMs, this.signal)
    const deadline = Date.now() + OTA_TIMING.reconnectMs
    for (let attempt = 1; ; attempt++) {
      this.report('reconnect', attempt === 1 ? 'Connecting to the bootloader' : `Connecting to the bootloader (attempt ${attempt})`)
      let server: BluetoothRemoteGATTServer
      try {
        const gatt = this.device.gatt
        if (!gatt) throw new Error('This device has no GATT server.')
        server = await abortable(withTimeout(gatt.connect(), OTA_TIMING.connectMs, 'connect', () => gatt.disconnect()), this.signal)
      } catch (e) {
        if (e instanceof Aborted) throw e
        quietDisconnect(this.device)
        if (errName(e) === 'SecurityError' || /no longer in range/i.test(msg(e))) {
          throw new OtaError('reconnect',
            'The browser needs you to pick the tag again: in its bootloader it shows up as "OTA".',
            { stuck: true, cause: e })
        }
        // The link never came up, so the AppLoader hasn't seen us: trying
        // again changes nothing on the tag.
        if (Date.now() + OTA_TIMING.retryMs > deadline) break
        await sleep(OTA_TIMING.retryMs, this.signal)
        continue
      }
      this.linkUp = true
      try {
        const { control, data } = await findAppLoader(server, this.signal)
        this.ctrl = control
        this.data = data
        this.reachedAppLoader = true
        return
      } catch (e) {
        if (e instanceof Aborted) throw e
        quietDisconnect(this.device)
        // Recovering a tag whose app is overwritten: its AppLoader stays put
        // when the link drops, so another try is safe. (If its app was whole
        // after all, the next try finds that app, and says so.)
        const again = this.startedStuck && errName(e) !== 'NotFoundError' && Date.now() + OTA_TIMING.retryMs <= deadline
        if (!again) throw this.notReached(e, attempt === 1)
        await sleep(OTA_TIMING.retryMs, this.signal)
      }
    }
    throw new OtaError('reconnect',
      'The tag\'s bootloader didn\'t answer. The tag is probably waiting as "OTA": keep it close and send the firmware again.',
      { stuck: true })
  }

  /** A link came up, but its AppLoader service couldn't be used (`e`).
   *  `firstTry`: no connect attempt before this one. */
  private notReached(e: unknown, firstTry: boolean): OtaError {
    if (errName(e) === 'NotFoundError') {
      if (this.startedStuck) {
        return new OtaError('reconnect', "This tag isn't in its bootloader: it is running its app. Connect to it normally.", { cause: e })
      }
      // The app's services where the AppLoader should be. After an ack, on
      // the first link: this browser's stale copy of them (see the top of
      // this file). No ack: it may never have switched. After a failed
      // connect: more likely the AppLoader saw that attempt and left.
      if (this.dfuAcked && firstTry) {
        if (isIOS()) return new OtaError('reconnect', notFromIOS(), { stale: true, cause: e })
        return hasServiceChanged(this.fwBefore)
          ? new OtaError('reconnect', staleDespiteServiceChanged(), { cause: e })
          : new OtaError('reconnect', staleServices(), { stale: true, cause: e })
      }
      return new OtaError('reconnect', this.dfuAcked
        ? 'The tag went back to its normal firmware before the update could start: nothing was changed. Keep it close and try again.'
        : "The tag didn't switch to its bootloader: it is still running its app. Nothing was changed.",
      { cause: e })
    }
    if (this.startedStuck) {
      return new OtaError('reconnect',
        `The tag's bootloader didn't list its update service (${msg(e)}). If the tag still shows up as "OTA", keep it close and send the firmware again.`,
        { stuck: true, cause: e })
    }
    return new OtaError('reconnect',
      `Connected to the tag after its restart, but couldn't find its update service (${msg(e)}). The tag has gone back to its normal firmware: nothing was changed. Try again.`,
      { cause: e })
  }

  /** start / send / finish / reboot. */
  async transfer(image: Uint8Array<ArrayBuffer>): Promise<void> {
    const ctrl = this.ctrl!, data = this.data!
    const onAbort = () => quietDisconnect(this.device)
    this.signal?.addEventListener('abort', onAbort)
    try {
      for (let k = 0; ; k++) {
        this.sent = 0
        this.report('start', k === 0 ? 'Starting the update' : `Starting again with ${CHUNK_SIZES[k]} B writes`)
        await sleep(OTA_TIMING.startDelayMs, this.signal)
        try {
          await abortable(withTimeout(ctrl.writeValueWithResponse(Uint8Array.of(OTA_OP.START)), OTA_TIMING.chunkMs, 'start'), this.signal)
        } catch (e) {
          if (e instanceof Aborted) throw e
          throw new OtaError('start', `The bootloader didn't accept the start of the update: ${msg(e)}`,
            { stuck: this.startedStuck || this.dataWritten, code: codeOf(e), cause: e })
        }
        try {
          await this.sendAll(data, image, CHUNK_SIZES[k])
          break
        } catch (e) {
          if (e instanceof FirstChunkFailed && k + 1 < CHUNK_SIZES.length && this.device.gatt?.connected) continue
          if (e instanceof FirstChunkFailed) {
            throw new OtaError('send', `The bootloader refused the firmware data: ${msg(e.error)}`,
              { stuck: true, code: codeOf(e.error), cause: e.error })
          }
          throw e
        }
      }
    } finally {
      this.signal?.removeEventListener('abort', onAbort)
    }
    // From here on the transfer is complete: finish it even if cancelled.
    this.report('finish', 'Checking the firmware on the tag')
    await sleep(OTA_TIMING.endDelayMs)
    try {
      await withTimeout(ctrl.writeValueWithResponse(Uint8Array.of(OTA_OP.END)), OTA_TIMING.endMs, 'finish')
    } catch (e) {
      if (errName(e) === 'NetworkError' || !this.device.gatt?.connected) {
        // The link went at the last step. The image is installed as soon as
        // the chunk with the END tag was processed, so this may still have
        // worked: the version after the reboot tells.
        this.uncertain = true
      } else {
        const code = codeOf(e)
        quietDisconnect(this.device)
        throw new OtaError('finish',
          `The tag rejected the firmware${code !== undefined ? ` (${OTA_ERRORS[code] ?? `error 0x${code.toString(16)}`})` : ''}. It stays in its bootloader ("OTA") until an update completes: send the file again.`,
          { stuck: true, code, cause: e })
      }
    }
    this.report('reboot', this.uncertain ? 'The link dropped at the last step; checking whether the tag restarted' : 'Restarting the tag')
    if (!this.uncertain) {
      try { await withTimeout(ctrl.writeValueWithResponse(Uint8Array.of(OTA_OP.CLOSE)), 2_000, 'close') } catch { /* optional */ }
      await sleep(OTA_TIMING.closeMs)
    }
    quietDisconnect(this.device)
  }

  private async sendAll(data: BluetoothRemoteGATTCharacteristic, image: Uint8Array<ArrayBuffer>, size: number): Promise<void> {
    const fast = !!this.opts.fast && !appleBluetooth()
      && typeof data.writeValueWithoutResponse === 'function' && data.properties?.writeWithoutResponse !== false
    const n = Math.ceil(image.length / size)
    this.report('send', `Sending the firmware (${n} writes)`)
    for (let i = 0; i < n; i++) {
      if (this.signal?.aborted) throw new Aborted()
      const off = i * size
      const chunk = image.subarray(off, Math.min(off + size, image.length))
      const acked = !fast || i === n - 1 || i % FAST_WINDOW === FAST_WINDOW - 1
      this.dataWritten = true
      try {
        const w = acked ? data.writeValueWithResponse(chunk) : data.writeValueWithoutResponse(chunk)
        await abortable(withTimeout(w, OTA_TIMING.chunkMs, `write ${i + 1}/${n}`), this.signal)
      } catch (e) {
        if (e instanceof Aborted || this.signal?.aborted) throw new Aborted()
        // Only a write the bootloader actually REFUSED says "try smaller
        // writes". A timed-out first write may still be in flight, so a retry
        // on this link would collide with it: fail clearly instead.
        if (i === 0 && e instanceof TimedOut) {
          quietDisconnect(this.device)
          throw new OtaError('send', "The bootloader didn't answer the first write. The tag waits in update mode (\"OTA\"): send the file again.",
            { stuck: true, cause: e })
        }
        if (i === 0 && errName(e) !== 'NetworkError' && this.device.gatt?.connected) throw new FirstChunkFailed(e)
        const lost = errName(e) === 'NetworkError' || !this.device.gatt?.connected
        quietDisconnect(this.device)
        throw new OtaError('send',
          `${lost ? 'The connection dropped' : 'The tag refused the data'} at ${off.toLocaleString('en-US')} of ${image.length.toLocaleString('en-US')} B. `
          + 'The tag stays in its bootloader ("OTA") until an update completes: send the file again.',
          { stuck: true, code: codeOf(e), cause: e })
      }
      this.sent = Math.min(off + size, image.length)
      this.report('send', `Sent ${this.sent.toLocaleString('en-US')} of ${image.length.toLocaleString('en-US')} B`)
    }
  }

  /** Cancelled before any data: connect and leave, which boots the old app. */
  private async release(): Promise<boolean> {
    const gatt = this.device.gatt
    if (!gatt) return false
    try {
      await withTimeout(gatt.connect(), OTA_TIMING.releaseMs, 'connect', () => gatt.disconnect())
      quietDisconnect(this.device)
      return true
    } catch {
      quietDisconnect(this.device)
      return false
    }
  }

  /** Turn whatever went wrong into an OtaError, leaving the tag as safe as possible. */
  async fail(e: unknown): Promise<OtaError> {
    const aborted = e instanceof Aborted || !!this.signal?.aborted
    if (!aborted) {
      quietDisconnect(this.device)
      if (e instanceof OtaError) return e
      return new OtaError(this.stage, msg(e), { stuck: this.startedStuck || this.dataWritten, code: codeOf(e), cause: e })
    }
    if (this.startedStuck) {
      quietDisconnect(this.device)
      return new OtaError(this.stage, 'Cancelled. The tag is still in its bootloader ("OTA").', { stuck: true })
    }
    if (this.dataWritten) {
      quietDisconnect(this.device)
      return new OtaError(this.stage,
        'Cancelled mid-transfer. Part of the old firmware is already overwritten, so the tag waits in its bootloader ("OTA") until an update completes.',
        { stuck: true })
    }
    // No data yet: the AppLoader boots the old app once someone connects and
    // leaves. If a link came up, leaving is enough; otherwise connect once.
    let released = this.linkUp
    if (released) quietDisconnect(this.device)
    else released = await this.release()
    return new OtaError(this.stage, released
      ? 'Cancelled. Nothing was written: the tag goes back to its old firmware.'
      : 'Cancelled. The tag is still waiting in its bootloader ("OTA"): connect to it and leave, or send the firmware again.',
      { stuck: !released })
  }

  /** The update never reached the bootloader and the tag is on its app
   *  again: put the link back as it was, unlocked with this session's PIN.
   *  Best effort and bounded (restoreMs, or Stop), so the error behind it is
   *  always shown. */
  async restoreApp(pin: string | null): Promise<void> {
    const cancel = () => {
      if (link.getState().phase === 'connecting') { try { this.device.gatt?.disconnect() } catch { /* ignore */ } }
    }
    const back = (async () => {
      await link.attach(this.device)
      if (pin && link.getState().phase === 'ready') await link.unlock(pin)
    })()
    this.signal?.addEventListener('abort', cancel)
    try {
      await abortable(withTimeout(back, OTA_TIMING.restoreMs, 'reconnect', cancel), this.signal)
    } catch { /* not back in time, or stopped */ } finally {
      this.signal?.removeEventListener('abort', cancel)
    }
  }

  /** verify: reconnect to the app, read its version, unlock again. */
  async comeBack(pin: string | null): Promise<string | null> {
    this.report('verify', 'Waiting for the tag to restart with its new firmware')
    const deadline = Date.now() + OTA_TIMING.appBackMs
    let inBootloader = false
    for (;;) {
      if (this.signal?.aborted) throw this.stopWaiting()
      const p = link.attach(this.device)
      // Chrome's connect() can wait forever; disconnect() cancels it, which
      // also settles attach() before the next try.
      const cancel = () => { try { this.device.gatt?.disconnect() } catch { /* ignore */ } }
      const timer = setTimeout(cancel, OTA_TIMING.connectMs)
      this.signal?.addEventListener('abort', cancel)
      try {
        await p
        break
      } catch (e) {
        if (this.signal?.aborted) throw this.stopWaiting()
        // NotFoundError: connected, but it is the AppLoader, not the app.
        inBootloader = errName(e) === 'NotFoundError'
        if (Date.now() + OTA_TIMING.retryMs > deadline) break
        await sleep(OTA_TIMING.retryMs, this.signal).catch(() => {})
      } finally {
        clearTimeout(timer)
        this.signal?.removeEventListener('abort', cancel)
      }
    }
    const st = link.getState()
    if (st.phase !== 'ready') {
      if (inBootloader) {
        throw new OtaError('verify',
          'The tag restarted in its bootloader, not the new firmware ("OTA"). Send the file again.', { stuck: true })
      }
      throw new OtaError('verify', this.uncertain
        ? 'The link dropped as the update finished, and the tag hasn\'t come back. If it shows up as "OTA", send the firmware again.'
        : 'The tag accepted the firmware but hasn\'t come back yet. Keep it close and connect again.',
      { stuck: this.uncertain })
    }
    let version: string | null = null
    try { version = (await link.firmwareVersion()).text } catch { /* shown as unknown */ }
    if (pin) {
      try {
        await link.unlock(pin)
      } catch {
        this.report('verify', "The PIN from before didn't unlock it: enter the one on the tag's screen.")
      }
    }
    return version
  }

  private stopWaiting(): OtaError {
    return new OtaError('verify', this.uncertain
      ? 'Stopped waiting. The link dropped as the update finished: if the tag shows up as "OTA", send the firmware again.'
      : 'Stopped waiting. The update itself finished: connect again to see the new version.',
    { stuck: this.uncertain })
  }
}

// ---------------------------------------------------------------------- API
/**
 * Update the connected tag. The link must be connected and unlocked (not
 * mustChangePin). Resolves once the tag is back on its app, reconnected and,
 * if this session knew its PIN, unlocked. Throws OtaError; when
 * `stuckInBootloader` is set the tag is waiting as "OTA" for
 * recoverFromBootloader().
 */
export async function updateFirmware(gbl: Uint8Array, opts: OtaOptions): Promise<{ versionBefore: string | null; versionAfter: string | null }> {
  if (running) throw new OtaError('check', 'A firmware update is already running.')
  running = true
  try {
    checkFile(gbl, link.isSimulated())
    const image = padImage(gbl)
    const st = link.getState()
    if (st.phase !== 'ready') {
      throw new OtaError('check', st.phase === 'busy' ? 'The tag is busy: wait until it has finished.' : 'Connect to the tag first.')
    }
    if (!st.unlocked) throw new OtaError('check', "Unlock the tag with the PIN on its screen first.")
    if (st.mustChangePin) throw new OtaError('check', 'Set your own PIN first.')
    if (opts.signal?.aborted) throw new OtaError('check', 'Cancelled.')
    const progress = (stage: OtaStage, message: string) => {
      try { opts.onProgress({ stage, sent: 0, total: image.length, message }) } catch { /* ignore */ }
    }
    progress('check', 'Reading the current firmware version')
    let fwBefore: FirmwareVersion | null = null
    try { fwBefore = await abortable(link.firmwareVersion(), opts.signal) } catch { /* unknown, or stopped */ }
    const versionBefore = fwBefore?.text ?? null
    // The tag keeps its PIN across the update; remember it to unlock again.
    const pin = link.sessionPin
    // Last point where Stop changes nothing on the tag.
    if (opts.signal?.aborted) throw new OtaError('check', 'Cancelled. Nothing was changed.')

    progress('enter', 'Asking the tag to restart in its bootloader')
    let entered: { device: BluetoothDevice; acked: boolean }
    try {
      entered = await link.enterBootloader()
    } catch (e) {
      throw new OtaError('enter', msg(e), { cause: e })
    }

    const s = new Session(entered.device, opts, image.length, false, { dfuAcked: entered.acked, fwBefore })
    try {
      await s.waitForAppClose()
      await s.connectAppLoader(true)
      await s.transfer(image)
    } catch (e) {
      const err = await s.fail(e)
      // Never reached the bootloader and the app is running again: put the
      // link back as it was.
      if (err.stage === 'reconnect' && !err.stuckInBootloader && !s.reachedAppLoader && !opts.signal?.aborted) {
        await s.restoreApp(pin)
      }
      throw err
    }
    // The image is installed by now. Not getting back in (slow reconnect, or
    // Stop while waiting) doesn't undo that: report success without a version.
    try {
      const versionAfter = await s.comeBack(pin)
      s.report('done', versionAfter ? `Updated: now running ${versionAfter}` : 'Updated')
      return { versionBefore, versionAfter }
    } catch (e) {
      if (e instanceof OtaError && !e.stuckInBootloader) {
        s.report('done', `Updated. ${e.message}`)
        return { versionBefore, versionAfter: null }
      }
      throw e
    }
  } finally {
    running = false
  }
}

/**
 * Find a tag waiting in its bootloader. It advertises only the name "OTA" (no
 * service UUID), so the chooser filters by name. But Chrome on a Mac matches
 * the filters against the name the Mac kept for that address, so a tag it has
 * seen before never shows up as "OTA": the tag's own names are offered too
 * (default ones by prefix, chosen ones this browser has seen), and whatever is
 * picked is checked for the AppLoader's data characteristic. It is returned
 * still connected: leaving an AppLoader whose old app is whole would boot that
 * app. Must run from a user gesture. A device picked earlier in this session
 * has the same `id` when it is the same tag.
 */
export async function pickBootloader(): Promise<BluetoothDevice> {
  if (typeof navigator === 'undefined' || !('bluetooth' in navigator)) {
    throw new Error('Web Bluetooth is unavailable in this browser.')
  }
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ name: OTA.name }, { namePrefix: TAG_NAME_PREFIX }, { namePrefix: LEGACY_NAME_PREFIX },
      ...chosenNamesSeen().map((name) => ({ name }))],
    optionalServices: [OTA.service, GATT.service],
  })
  await confirmAppLoader(device)
  return device
}

/** The most chosen names offered: enough for anyone's tags, and a short
 *  filter list for the chooser. */
const CHOSEN_NAMES_MAX = 16

/** Names owners chose that tags have told this browser (transport.ts
 *  nameMemos, one per device address). Only real chosen names: the default
 *  ones are matched by prefix. None in a private window or with storage
 *  blocked: the prefixes still find default names. */
function chosenNamesSeen(): string[] {
  const out = new Set<string>()
  for (const { name } of nameMemos()) {
    if (out.size >= CHOSEN_NAMES_MAX) break
    if (TAG_NAME_RE.test(name) && !isReservedTagName(name)) out.add(name)
  }
  return [...out]
}

/** Connect to a picked device and check it is an AppLoader. The errors are
 *  plain Errors, never the chooser's "nothing picked" NotFoundError. */
export async function confirmAppLoader(device: BluetoothDevice): Promise<void> {
  const gatt = device.gatt
  if (!gatt) throw new Error("This device can't be connected to.")
  let server: BluetoothRemoteGATTServer
  try {
    server = await withTimeout(gatt.connect(), OTA_TIMING.connectMs, 'connect', () => gatt.disconnect())
  } catch (e) {
    quietDisconnect(device)
    throw new Error(`Couldn't connect to the tag (${msg(e)}). Keep it close and try again.`, { cause: e })
  }
  try {
    await findAppLoader(server)
  } catch (e) {
    quietDisconnect(device)
    if (errName(e) !== 'NotFoundError') throw new Error(`Couldn't check the tag (${msg(e)}). Keep it close and try again.`, { cause: e })
    throw new Error(appleBluetooth()
      ? "This tag isn't waiting in update mode as far as this browser can tell: it is running its normal firmware, so "
        + "connect to it normally. If it won't connect normally either, this browser is using an old copy of its services "
        + '(typical of a Mac or an iPhone): finish the update from Chrome on Android.'
      : "This tag isn't waiting in update mode: it is running its normal firmware. Connect to it normally.",
    { cause: e })
  }
}

/** On a Mac, a tag on firmware before 0.28 can't be updated from here (the
 *  stale copy of its services, see the top of this file). An iPhone or iPad
 *  can't update any: IOS_NO_UPDATE. */
export function updateNeedsAndroid(fw: { major: number; minor: number } | null): boolean {
  return !!fw && appleBluetooth() && !isIOS() && !hasServiceChanged(fw)
}

/**
 * Get a device for recovery (pickBootloader(), or the simulated tag's) from a
 * dialog that may be closed meanwhile: if `cancelled()` by the time the device
 * is in hand, its link is closed and null comes back, so nothing starts in the
 * background.
 */
export async function pickUnlessCancelled(pick: () => Promise<BluetoothDevice>, cancelled: () => boolean): Promise<BluetoothDevice | null> {
  const device = await pick()
  if (!cancelled()) return device
  quietDisconnect(device)
  return null
}

/**
 * Send firmware to a tag already in its AppLoader (an interrupted update, or
 * one picked with pickBootloader()). No PIN is needed: the AppLoader has none.
 * Afterwards it reconnects to the app if the link is free, and unlocks with
 * this session's PIN for that tag if there is one; versionAfter is null when
 * the tag could not be reached again (the update itself succeeded).
 */
export async function recoverFromBootloader(device: BluetoothDevice, gbl: Uint8Array, opts: OtaOptions): Promise<{ versionAfter: string | null }> {
  if (running) throw new OtaError('check', 'A firmware update is already running.', { stuck: true })
  running = true
  try {
    try { checkFile(gbl, link.isSimulated(device)) } catch (e) { (e as OtaError).stuckInBootloader = true; throw e }
    const image = padImage(gbl)
    const pin = link.sessionPinFor(device)
    const s = new Session(device, opts, image.length, true)
    try {
      await s.connectAppLoader(false)
      await s.transfer(image)
    } catch (e) {
      throw await s.fail(e)
    }
    const p = link.getState().phase
    if (p === 'ready' || p === 'busy' || p === 'connecting') {
      s.report('done', 'Updated. Connect to the tag to see its new version.')
      return { versionAfter: null }
    }
    try {
      const versionAfter = await s.comeBack(pin)
      s.report('done', versionAfter ? `Updated: now running ${versionAfter}` : 'Updated')
      return { versionAfter }
    } catch (e) {
      if (e instanceof OtaError && !e.stuckInBootloader) {
        s.report('done', `Updated. ${e.message}`)
        return { versionAfter: null }
      }
      throw e
    }
  } finally {
    running = false
  }
}
