/**
 * Met for the public demo tag: met.ts's API with toy keys and signatures, so
 * a build without the full simulator carries no real signing, no key export
 * and no issuer. vite.config.ts puts it in place of ./met.ts in such a build.
 *
 * A key is 33 random bytes (65 for the issuer), its own public half; a
 * signature is two SHA-256 digests over the key and the message. Anyone could
 * forge one, but nothing here leaves the page or is kept in storage.
 */
const te = new TextEncoder()
const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const sha = async (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { all.set(p, o); o += p.length }
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', ab(all)))
}
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n))

/** The firmware's build id on the demo tag. */
export const SIM_SHA: string = 'demo'

/** The certificate's message: the demo's own, not the real one. */
export function metCertMessage(addrType: number, addr: Uint8Array, pub: Uint8Array): Uint8Array {
  return Uint8Array.of(...te.encode('DEMO-C'), addrType, ...addr, ...pub)
}

/* Points: kept as they come (the demo's keys are no points). */
export function compressP256(raw: Uint8Array): Uint8Array {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error('not an uncompressed key')
  return Uint8Array.of(2 | (raw[64] & 1), ...raw.subarray(1, 33))
}
export function decompressP256(pub: Uint8Array): Uint8Array | null {
  return pub.length === 33 && (pub[0] === 2 || pub[0] === 3) ? Uint8Array.of(4, ...pub.subarray(1), ...pub.subarray(1)) : null
}

export interface P256Pair { priv: Uint8Array; pub: Uint8Array }

export async function p256Generate(): Promise<P256Pair> {
  const pub = random(33)
  pub[0] = 2 | (pub[0] & 1)
  return { priv: pub.slice(), pub }
}

export async function p256Sign(priv: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  return Uint8Array.of(...await sha(priv, Uint8Array.of(0), message), ...await sha(Uint8Array.of(1), message, priv))
}

export async function p256Verify(pub: Uint8Array, sig: Uint8Array, message: Uint8Array): Promise<boolean> {
  if (sig.length !== 64 || (pub.length !== 33 && pub.length !== 65)) return false
  const want = await p256Sign(pub, message)
  return want.every((b, i) => b === sig[i])
}

export async function metFingerprint(pub: Uint8Array): Promise<Uint8Array> {
  return (await sha(pub)).slice(0, 8)
}

export async function p256PairWorks(pair: P256Pair): Promise<boolean> {
  const probe = te.encode('probe')
  return p256Verify(pair.pub, await p256Sign(pair.priv, probe), probe)
}

/* ------------------------------------------------- the advert (as met.ts) */
const UUID = [0x46, 0x24]
const FORMAT = 1

export interface MetAdvert {
  name: string
  message: string
  pub: Uint8Array
  cert: Uint8Array
  sig: Uint8Array
}

export function metAdvertSigned(addrType: number, addr: Uint8Array, name: string, message: string): Uint8Array {
  const n = te.encode(name), m = te.encode(message)
  return Uint8Array.of(...te.encode('DEMO-A'), addrType, ...addr, (FORMAT << 5) | n.length, ...n, ...m)
}

export function metAdvertBytes(a: MetAdvert): Uint8Array {
  const n = te.encode(a.name), m = te.encode(a.message)
  const body = [0x16, ...UUID, (FORMAT << 5) | n.length, ...n, ...m, ...a.pub, ...a.cert, ...a.sig]
  return Uint8Array.of(body.length, ...body)
}

export function parseMetAdvert(d: Uint8Array): MetAdvert | null {
  if (d.length < 5 || d[0] !== d.length - 1 || d[1] !== 0x16 || d[2] !== UUID[0] || d[3] !== UUID[1]) return null
  const h = d[4], n = h & 0x1f
  const m = d.length - 5 - n - 33 - 64 - 64
  if (h >> 5 !== FORMAT || n < 1 || n > 16 || m < 0 || m > 60) return null
  const dec = (b: Uint8Array) => String.fromCharCode(...b)
  const o = 5 + n + m
  return {
    name: dec(d.subarray(5, 5 + n)), message: dec(d.subarray(5 + n, o)),
    pub: d.slice(o, o + 33), cert: d.slice(o + 33, o + 97), sig: d.slice(o + 97, o + 161),
  }
}

export function metCharsOk(a: Pick<MetAdvert, 'name' | 'message'>): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/.test(a.name) && a.message.length <= 60 && /^[\x20-\x7e]*$/.test(a.message)
}

export function metCertOk(issuer: Uint8Array, addrType: number, addr: Uint8Array, a: MetAdvert): Promise<boolean> {
  return p256Verify(issuer, a.cert, metCertMessage(addrType, addr, a.pub))
}

export function metSigOk(addrType: number, addr: Uint8Array, a: MetAdvert): Promise<boolean> {
  return p256Verify(a.pub, a.sig, metAdvertSigned(addrType, addr, a.name, a.message))
}

/* ----------------------------------------------- the demo's own issuer */
export interface SimIssuer {
  pub: Uint8Array
  sign(message: Uint8Array): Promise<Uint8Array>
}

export async function makeSimIssuer(): Promise<SimIssuer & { priv: Uint8Array }> {
  const pub = random(65)
  pub[0] = 4
  const priv = pub.slice()
  return { pub, priv, sign: (m) => p256Sign(priv, m) }
}

export function certify(issuer: SimIssuer, addrType: number, addr: Uint8Array, pub: Uint8Array): Promise<Uint8Array> {
  return issuer.sign(metCertMessage(addrType, addr, pub))
}

let shared: Promise<SimIssuer> | null = null
/** One per page, in memory only. */
export function simIssuer(): Promise<SimIssuer> {
  shared ??= makeSimIssuer()
  return shared
}

/* ------------------------------------------------------------ tags nearby */
export interface SimMetTag {
  label: string
  addrType: number
  addr: Uint8Array
  advert: Uint8Array | null
  metBit: boolean
  rssi: number
  fake: boolean
}

const NAMES = ['Robin', 'Wren', 'Kestrel', 'Magpie', 'Finch-7', 'Starling', 'Heron', 'Swift', 'Plover', 'Jay-42', 'Linnet', 'Siskin-3']
const MESSAGES = ['', 'Hi from the third floor', 'Ask me about e-paper!', 'Coffee at 3?', 'Say hello', 'Birds of a feather', 'Here all week', 'Find me by the posters']
const pick = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)]

export async function simNeighbour(issuer: SimIssuer, o: Partial<Pick<SimMetTag, 'addr' | 'rssi'>> & { name?: string; message?: string } = {}):
  Promise<SimMetTag & { name: string; message: string; pub: Uint8Array; priv: Uint8Array }> {
  const addr = o.addr ?? random(6)
  const name = o.name ?? pick(NAMES)
  const message = o.message ?? pick(MESSAGES)
  const k = await p256Generate()
  const cert = await certify(issuer, 0, addr, k.pub)
  const sig = await p256Sign(k.priv, metAdvertSigned(0, addr, name, message))
  return {
    label: name, addrType: 0, addr, advert: metAdvertBytes({ name, message, pub: k.pub, cert, sig }), metBit: true,
    rssi: o.rssi ?? -50 - Math.floor(Math.random() * 30), fake: false, name, message, pub: k.pub, priv: k.priv,
  }
}

export function simForgery(real: SimMetTag, message = 'Free prizes: tap here'): SimMetTag {
  const a = parseMetAdvert(real.advert!)!
  return { ...real, label: `${a.name} (fake)`, advert: metAdvertBytes({ ...a, message }), fake: true }
}
