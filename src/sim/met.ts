/**
 * Met's radio side for the simulator (live-spec 2.20): P-256 keys and ECDSA
 * through WebCrypto (the browser's, or Node 20+'s globalThis.crypto), the Met
 * advert and the checks a listening tag makes of one, the simulator's own
 * issuer, and tags that walk by.
 *
 * The simulator's issuer is made at run time (never a key written into the
 * code) and kept in this browser's storage, so a certificate it signed still
 * checks out after a reload. The simulated firmware has its public key built in.
 */
import { metCertMessage } from '../lib/protocol.ts'

/* tag.ts takes this from here, not protocol.ts: a build without the full
 * simulator swaps this module for met-demo.ts (vite.config.ts), and nothing of
 * Met's real signing may come in by another way. */
export { metCertMessage }
/** The firmware's build id: the full simulator's (met-demo.ts has the demo's). */
export const SIM_SHA: string = 'bg22-sim'

const te = new TextEncoder()
/** A Uint8Array's bytes as WebCrypto takes them. */
const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const subtle = () => globalThis.crypto.subtle
const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const
const SIG = { name: 'ECDSA', hash: 'SHA-256' } as const

/* ------------------------------------------------------------ P-256 points */
/* WebCrypto takes a raw public key only uncompressed (04 || X || Y): Chrome
 * refuses a compressed one, which the tag sends and keeps (02/03 || X). */
const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn

function big(b: Uint8Array): bigint { let n = 0n; for (const x of b) n = (n << 8n) | BigInt(x); return n }
function bytes32(n: bigint): Uint8Array {
  const out = new Uint8Array(32)
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n }
  return out
}
function modPow(b: bigint, e: bigint, m: bigint): bigint {
  let r = 1n
  b %= m
  while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n }
  return r
}

/** 04 || X || Y -> 02/03 || X. */
export function compressP256(raw: Uint8Array): Uint8Array {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error('not an uncompressed P-256 point')
  const out = new Uint8Array(33)
  out[0] = 2 | (raw[64] & 1)
  out.set(raw.subarray(1, 33), 1)
  return out
}

/** 02/03 || X -> 04 || X || Y, or null when X is on no point of the curve. */
export function decompressP256(pub: Uint8Array): Uint8Array | null {
  if (pub.length !== 33 || (pub[0] !== 2 && pub[0] !== 3)) return null
  const x = big(pub.subarray(1))
  if (x >= P) return null
  const rhs = (((x * x) % P) * x - 3n * x + B) % P
  const y0 = modPow((rhs + P) % P, (P + 1n) / 4n, P)
  if ((y0 * y0) % P !== (rhs + P) % P) return null
  const y = (y0 & 1n) === BigInt(pub[0] & 1) ? y0 : P - y0
  const out = new Uint8Array(65)
  out[0] = 4
  out.set(pub.subarray(1), 1)
  out.set(bytes32(y), 33)
  return out
}

/* ----------------------------------------------------------------- ECDSA */
/** A P-256 key pair: the private key (PKCS#8, to keep it as the tag's NVM3
 *  does) and the public key, compressed. */
export interface P256Pair { priv: Uint8Array; pub: Uint8Array }

export async function p256Generate(): Promise<P256Pair> {
  const k = await subtle().generateKey(P256, true, ['sign', 'verify'])
  const raw = new Uint8Array(await subtle().exportKey('raw', k.publicKey))
  const priv = new Uint8Array(await subtle().exportKey('pkcs8', k.privateKey))
  return { priv, pub: compressP256(raw) }
}

/** ECDSA P-256 / SHA-256 over `message`: r || s, 64 bytes, as the tag's PSA
 *  and WebCrypto give it. */
export async function p256Sign(priv: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const key = await subtle().importKey('pkcs8', ab(priv), P256, false, ['sign'])
  return new Uint8Array(await subtle().sign(SIG, key, ab(message)))
}

/** Does `sig` (r || s) check out over `message` for `pub` (33 B compressed
 *  or 65 B uncompressed)? False for a key that is no point, or a bad size. */
export async function p256Verify(pub: Uint8Array, sig: Uint8Array, message: Uint8Array): Promise<boolean> {
  const raw = pub.length === 33 ? decompressP256(pub) : pub.length === 65 && pub[0] === 4 ? pub : null
  if (!raw || sig.length !== 64) return false
  try {
    const key = await subtle().importKey('raw', ab(raw), P256, false, ['verify'])
    return await subtle().verify(SIG, key, ab(sig), ab(message))
  } catch { return false }
}

/** A tag's identity for a host: SHA-256 of its public key (compressed), the
 *  first 8 bytes. */
export async function metFingerprint(pub: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', ab(pub))).slice(0, 8)
}

/** Does this key pair work (the tag's check at boot and after a change)? */
export async function p256PairWorks(pair: P256Pair): Promise<boolean> {
  try {
    const probe = te.encode('BIRB-KEYTEST')
    return await p256Verify(pair.pub, await p256Sign(pair.priv, probe), probe)
  } catch { return false }
}

/* --------------------------------------------------------------- the advert */
/** The Met advert's service data UUID, 0x2446, as it goes on the air. */
const UUID = [0x46, 0x24]
/** The header's format, bits 7-5. */
const FORMAT = 1

/** What a Met tag's advert carries. */
export interface MetAdvert {
  name: string
  message: string
  /** Compressed public key, its certificate, and its signature (below). */
  pub: Uint8Array
  cert: Uint8Array
  sig: Uint8Array
}

/** What the tag signs for its advert (the signature is ECDSA P-256 / SHA-256
 *  over it): "BIRB-SP1" || addr_type || addr[6] || header || name || message. */
