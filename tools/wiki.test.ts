/**
 * The Tag Wiki's page (tools/wiki.ts): the real articles build into
 * wiki/index.html with every link going somewhere; what the build refuses;
 * and its downloads (the palette, a blank canvas at each screen's size).
 * node --experimental-strip-types tools/wiki.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import {
  ARTICLES_SLOT, CONTENTS_SLOT, WIKI_DIR, buildWikiPage, fillPage, linkProblems, parseContents, readWiki, whitePng, wikiFiles,
} from './wiki.ts'
import { PANELS, displaySize } from '../src/lib/panel.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const throws = (label: string, fn: () => unknown, re: RegExp) => {
  let msg = ''
  try { fn() } catch (e) { msg = (e as Error).message }
  check(label, re.test(msg), true)
  if (!re.test(msg)) console.log(`         threw: ${msg || '(nothing)'}`)
}

const repo = new URL('..', import.meta.url)
const PAGE = readFileSync(new URL('wiki/index.html', repo), 'utf8')

console.log('the wiki as it is')
const built = buildWikiPage(PAGE)
const articles = built.wiki.groups.flatMap((g) => g.articles)
check('no problems', built.problems, [])
check('every article in articles/ is in the page, once', articles.map((a) => a.id).sort(),
  readdirSync(join(WIKI_DIR, 'articles')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort())
check('each has a title, and is an <article> with its id', articles.every((a) => a.title && built.html.includes(`<article id="${a.id}" `)), true)
{
  const nav = /<nav aria-label="Contents"[\s\S]*?<\/nav>/.exec(built.html)?.[0] ?? ''
  check('each in the contents, in order', [...nav.matchAll(/<li><a href="#([^"]+)"/g)].map((m) => m[1]), articles.map((a) => a.id))
}
check('the slots are filled', [built.html.includes(CONTENTS_SLOT), built.html.includes(ARTICLES_SLOT)], [false, false])
check('one script: the page\'s own module', [...built.html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]), ['<script type="module" src="/src/wiki/main.ts">'])
check('no style="" (the site\'s CSP), no inline handlers', [/\sstyle=/.test(built.html), /\son[a-z]+=/i.test(built.html)], [false, false])
check('no Markdown left over in the text: no ** or ](', /\*\*|\]\(/.test(built.html.replace(/<pre>[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>/g, '')), false)
{
  const ids = [...built.html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  check('every id once', ids.length, new Set(ids).size)
  const anchors = [...built.html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
  check('every #link has its id on the page', anchors.filter((a) => !ids.includes(a)), [])
}
check('the stealth start of a new tag is said (firmware 0.48)', ['connect', 'stealth', 'faq'].map((id) => /Stealth/.test(articles.find((a) => a.id === id)?.html ?? '')), [true, true, true])
{
  // HelpLink.tsx is the app's: its Telegram link and the wiki's page say the same.
  const help = /HELP_URL = '([^']+)'/.exec(readFileSync(new URL('src/components/HelpLink.tsx', repo), 'utf8'))?.[1]
  check('the page\'s Telegram link is the app\'s (HELP_URL)', !!help && PAGE.includes(`href="${help}"`), true)
  check('the app links the wiki where it is built (WIKI_URL)', /WIKI_URL = 'wiki\/'/.test(readFileSync(new URL('src/components/HelpLink.tsx', repo), 'utf8')), true)
}

console.log('contents.md')
{
  const c = parseContents('# Notes\nSome words - not a list.\n- early\n## One\n- a\n- b.md\n* c\n- Bad Name\n## Empty\n## Two\n- d\n')
  check('groups and their articles (.md dropped)', c.groups, [{ title: 'One', ids: ['a', 'b', 'c'] }, { title: 'Empty', ids: [] }, { title: 'Two', ids: ['d'] }])
  check('problems: before any group, a bad name, an empty group', c.problems, [
    'contents.md line 3: "early" comes before any "## Group" line',
    'contents.md line 8: "Bad Name": an article\'s file name, without .md (lower case, digits, hyphens)',
    'contents.md: the group "Empty" has no articles',
  ])
}

console.log('what the build refuses')
const tmp = mkdtempSync(join(tmpdir(), 'birb-wiki-'))
try {
  const dir = join(tmp, 'wiki')
  mkdirSync(join(dir, 'articles'), { recursive: true })
  mkdirSync(join(dir, 'images'))
  writeFileSync(join(tmp, 'index.html'), '')
  mkdirSync(join(tmp, 'leaderboard'))
  writeFileSync(join(tmp, 'leaderboard', 'index.html'), '')
  mkdirSync(join(tmp, 'public'))
  writeFileSync(join(tmp, 'public', 'og.png'), '')
  writeFileSync(join(dir, 'images', 'ok.png'), '')
  const art = (id: string, md: string) => writeFileSync(join(dir, 'articles', `${id}.md`), md)
  writeFileSync(join(dir, 'contents.md'), '## G\n- one\n- two\n- one\n- gone\n')
  art('one', '# One\n\n## Same\n\nSee [two](#two), [its heading](#two-deep), [the app](../), [board](../leaderboard/), [og](../og.png), [dl](files/birb-tag-inks.gpl). ![ok](images/ok.png)\n')
  art('two', '# Two\n\n## Deep\n\n[nothing](#nope) [no page](../firmware/) [the md](articles/one.md) [x](../../up) ![no](images/no.png)\n')
  art('stray', '# Stray\n')
  const wiki = readWiki(dir)
  check('listed twice, listed but missing, not listed', wiki.problems, [
    'contents.md lists "one" twice',
    'contents.md lists "gone", but there is no articles/gone.md',
    'articles/stray.md isn\'t in contents.md: add "- stray" under a group there',
  ])
  const page = fillPage(PAGE, wiki)
  const links = linkProblems(wiki, page, tmp, dir)
  check('article one: every link fine', links.filter((p) => p.startsWith('articles/one.md')), [])
  check('article two: a #link, a page, a file of the wiki\'s, a link off the site, an image -- each a problem', links.filter((p) => p.startsWith('articles/two.md')).map((p) => p.replace(/: .*?"([^"]+)".*/, ': $1')), [
    'articles/two.md: #nope', 'articles/two.md: ../firmware/', 'articles/two.md: articles/one.md', 'articles/two.md: ../../up', 'articles/two.md: images/no.png',
  ])
  check('an id twice on the page: a problem', linkProblems(wiki, `${page}<p id="two"></p>`, tmp, dir).some((p) => p.startsWith('the id "two" is on the page 2 times')), true)
  check('a missing contents.md', readWiki(join(tmp, 'nowhere')).problems, ['contents.md is missing'])
  throws('a page without its slots', () => fillPage('<html></html>', wiki), /expected <!-- wiki:contents --> once, found it 0 times/)
  throws('...or with one twice', () => fillPage(`${CONTENTS_SLOT}${ARTICLES_SLOT}${ARTICLES_SLOT}`, wiki), /wiki:articles --> once, found it 2 times/)
  check('text in the page goes in as text: a title with < & in it', (() => {
    art('one', '# A <b> & co\n')
    return fillPage(PAGE, readWiki(dir)).includes('>A &lt;b&gt; &amp; co</a></li>')
  })(), true)
  check('...and an entity in a title shows in the contents as in its heading (×, not &times;)', (() => {
    art('one', '# 5 &times; 3 `x`\n')
    const html = fillPage(PAGE, readWiki(dir))
    return [html.includes('>5 &times; 3 x</a></li>'), html.includes('<h2>5 &times; 3 <code>x</code> <a class="wiki-anchor"')]
  })(), [true, true])
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log('the downloads')
{
  const files = wikiFiles()
  const sizes = PANELS.flatMap((p) => (['portrait', 'landscape'] as const).map((o) => displaySize(o, p))).map((s) => `${s.width}x${s.height}`)
  check('the palette and a canvas for each screen, either way up', [...files.keys()].sort(),
    ['files/birb-tag-inks.gpl', ...sizes.map((s) => `files/birb-tag-canvas-${s}.png`)].sort())
  check('the palette: the four exact inks, as GIMP reads it', Buffer.from(files.get('files/birb-tag-inks.gpl')!).toString(),
    'GIMP Palette\nName: BirB Tag (four inks)\nColumns: 4\n#\n  0   0   0\tBlack\n255 255 255\tWhite\n255 255   0\tYellow\n255   0   0\tRed\n')
  const png = Buffer.from(whitePng(5, 3))
  check('a canvas: a PNG, its size, 8-bit RGB', [png.subarray(0, 8).toString('hex'), png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], ['89504e470d0a1a0a', 5, 3, 8, 2])
  // The signature (8 bytes), IHDR (25), then IDAT: its length, its type, its data.
  const idat = png.subarray(41, 41 + png.readUInt32BE(33))
  check('...all white, row by row', [...inflateSync(idat)], [0, ...Array(15).fill(255), 0, ...Array(15).fill(255), 0, ...Array(15).fill(255)])
  const linked = new Set(articles.flatMap((a) => a.links).filter((l) => l.startsWith('files/')))
  check('each download is linked from an article', [...files.keys()].filter((f) => !linked.has(f)), [])
  const c = files.get(`files/birb-tag-canvas-${sizes[0]}.png`)!
  check(`...and the real ones are small (${sizes[0]}: ${c.length} bytes)`, c.length < 2000, true)
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
