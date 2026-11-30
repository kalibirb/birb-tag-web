/**
 * A tag's links and what this browser keeps per tag: lib/taglink.ts, the
 * chooser filters a link gives (transport.ts pick), the recovery chooser's
 * chosen names (ota.ts pickBootloader) and lib/tagkeys.ts.
 * node --experimental-strip-types src/lib/taglink.test.ts
 */
import { installMemoryStorage } from './teststorage.ts'
import { tagLinkFrom } from './taglink.ts'
import {
  adoptTagData, forgetTagData, orientIdKey, orientKey, panelIdKey, panelKey, readTagData, tagDataKey, tagDataNames, unsavedIdKey, unsavedKey,
  writeTagData,
} from './tagkeys.ts'
import { OdLink } from './transport.ts'
import { pickBootloader } from './ota.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const store = installMemoryStorage()

console.log('1. tagLinkFrom: the tag a link names')
{
  const dflt = { name: 'BirBTag0B24D7', id: '0B24D7' }
  check('#BirBTag0B24D7', tagLinkFrom('#BirBTag0B24D7'), dflt)
  check('without the #', tagLinkFrom('BirBTag0B24D7'), dflt)
  check('a default name in lower case: the canonical one', tagLinkFrom('#birbtag0b24d7'), dflt)
  check('OD + id (before 0.27), and the id alone', [tagLinkFrom('#OD0B24D7'), tagLinkFrom('#0b24d7')], [dflt, dflt])
  check('a name its owner chose: no id', tagLinkFrom('#Kitchen'), { name: 'Kitchen', id: null })
  check('hyphens, 16 characters', [tagLinkFrom('#Front-door'), tagLinkFrom('#' + 'A'.repeat(16))],
    [{ name: 'Front-door', id: null }, { name: 'A'.repeat(16), id: null }])
  check('six characters that are not all hex: a chosen name', tagLinkFrom('#ABCDEG'), { name: 'ABCDEG', id: null })
  check('%-encoded', tagLinkFrom('#%4Bitchen'), { name: 'Kitchen', id: null })
  check('malformed %-encoding: none', [tagLinkFrom('#Kitchen%'), tagLinkFrom('#Kitchen%E0%A4')], [null, null])
  check('names the tag keeps for itself: none', ['#OTA', '#ota', '#BirBTagKitchen', '#birbtag1'].map(tagLinkFrom), [null, null, null, null])
  check('names no tag can have: none', ['#-abc', '#a_b', '#' + 'A'.repeat(17), '#caf%C3%A9', '#Kit chen'].map(tagLinkFrom),
    [null, null, null, null, null])
  check('nothing: none', [tagLinkFrom(''), tagLinkFrom('#'), tagLinkFrom(null), tagLinkFrom(undefined)], [null, null, null, null])
  check('whole links: birbtag.com (0.47) and birb.best/tag/ (before)',
    ['https://birbtag.com/#BirBTag0B24D7', 'https://birb.best/tag/#BirBTag0B24D7', 'https://birbtag.com/#Kitchen', 'https://birb.best/tag/#Kitchen']
      .map(tagLinkFrom), [dflt, dflt, { name: 'Kitchen', id: null }, { name: 'Kitchen', id: null }])
  check('...www., no slash, index.html, any case',
    ['https://www.birbtag.com/#Kitchen', 'https://birbtag.com#Kitchen', 'https://birb.best/tag#Kitchen', 'https://birb.best/tag/index.html#Kitchen',
      'HTTPS://BirbTag.com/#Kitchen'].map((u) => tagLinkFrom(u)?.name ?? null), Array(5).fill('Kitchen'))
  check('...other addresses, paths or no name: none',
    ['https://evil.example/#Kitchen', 'https://birbtag.com.evil.example/#Kitchen', 'https://birb.best/#Kitchen', 'https://birb.best/tagged/#Kitchen',
      'https://birbtag.com/x/#Kitchen', 'https://birbtag.com/?a=1#Kitchen', 'https://birbtag.com/', 'https://birbtag.com/#', 'https://birbtag.com/#OTA']
      .map(tagLinkFrom), Array(9).fill(null))
}