export function metAdvertSigned(addrType: number, addr: Uint8Array, name: string, message: string): Uint8Array {
  const n = te.encode(name), m = te.encode(message)
  return Uint8Array.of(...te.encode('BIRB-SP1'), addrType, ...addr, (FORMAT << 5) | n.length, ...n, ...m)
}

/** The advert's data: one Service Data structure, [165 + N + M] 16 46 24
 *  [header] name message pub[33] cert[64] sig[64]; 166 + N + M <= 242 bytes. */
export function metAdvertBytes(a: MetAdvert): Uint8Array {
  const n = te.encode(a.name), m = te.encode(a.message)
  const body = [0x16, ...UUID, (FORMAT << 5) | n.length, ...n, ...m, ...a.pub, ...a.cert, ...a.sig]
  return Uint8Array.of(body.length, ...body)
}

/** The fields of a Met advert, or null for data that isn't one: not
 *  [len] 16 46 24 with format 1, a name of 1..16, and its length right. */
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

/** A name and message a tag keeps: section 2.16's alphabet for the name, 1..16
 *  of them; printable ASCII for the message, up to 60. Anything else is
 *  dropped unchecked. */
export function metCharsOk(a: Pick<MetAdvert, 'name' | 'message'>): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/.test(a.name) && a.message.length <= 60 && /^[\x20-\x7e]*$/.test(a.message)
}

/** The certificate check: the issuer's signature over "BIRB-CERT1" ||
 *  addr_type || addr || pub. */
export function metCertOk(issuer: Uint8Array, addrType: number, addr: Uint8Array, a: MetAdvert): Promise<boolean> {
  return p256Verify(issuer, a.cert, metCertMessage(addrType, addr, a.pub))
}

/** The signature check: the tag's own key over what it sent, from where. */
export function metSigOk(addrType: number, addr: Uint8Array, a: MetAdvert): Promise<boolean> {
  return p256Verify(a.pub, a.sig, metAdvertSigned(addrType, addr, a.name, a.message))
}

/* -------------------------------------------------------------- the issuer */
/** An issuer: its public key (65 B, as built into the firmware) and what it
 *  signs with. */
export interface SimIssuer {
  pub: Uint8Array
  sign(message: Uint8Array): Promise<Uint8Array>
}

/** A new issuer key pair, made now. */
export async function makeSimIssuer(): Promise<SimIssuer & { priv: Uint8Array }> {
  const p = await p256Generate()
  return fromPair(p.priv, decompressP256(p.pub)!)
}

function fromPair(priv: Uint8Array, pub: Uint8Array): SimIssuer & { priv: Uint8Array } {
  return { pub, priv, sign: (m) => p256Sign(priv, m) }
}

/** The certificate an issuer gives a tag: its signature over the tag's
 *  address and public key (protocol.ts metCertMessage). */
export function certify(issuer: SimIssuer, addrType: number, addr: Uint8Array, pub: Uint8Array): Promise<Uint8Array> {
  return issuer.sign(metCertMessage(addrType, addr, pub))
}

const ISSUER_KEY = 'birb.sim.issuer.v1'
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
let shared: Promise<SimIssuer> | null = null

/** The simulator's issuer: the one this browser keeps, or a new one (then kept). */
export function simIssuer(): Promise<SimIssuer> {
  shared ??= (async () => {
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(ISSUER_KEY) ?? 'null') as { pkcs8?: string; pub?: string } | null
      if (saved?.pkcs8 && saved.pub) {
        const i = fromPair(unb64(saved.pkcs8), unb64(saved.pub))
        const probe = te.encode('probe')
        if (i.pub.length === 65 && await p256Verify(i.pub, await i.sign(probe), probe)) return i
      }
    } catch { /* unreadable: a new one */ }
    const i = await makeSimIssuer()
    try { globalThis.localStorage?.setItem(ISSUER_KEY, JSON.stringify({ pkcs8: b64(i.priv), pub: b64(i.pub) })) } catch { /* private window */ }
    return i
  })()
  return shared
}

/* ------------------------------------------------------------ tags nearby */
/** A tag near the simulated one, as its radio hears it. */
export interface SimMetTag {
  label: string
  addrType: number
  /** Least significant byte first, as the stack holds it. */
  addr: Uint8Array
  advert: Uint8Array | null
  metBit: boolean
  rssi: number
  /** A tag made to fail its checks (a forgery): never logged. */
  fake: boolean
}

const NAMES = ['Robin', 'Wren', 'Kestrel', 'Magpie', 'Finch-7', 'Starling', 'Heron', 'Swift', 'Plover', 'Jay-42', 'Linnet', 'Siskin-3']
const MESSAGES = ['', 'Hi from the third floor', 'Ask me about e-paper!', 'Coffee at 3?', 'Say hello', 'Birds of a feather', 'Here all week', 'Find me by the posters']
const pick = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)]

/** A certified Met tag with its own key and a random name, message, address
 *  and signal (any of which can be given). */
export async function simNeighbour(issuer: SimIssuer, o: Partial<Pick<SimMetTag, 'addr' | 'rssi'>> & { name?: string; message?: string } = {}):
  Promise<SimMetTag & { name: string; message: string; pub: Uint8Array; priv: Uint8Array }> {
  const addr = o.addr ?? globalThis.crypto.getRandomValues(new Uint8Array(6))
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

/** A replay of `real` with another message under the same signature: its
 *  certificate checks out, its signature doesn't. */
export function simForgery(real: SimMetTag, message = 'Free prizes: tap here'): SimMetTag {
  const a = parseMetAdvert(real.advert!)!
  return { ...real, label: `${a.name} (fake)`, advert: metAdvertBytes({ ...a, message }), fake: true }
}
