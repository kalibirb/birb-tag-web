/**
 * Undo's limits: node --experimental-strip-types src/lib/history.test.ts
 */
import { UNDO_IMAGES, UNDO_STEPS, countedPictures, trimPast } from './history.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

/** A step: its name, and the pictures it holds. */
interface Step { name: string; pics: string[] }
const step = (name: string, n = 0, from = 0): Step => ({ name, pics: Array.from({ length: n }, (_, i) => `${name}${from + i}`) })
const pictures = (s: Step) => s.pics
const names = (past: Step[]) => past.map((s) => s.name)
const NONE = step('now')

console.log('The newest step stays')
for (const n of [UNDO_IMAGES, UNDO_IMAGES + 1, 8]) {
  check(`a step with ${n} pictures, gone in one go, can be undone`, names(trimPast([step('a', n)], NONE, pictures)), ['a'])
}
check('...with what came before it let go', names(trimPast([step('old', 3), step('a', 8)], NONE, pictures)), ['a'])
check('...and nothing before it to lose', trimPast([], NONE, pictures), [])

console.log('The design Clear or a template put away stays')
const away = (...steps: Step[]) => (s: Step) => steps.includes(s)
const big = step('big', UNDO_IMAGES + 1), t1 = step('t1'), t2 = step('t2'), t3 = step('t3')
check('one more step after it: a template, or an edit', names(trimPast([big, t1], t2, pictures, away(big))), ['big', 't1'])
check('...not without that', names(trimPast([big, t1], t2, pictures)), ['t1'])
check('templates tried one after another', names(trimPast([big, t1, t2], t3, pictures, away(big, t1, t2))), ['big', 't1', 't2'])
for (const n of [UNDO_IMAGES, UNDO_IMAGES + 1, 8, 16]) {
  const a = step('a', n)
  check(`${n} pictures, a step later`, names(trimPast([a, t1], t2, pictures, away(a))), ['a', 't1'])
}
const added = [step('s1', 2), step('s2', 2), step('s3', 2)]
check('pictures added after it trim as ever: the steps go, and it stays', names(trimPast([big, t1, ...added], NONE, pictures, away(big))), ['big', 's2', 's3'])
check('...what came before it too', names(trimPast([step('old', 2), big, step('s1', 3), step('s2', 3)], NONE, pictures, away(big))), ['big', 's2'])
check('...within UNDO_IMAGES, nothing goes', names(trimPast([step('old', 2), big, step('s1', 2)], NONE, pictures, away(big))), ['old', 'big', 's1'])
const big2 = step('big2', UNDO_IMAGES + 1)
check('only the last with pictures: the one before trims as ever', names(trimPast([big, t1, big2, t2], t3, pictures, away(big, t1, big2, t2))), ['t1', 'big2', 't2'])
check('...an empty one after it doesn\'t count', names(trimPast([big, t1, t2], t3, pictures, away(t1, big, t2))), ['big', 't1', 't2'])
const kept = step('kept', 1), back = { name: 'now', pics: big.pics }
check('in the design now: costs nothing, keeps nothing', names(trimPast([big, kept, step('b', UNDO_IMAGES + 1), step('c')], back, pictures, away(big))), ['c'])
check('its steps sharing its pictures cost nothing', names(trimPast([{ name: 'a4', pics: big.pics.slice(0, 4) }, big, t1], t2, pictures, away(big))), ['a4', 'big', 't1'])
const many = [big, ...Array.from({ length: UNDO_STEPS }, (_, i) => step(`s${i}`))]
check('UNDO_STEPS take it at last', trimPast(many, NONE, pictures, away(big)).some((s) => s === big), false)
check('...and not a step before', trimPast(many.slice(0, UNDO_STEPS), NONE, pictures, away(big))[0].name, 'big')