console.log('\n2. The chooser for a link: its names, and the ones this browser heard the tag give')
{
  const calls: BluetoothLEScanFilter[][] = []
  const fake = {
    requestDevice: async (o: RequestDeviceOptions): Promise<BluetoothDevice> => {
      calls.push(JSON.parse(JSON.stringify((o as { filters: BluetoothLEScanFilter[] }).filters)) as BluetoothLEScanFilter[])
      throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
    },
  }
  Object.defineProperty(navigator, 'bluetooth', { value: fake, configurable: true })
  const l = new OdLink()
  const filtersFor = async (hash: string) => {
    calls.length = 0
    await l.pick(tagLinkFrom(hash)).catch(() => {})
    // Which names the chooser covers: the link's own name comes twice (exact, and as a prefix).
    return [...new Set((calls[0] ?? []).map((f) => f.name ?? f.namePrefix))]
  }
  // ODBirBTag..., ODKitchen: what a tag advertises in Home Assistant's window.
  check('nothing heard yet: a default name gives its two names, and the first\'s twin', await filtersFor('#BirBTag0B24D7'),
    ['BirBTag0B24D7', 'OD0B24D7', 'ODBirBTag0B24D7'])
  check('...a chosen name, itself and its twin', await filtersFor('#Kitchen'), ['Kitchen', 'ODKitchen'])
  // Some firmware pads the GAP name to 16 bytes, so a Mac may list a renamed
  // tag by a longer name: the link's own name is also a prefix -- with the
  // tag's manufacturer data, so "Kitchen Speaker" isn't listed -- after the
  // exact name.
  const mfr = [{ companyIdentifier: 0x2446 }]
  check("...the link's own name exact, then as a prefix only on a tag; the others exact", calls[0],
    [{ name: 'Kitchen' }, { namePrefix: 'Kitchen', manufacturerData: mfr }, { name: 'ODKitchen' }])
  await filtersFor('#BirBTag0B24D7')
  check('...a default name too', calls[0],
    [{ name: 'BirBTag0B24D7' }, { namePrefix: 'BirBTag0B24D7', manufacturerData: mfr }, { name: 'OD0B24D7' }, { name: 'ODBirBTag0B24D7' }])

  // What transport.ts keeps once INFO rev 6 said the tag's name and chip id.
  store.setItem('birb.name.dev-a', JSON.stringify({ name: 'Kitchen', fromTag: true, chipId: '0B24D7' }))
  store.setItem('birb.name.dev-b', 'Hallway')                                            // the browser's name only
  store.setItem('birb.name.dev-c', JSON.stringify({ name: 'Porch', fromTag: true }))       // from before chip ids were kept
  store.setItem('birb.name.dev-d', '{not json')
  store.setItem('birb.name.dev-e', JSON.stringify({ name: 'Shed', fromTag: true, chipId: 'zz' }))
  check("the QR code drawn before a rename: its name, and the tag's name now", await filtersFor('#BirBTag0B24D7'),
    ['BirBTag0B24D7', 'OD0B24D7', 'Kitchen', 'ODBirBTag0B24D7', 'ODKitchen'])
  check('a link to the chosen name: the default names too, for a Mac that kept one', await filtersFor('#Kitchen'),
    ['Kitchen', 'BirBTag0B24D7', 'OD0B24D7', 'ODKitchen', 'ODBirBTag0B24D7'])
  check('no chip id known for it: only itself and its twin', [await filtersFor('#Porch'), await filtersFor('#Hallway'), await filtersFor('#Shed')],
    [['Porch', 'ODPorch'], ['Hallway', 'ODHallway'], ['Shed', 'ODShed']])
  check('another tag: nothing borrowed', await filtersFor('#BirBTag0C4005'), ['BirBTag0C4005', 'OD0C4005', 'ODBirBTag0C4005'])
  store.setItem('birb.name.dev-f', JSON.stringify({ name: 'Kitchen', fromTag: true, chipId: '0C4005' }))
  check('two tags both called Kitchen: both', await filtersFor('#Kitchen'),
    ['Kitchen', 'BirBTag0B24D7', 'OD0B24D7', 'BirBTag0C4005', 'OD0C4005', 'ODKitchen', 'ODBirBTag0B24D7', 'ODBirBTag0C4005'])
  for (let i = 0; i < 12; i++) store.setItem(`birb.name.dev-g${i}`, JSON.stringify({ name: `Old-${i}`, fromTag: true, chipId: '0B24D7' }))
  const many = await filtersFor('#BirBTag0B24D7')
  check('many names for one chip: a short list, the link\'s own first, each with its twin but the old OD one',
    [many.length, many.slice(0, 2), many.slice(8).every((n) => n?.startsWith('OD')), many.includes('ODOD0B24D7')], [15, ['BirBTag0B24D7', 'OD0B24D7'], true, false])
  store.setItem('birb.name.dev-h', JSON.stringify({ name: 'ODKitchen', fromTag: true, chipId: '0B24D7' }))
  check('a tag really named ODKitchen: its twin not asked for twice', (await filtersFor('#Kitchen')).filter((n) => n === 'ODKitchen'), ['ODKitchen'])
  check('...and a name that\'s OD + letters has a twin of its own', (await filtersFor('#ODKitchen')).includes('ODODKitchen'), true)
  check('the default chooser is unchanged by any of it', (calls.length = 0, await l.pick().catch(() => {}), calls[0]?.length), 4)
  check('...and never offered twice after a cancel', calls.length, 1)
  delete (navigator as { bluetooth?: unknown }).bluetooth
}

