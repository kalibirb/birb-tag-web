/**
 * BirB Pass icons (lib/passicons.ts): the bank and the tiles are frozen, and a
 * fingerprint's look never changes -- every owner's page shows a tag alike.
 * node --experimental-strip-types src/lib/passicons.test.ts
 */
import { createHash } from 'node:crypto'
import { PASS_ICONS, PASS_TILES, passLook, passWords } from './passicons.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

/** What a look is, in a line a test can compare. */
const look = (fp: string | null | undefined) => {
  const l = passLook(fp)
  return l && { index: l.index, icon: l.icon.iconName, tile: l.tile.bg + l.tile.fg }
}

console.log('1. The bank and the tiles: frozen')
check('96 icons', PASS_ICONS.length, 96)
check('8 tiles', PASS_TILES.length, 8)
check('the icons, in their order', PASS_ICONS.map(([i]) => i.iconName).join(' '),
  'cat dog fish frog hippo horse otter cow kiwi-bird crow feather dragon shrimp worm bug paw apple-whole lemon carrot pepper-hot '
  + 'pizza-slice burger hotdog cheese ice-cream cookie-bite cake-candles bread-slice mug-hot bowl-rice seedling leaf tree clover '
  + 'wheat-awn mountain volcano campground water sailboat anchor umbrella igloo snowman snowflake mitten sun cloud rainbow star '
  + 'meteor rocket satellite user-astronaut atom robot magnet binoculars compass camera-retro traffic-light glasses bell music '
  + 'guitar drum headphones microphone record-vinyl masks-theater clapperboard dice puzzle-piece gamepad chess-rook futbol '
  + 'table-tennis-paddle-ball trophy flag-checkered bicycle car-side truck-monster tractor train bus cable-car plane ghost crown '
  + 'gem gift hat-wizard heart socks spiral face-grin-stars')
check('the tiles, in their order (ground, then ink)', PASS_TILES.map((t) => t.bg + t.fg).join(' '), 'yk rw ky wr kw wk rk kr')
check('every icon is there, and none twice', new Set(PASS_ICONS.map(([i]) => i?.iconName).filter(Boolean)).size, 96)
check('every name is there, and none twice', new Set(PASS_ICONS.map(([, n]) => n).filter(Boolean)).size, 96)
check("the placeholders aren't in the bank (egg: no key; question: not read)",
  PASS_ICONS.filter(([i]) => i.iconName === 'egg' || i.iconName === 'question').length, 0)

console.log('\n2. A fingerprint always gets the same look')
check('0000000000000000: a cat, black on yellow', [look('0000000000000000'), passWords(passLook('0000000000000000')!)],
  [{ index: 0, icon: 'cat', tile: 'yk' }, 'a cat, black on yellow'])
check('ffffffffffffffff: a music note, red on black', [look('ffffffffffffffff'), passWords(passLook('ffffffffffffffff')!)],
  [{ index: 63, icon: 'music', tile: 'kr' }, 'a music note, red on black'])
check('0123456789abcdef: a cow, red on white', [look('0123456789abcdef'), passWords(passLook('0123456789abcdef')!)],
  [{ index: 7, icon: 'cow', tile: 'wr' }, 'a cow, red on white'])
check('deadbeefcafef00d: a cloud, black on red', [look('deadbeefcafef00d'), passWords(passLook('deadbeefcafef00d')!)],
  [{ index: 47, icon: 'cloud', tile: 'rk' }, 'a cloud, black on red'])
check('3fa291c07d1204ee: a guitar, yellow on black', [look('3fa291c07d1204ee'), passWords(passLook('3fa291c07d1204ee')!)],
  [{ index: 64, icon: 'guitar', tile: 'ky' }, 'a guitar, yellow on black'])
check('0000005f00070000: the last icon, on the last tile', look('0000005f00070000'), { index: 95, icon: 'face-grin-stars', tile: 'kr' })
check('00000030ffff0000: icon 48, the rainbow', [look('00000030ffff0000')?.index, look('00000030ffff0000')?.icon], [48, 'rainbow'])
check('upper case is the same tag', look('DEADBEEFCAFEF00D'), look('deadbeefcafef00d'))
check('the same look every time', [look('3fa291c07d1204ee'), look('3fa291c07d1204ee')], [look('3fa291c07d1204ee'), look('3fa291c07d1204ee')])
check('the last 4 digits are spare', look('3fa291c07d12ffff'), look('3fa291c07d1204ee'))
let reached = 0
for (let i = 0; i < 96; i++) if (passLook(`${i.toString(16).padStart(8, '0')}00000000`)?.index === i) reached++
check('every icon can be reached', reached, 96)
let tiles = 0
for (let i = 0; i < 8; i++) if (passLook(`00000000${i.toString(16).padStart(4, '0')}0000`)?.tile === PASS_TILES[i]) tiles++
check('every tile can be reached', tiles, 8)

console.log('\n3. Anything that is not a fingerprint: no look (a placeholder)')
for (const bad of [null, undefined, '', 'abc', '0'.repeat(15), '0'.repeat(17), 'zzzzzzzzzzzzzzzz', ' 000000000000000', '0x00000000000000']) {
  check(`${JSON.stringify(bad) ?? 'undefined'}: none`, passLook(bad), null)
}

console.log('\n4. Spread: real fingerprints (SHA-256) land all over the bank')
const icons = new Array<number>(96).fill(0), tileCount = new Array<number>(8).fill(0)
const N = 9600
for (let i = 0; i < N; i++) {
  const l = passLook(createHash('sha256').update(`birb-${i}`).digest('hex').slice(0, 16))!
  icons[l.index]++
  tileCount[PASS_TILES.indexOf(l.tile)]++
}
check(`${N} fingerprints: every icon gets 60 to 140 (100 each on average)`, icons.every((n) => n >= 60 && n <= 140), true)
check(`...and every tile 1,050 to 1,350 (1,200 each on average)`, tileCount.every((n) => n >= 1050 && n <= 1350), true)
console.log(`         icons ${Math.min(...icons)} to ${Math.max(...icons)}, tiles ${Math.min(...tileCount)} to ${Math.max(...tileCount)}`)

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