console.log('One with no pictures of its own stays too')
const typed = step('typed')
/** `typed` put away by a template, then `n` photos tried in its slot, with the settled history trimmed each time. */
function tryPhotos(n: number) {
  let past = trimPast([typed], t1, pictures, away(typed)), now = t1
  for (let i = 0; i < n; i++) {
    const next = step(`p${i}`, 1)
    past = trimPast([...past, now], next, pictures, away(typed))
    now = next
  }
  return past
}
for (const n of [UNDO_IMAGES, UNDO_IMAGES + 1, UNDO_IMAGES + 2, 12, UNDO_STEPS]) check(`${n} photos tried after it: it can still be undone to`, tryPhotos(n)[0].name, 'typed')
check('...the steps around it go instead', names(tryPhotos(UNDO_IMAGES + 2)), ['typed', 'p1', 'p2', 'p3', 'p4'])
const photos = Array.from({ length: UNDO_IMAGES + 1 }, (_, i) => step(`p${i}`, 1)), typed2 = step('typed2')
check('...however many were put away', names(trimPast([typed, t1, typed2, ...photos], NONE, pictures, away(typed, typed2))), ['typed', 'typed2', 'p1', 'p2', 'p3', 'p4'])
check('...beside one with pictures', names(trimPast([big, typed, t1, ...added], NONE, pictures, away(big, typed))), ['big', 'typed', 's2', 's3'])
check('...not without that', names(trimPast([typed, t1, ...photos], NONE, pictures)), ['p1', 'p2', 'p3', 'p4'])
check('UNDO_STEPS take it at last', trimPast([typed, ...many.slice(1)], NONE, pictures, away(typed)).some((s) => s === typed), false)

console.log('A template\'s placeholder costs nothing')
/** A step of layers, as the editor has them: a layer's `bitmap` is its `source` unless it has an overlay. */
interface Shot { name: string; layers: { bitmap: string; source: string; blank?: true }[] }
const real = (name: string, n: number): Shot => ({ name, layers: Array.from({ length: n }, (_, i) => ({ bitmap: `${name}${i}`, source: `${name}${i}` })) })
const slot = (name: string): Shot => ({ name, layers: [{ bitmap: name, source: name, blank: true }] })
const counted = (s: Shot) => countedPictures(s.layers)
const shots = (past: Shot[]) => past.map((s) => s.name)
check('a real picture counts once, with its overlay\'s copy twice', [counted(real('a', 2)), countedPictures([{ bitmap: 'c', source: 's' }])], [['a0', 'a0', 'a1', 'a1'], ['c', 's']])
check('a placeholder not at all', counted(slot('t')), [])
/** Photo templates tapped one after another, each put away as the next comes, with the settled history trimmed each time. */
function tryTemplates(design: Shot, tiles: number) {
  let past: Shot[] = []
  const away: Shot[] = []
  let now = design
  for (let i = 0; i < tiles; i++) {
    const next = slot(`t${i}`)
    away.push(now)
    past = trimPast([...past, now], next, counted, (s) => away.includes(s))
    now = next
  }
  return past
}
for (const n of [1, 2, 3, 4, 5, 8, 16]) for (const tiles of [2, 6, 12, UNDO_STEPS]) {
  check(`${n} pictures, then ${tiles} photo templates: it can still be undone to`, tryTemplates(real('me', n), tiles)[0].name, 'me')
}
check('...every template on the way too', shots(tryTemplates(real('me', 5), 4)), ['me', 't0', 't1', 't2'])
check('...and the promise stays with the design, not the last placeholder', (() => {
  const me = real('me', 5), a = slot('a'), b = slot('b')
  return shots(trimPast([me, a], b, counted, (s) => s === me || s === a))
})(), ['me', 'a'])
const filled = real('filled', 1)
check('a slot that\'s been filled is a picture like any other', shots(trimPast([real('old', 5), filled, slot('x')], slot('y'), counted, (s) => s === filled)), ['filled', 'x'])
const edited = slot('edited')
check('a template put away with its slot still empty stays too', shots(trimPast([edited, slot('x'), ...real('p', 5).layers.map((l, i) => ({ name: `p${i}`, layers: [l] }))], slot('y'), counted, (s) => s === edited)), ['edited', 'p1', 'p2', 'p3', 'p4'])

console.log('Older steps still trim')
check('to UNDO_IMAGES pictures the design has not got', names(trimPast([step('a', 2), step('b', 2), step('c', 2)], NONE, pictures)), ['b', 'c'])
check('at exactly UNDO_IMAGES all stay', names(trimPast([step('a', 2), step('b', 2)], NONE, pictures)), ['a', 'b'])
const shared = step('now', 8)
check('pictures the design still has cost nothing', names(trimPast([step('a'), { name: 'b', pics: shared.pics }], shared, pictures)), ['a', 'b'])
check('a picture in many steps counts once', names(trimPast([{ name: 'a', pics: ['p'] }, { name: 'b', pics: ['p'] }, { name: 'c', pics: ['p', 'q', 'r', 's'] }], NONE, pictures)), ['a', 'b', 'c'])
check('to UNDO_STEPS', trimPast(Array.from({ length: UNDO_STEPS + 5 }, (_, i) => step(`s${i}`)), NONE, pictures).length, UNDO_STEPS)

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