console.log('\n2b. On an iPhone or iPad (Bluefy): no manufacturerData filter, the service in full')
{
  store.clear()
  const calls: RequestDeviceOptions[] = []
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true,
    value: {
      requestDevice: async (o: RequestDeviceOptions): Promise<BluetoothDevice> => {
        calls.push(JSON.parse(JSON.stringify(o)) as RequestDeviceOptions)
        throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
      },
    },
  })
  const ua = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  const as = async (agent: string, hash?: string) => {
    Object.defineProperty(navigator, 'userAgent', { value: agent, configurable: true })
    calls.length = 0
    await new OdLink().pick(hash ? tagLinkFrom(hash) : null).catch(() => {})
    return calls
  }
  const mfrIn = (c: RequestDeviceOptions[]) => c.some((o) => JSON.stringify(o).includes('manufacturerData'))
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Bluefy'
  const SVC = '00002446-0000-1000-8000-00805f9b34fb'
  const ios = await as(IPHONE)
  check('iPhone: one chooser, no manufacturerData', [ios.length, mfrIn(ios)], [1, false])
  check('...the service filter and optionalServices in full', [(ios[0] as { filters: BluetoothLEScanFilter[] }).filters[0], ios[0].optionalServices?.[0]],
    [{ services: [SVC] }, SVC])
  const iosLink = await as(IPHONE, '#BirBTag0B24D7')
  check('...a link: its names as name and prefix, no manufacturerData', [iosLink.length, mfrIn(iosLink)], [1, false])
  const mac = await as('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')
  check('a computer: manufacturerData still asked first', [mac.length, mfrIn(mac)], [1, true])
  if (ua) Object.defineProperty(navigator, 'userAgent', ua)
  else delete (navigator as { userAgent?: unknown }).userAgent
  delete (navigator as { bluetooth?: unknown }).bluetooth
}

console.log('\n3. The recovery chooser (pickBootloader): chosen names this browser heard')
{
  store.clear()
  let seen: BluetoothLEScanFilter[] = []
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true,
    value: {
      requestDevice: async (o: RequestDeviceOptions) => {
        seen = (o as { filters: BluetoothLEScanFilter[] }).filters
        throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
      },
    },
  })
  const names = async () => { await pickBootloader().catch(() => {}); return seen.slice(3).map((f) => f.name) }
  check('none heard: "OTA" and the two default prefixes only', [await names(), seen.slice(0, 3)],
    [[], [{ name: 'OTA' }, { namePrefix: 'BirBTag' }, { namePrefix: 'OD' }]])
  store.setItem('birb.name.a', JSON.stringify({ name: 'Kitchen', fromTag: true, chipId: '0B24D7' }))
  store.setItem('birb.name.b', 'Hallway')
  store.setItem('birb.name.c', 'BirBTag0B24D7')                   // a default: the prefix finds it
  store.setItem('birb.name.d', 'OTA')
  store.setItem('birb.name.e', 'OD0B24D7')
  store.setItem('birb.name.f', 'a_b')
  store.setItem('birb.name.g', '{"name":')
  store.setItem('other.key', 'Garden')
  check('chosen names, not defaults, reserved names, garbage or other keys', (await names()).sort(), ['Hallway', 'Kitchen'])
  for (let i = 0; i < 30; i++) store.setItem(`birb.name.x${i}`, `Tag-${i}`)
  check('at most 16', (await names()).length, 16)
  delete (navigator as { bluetooth?: unknown }).bluetooth
}

console.log('\n4. tagkeys: what this browser keeps per tag')
{
  store.clear()
  const memo = (dev: string, name: string, chipId?: string) =>
    store.setItem(`birb.name.${dev}`, JSON.stringify({ name, fromTag: true, ...(chipId ? { chipId } : {}) }))
  const get = (...keys: string[]) => keys.map((k) => store.getItem(k))

  check('the names one tag is kept under', [tagDataNames('Kitchen', '0B24D7'), tagDataNames('BirBTag0B24D7'), tagDataNames('Porch'), tagDataNames(null)],
    [['Kitchen', 'BirBTag0B24D7', 'OD0B24D7'], ['BirBTag0B24D7', 'OD0B24D7'], ['Porch'], []])
  check('kept by chip id (from INFO, or a default name); by name only with no id to go by',
    [tagDataKey({ name: 'Kitchen', chipId: '0B24D7' }, 'orient'), tagDataKey({ name: 'BirBTag0B24D7' }, 'unsaved'),
      tagDataKey({ name: 'OD0B24D7' }, 'orient'), tagDataKey({ name: 'Kitchen' }, 'orient'), tagDataKey({ name: null }, 'orient')],
    ['birb.orient.id.0B24D7', 'birb.orient.id.0B24D7.unsaved', 'birb.orient.id.0B24D7', 'birb.orient.Kitchen', null])

  writeTagData({ name: 'Kitchen', chipId: '0B24D7' }, 'orient', 'landscape')
  check('two tags both called Kitchen keep apart',
    [readTagData({ name: 'Kitchen', chipId: '0B24D7' }, 'orient'), readTagData({ name: 'Kitchen', chipId: 'C0FFEE' }, 'orient')], ['landscape', null])
  writeTagData({ name: 'Kitchen', chipId: '0B24D7' }, 'orient', null)
  check('null forgets it', store.getItem(orientIdKey('0B24D7')), null)

  store.clear()
  store.setItem(orientKey('BirBTag0B24D7'), 'landscape')
  store.setItem(unsavedKey('OD0B24D7'), '{"o":"portrait","base":null}')   // kept by a page from before 0.27
  store.setItem(orientKey('BirBTagC0FFEE'), 'portrait-flipped')             // another tag's
  adoptTagData('0B24D7', ['BirBTag0B24D7', 'BirBTagC0FFEE'])
  check('the id known: its default names move to it, the OD one too',
    get(orientIdKey('0B24D7'), unsavedIdKey('0B24D7')), ['landscape', '{"o":"portrait","base":null}'])
  check('...nothing stays under them, and no other tag\'s default name moves',
    get(orientKey('BirBTag0B24D7'), unsavedKey('OD0B24D7'), orientKey('BirBTagC0FFEE'), orientIdKey('C0FFEE')),
    [null, null, 'portrait-flipped', null])

  store.clear()
  memo('dev-k', 'Kitchen', '0B24D7')
  store.setItem(orientKey('Kitchen'), 'portrait-flipped')
  adoptTagData('0B24D7', ['Kitchen'])
  check('a chosen name only this tag has had: moves', get(orientIdKey('0B24D7'), orientKey('Kitchen')), ['portrait-flipped', null])

  const others: [string, () => void][] = [
    ['with its chip id', () => memo('dev-o', 'Kitchen', 'C0FFEE')],
    ['heard from it, with no chip id', () => memo('dev-o', 'Kitchen')],
    ["only the browser's name for it", () => store.setItem('birb.name.dev-o', 'Kitchen')],
  ]
  for (const [how, other] of others) {
    store.clear()
    memo('dev-k', 'Kitchen', '0B24D7')
    other()
    store.setItem(orientKey('Kitchen'), 'landscape')
    store.setItem(unsavedKey('Kitchen'), '{"o":"landscape","base":null}')
    adoptTagData('0B24D7', ['Kitchen'])
    check(`a name another tag had too (${how}): dropped, not given to this one`,
      get(orientIdKey('0B24D7'), unsavedIdKey('0B24D7'), orientKey('Kitchen'), unsavedKey('Kitchen')), [null, null, null, null])
  }

  store.clear()
  memo('dev-k', 'Porch', '0B24D7')
  store.setItem(orientKey('Kitchen'), 'landscape')          // kept under the name it had before a rename
  store.setItem(orientKey('Porch'), 'portrait')
  adoptTagData('0B24D7', ['Porch', 'Kitchen'])
  check('renamed: the name it goes by now wins, and both names are emptied',
    get(orientIdKey('0B24D7'), orientKey('Porch'), orientKey('Kitchen')), ['portrait', null, null])
  store.setItem(orientKey('BirBTag0B24D7'), 'landscape')
  adoptTagData('0B24D7', ['Porch'])
  check('what the id already holds stays (it is the newest)', get(orientIdKey('0B24D7'), orientKey('BirBTag0B24D7')), ['portrait', null])

  store.clear()
  store.setItem(orientIdKey('0B24D7'), 'x')
  store.setItem(unsavedIdKey('0B24D7'), 'y')
  store.setItem(orientKey('Porch'), 'z')
  store.setItem(orientKey('BirBTag0B24D7'), 'x')
  store.setItem(unsavedKey('OD0B24D7'), 'y')
  store.setItem(orientIdKey('C0FFEE'), 'keep')
  store.setItem(orientKey('Garden'), 'keep')
  forgetTagData('Porch', '0B24D7')
  check('a factory reset forgets its id\'s data, its name\'s, its default\'s and its OD name\'s',
    get(orientIdKey('0B24D7'), unsavedIdKey('0B24D7'), orientKey('Porch'), orientKey('BirBTag0B24D7'), unsavedKey('OD0B24D7')),
    [null, null, null, null, null])
  check("...and nothing of another tag's", get(orientIdKey('C0FFEE'), orientKey('Garden')), ['keep', 'keep'])
  store.setItem(orientIdKey('0B24D7'), 'x')
  forgetTagData('BirBTag0B24D7')
  check('a default name alone is enough to find the id', store.getItem(orientIdKey('0B24D7')), null)

  // Which screen it has (2.6" or 2.9") is kept the same way: by id, moved to it, forgotten with the rest.
  store.clear()
  memo('dev-k', 'Kitchen', '0B24D7')
  store.setItem(panelKey('Kitchen'), '2.9')
  adoptTagData('0B24D7', ['Kitchen'])
  check('its screen moves to the id with the rest', [readTagData({ name: 'Kitchen', chipId: '0B24D7' }, 'panel'), store.getItem(panelKey('Kitchen'))], ['2.9', null])
  check('...kept under its own key', [tagDataKey({ name: 'Kitchen', chipId: '0B24D7' }, 'panel'), panelIdKey('0B24D7')], ['birb.panel.id.0B24D7', 'birb.panel.id.0B24D7'])
  forgetTagData('Kitchen', '0B24D7')
  check('...and a factory reset forgets it', store.getItem(panelIdKey('0B24D7')), null)
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
