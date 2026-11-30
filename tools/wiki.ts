/**
 * The Tag Wiki (wiki/index.html): its articles, wiki/articles/<id>.md in the
 * order wiki/contents.md lists them, go into the page as HTML when it is served
 * or built, so no Markdown reaches a browser and the page needs no script. The
 * build also writes the downloads its Making art article links (wiki/files/).
 *
 * Anything wrong (a missing or unlisted article, a broken link or image, two
 * anchors alike) stops the build, and shows in dev. wiki/README.md is the how-to.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import type { Plugin } from 'vite'
import { escapeHtml, linkKind, markdownToHtml, type Heading } from './wiki-md.ts'
import { PANELS, displaySize } from '../src/lib/panel.ts'

/** The repo's root, and the wiki's folder in it. */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const WIKI_DIR = join(ROOT, 'wiki')
/** Where the page has its contents and its articles put in (once each). */
export const CONTENTS_SLOT = '<!-- wiki:contents -->'
export const ARTICLES_SLOT = '<!-- wiki:articles -->'
/** An article's id: its file's name. */
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface WikiArticle {
  id: string
  title: string
  /** The title as HTML text (wiki-md.ts: an entity shows as in its heading). */
  titleHtml: string
  html: string
  headings: Heading[]
  links: string[]
  images: string[]
}
export interface WikiGroup { title: string; articles: WikiArticle[] }
export interface Wiki { groups: WikiGroup[]; problems: string[] }

/* ------------------------------------------------------------- reading */

/** wiki/contents.md: `## Group` lines, and under each `- article-id` lines.
 *  Anything else in it is a note for whoever edits it. */
export function parseContents(src: string): { groups: { title: string; ids: string[] }[]; problems: string[] } {
  const groups: { title: string; ids: string[] }[] = []
  const problems: string[] = []
  src.replace(/\r\n?/g, '\n').split('\n').forEach((line, k) => {
    const n = k + 1
    const g = /^##[ \t]+(.+?)[ \t]*$/.exec(line)
    if (g) { groups.push({ title: g[1], ids: [] }); return }
    const item = /^[-*][ \t]+(.*?)[ \t]*$/.exec(line)
    if (!item) return
    const id = item[1].replace(/\.md$/, '')
    if (!ID.test(id)) problems.push(`contents.md line ${n}: "${item[1]}": an article's file name, without .md (lower case, digits, hyphens)`)
    else if (!groups.length) problems.push(`contents.md line ${n}: "${id}" comes before any "## Group" line`)
    else groups[groups.length - 1].ids.push(id)
  })
  for (const g of groups) if (!g.ids.length) problems.push(`contents.md: the group "${g.title}" has no articles`)
  return { groups, problems }
}

/** The wiki as the contents list it, each article converted. */
export function readWiki(dir = WIKI_DIR): Wiki {
  const problems: string[] = []
  const contentsFile = join(dir, 'contents.md')
  if (!existsSync(contentsFile)) return { groups: [], problems: ['contents.md is missing'] }
  const contents = parseContents(readFileSync(contentsFile, 'utf8'))
  problems.push(...contents.problems)
  const onDisk = existsSync(join(dir, 'articles'))
    ? readdirSync(join(dir, 'articles')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)) : []
  const listed = new Set<string>()
  const groups: WikiGroup[] = []
  for (const g of contents.groups) {
    const articles: WikiArticle[] = []
    for (const id of g.ids) {
      if (listed.has(id)) { problems.push(`contents.md lists "${id}" twice`); continue }
      listed.add(id)
      const file = join(dir, 'articles', `${id}.md`)
      if (!existsSync(file)) { problems.push(`contents.md lists "${id}", but there is no articles/${id}.md`); continue }
      const r = markdownToHtml(readFileSync(file, 'utf8'), { id })
      problems.push(...r.problems.map((p) => `articles/${id}.md ${p}`))
      articles.push({ id, title: r.title ?? id, titleHtml: r.titleHtml ?? escapeHtml(id), html: r.html, headings: r.headings, links: r.links, images: r.images })
    }
    if (articles.length) groups.push({ title: g.title, articles })
  }
  for (const id of onDisk) {
    if (!listed.has(id)) problems.push(`articles/${id}.md isn't in contents.md: add "- ${id}" under a group there`)
    if (!ID.test(id)) problems.push(`articles/${id}.md: a file name in lower case, digits and hyphens`)
  }
  return { groups, problems }
}

/* ------------------------------------------------------------- downloads */

/** The four inks to paint with, as a palette GIMP, Krita and Aseprite open. */
const INKS = [['Black', 0, 0, 0], ['White', 255, 255, 255], ['Yellow', 255, 255, 0], ['Red', 255, 0, 0]] as const

/** A white RGB PNG, `w` x `h`. */
export function whitePng(w: number, h: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head[8] = 8   // bits a channel
  head[9] = 2   // RGB
  const row = Buffer.alloc(1 + w * 3, 0xff)
  row[0] = 0    // no filter
  const pixels = deflateSync(Buffer.concat(Array.from({ length: h }, () => row)), { level: 9 })
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

/** The wiki's downloads, by their path under wiki/: files/birb-tag-inks.gpl,
 *  and files/birb-tag-canvas-<w>x<h>.png for each screen, either way up. */
export function wikiFiles(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>()
  const rows = INKS.map(([name, r, g, b]) => `${String(r).padStart(3)} ${String(g).padStart(3)} ${String(b).padStart(3)}\t${name}`)
  files.set('files/birb-tag-inks.gpl', Buffer.from(`GIMP Palette\nName: BirB Tag (four inks)\nColumns: 4\n#\n${rows.join('\n')}\n`))
  for (const p of PANELS) {
    for (const o of ['portrait', 'landscape'] as const) {
      const { width, height } = displaySize(o, p)
      files.set(`files/birb-tag-canvas-${width}x${height}.png`, whitePng(width, height))
    }
  }
  return files
}

/* ------------------------------------------------------------- the page */

/** The contents: each group's name and its articles' titles, linked. */
export function renderContents(wiki: Wiki): string {
  return wiki.groups.map((g) => `<div data-wiki-group class="mt-4 first:mt-0">
<p class="px-2 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted">${escapeHtml(g.title)}</p>
<ul class="mt-1">
${g.articles.map((a) => `<li><a href="#${a.id}" class="block rounded-[2px] px-2 py-1.5 font-display text-[15px] font-bold text-muted transition hover:bg-ink/[0.06] hover:text-ink aria-[current=location]:bg-ink aria-[current=location]:text-paper">${a.titleHtml}</a></li>`).join('\n')}
</ul>
</div>`).join('\n')
}

/** The articles, a section a group. */
export function renderArticles(wiki: Wiki): string {
  return wiki.groups.map((g) => `<section data-wiki-group aria-label="${escapeHtml(g.title)}">
<p class="mt-10 flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-muted"><span class="h-1.5 w-1.5 bg-accent"></span>${escapeHtml(g.title)}</p>
${g.articles.map((a) => `<article id="${a.id}" class="wiki-prose scroll-mt-20 border-b border-dashed border-line py-7">\n${a.html}</article>`).join('\n')}
</section>`).join('\n')
}

/** The page's HTML with the wiki in it. */
export function fillPage(page: string, wiki: Wiki): string {
  for (const slot of [CONTENTS_SLOT, ARTICLES_SLOT]) {
    const n = page.split(slot).length - 1
    if (n !== 1) throw new Error(`wiki/index.html: expected ${slot} once, found it ${n} times`)
  }
  return page.replace(CONTENTS_SLOT, () => renderContents(wiki)).replace(ARTICLES_SLOT, () => renderArticles(wiki))
}

/** %-escapes decoded; one that isn't valid stays as written (and then names no file). */
const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** Every id on a page, with how many times each appears. */
const idsOf = (html: string) => {
  const ids = new Map<string, number>()
  for (const m of html.matchAll(/\sid="([^"]+)"/g)) ids.set(m[1], (ids.get(m[1]) ?? 0) + 1)
  return ids
}

/**
 * What's wrong with the filled page's links: a #anchor with nothing of that
 * id, an id twice, a link into the site to a page or file that isn't there
 * (`root`: the repo, whose index.html, leaderboard/ and public/ make the
 * site), a link into the wiki's folder other than its downloads, an image
 * that isn't in it.
 */
export function linkProblems(wiki: Wiki, html: string, root = ROOT, dir = WIKI_DIR, files: ReadonlySet<string> = new Set(wikiFiles().keys())): string[] {
  const problems: string[] = []
  const ids = idsOf(html)
  for (const [id, n] of ids) if (n > 1) problems.push(`the id "${id}" is on the page ${n} times: two headings alike? (an article's headings start with its file's name)`)
  const site = (path: string) => {
    const page = path === '' || path.endsWith('/') ? `${path}index.html` : path
    return existsSync(join(root, page)) || existsSync(join(root, 'public', page))
  }
  for (const a of wiki.groups.flatMap((g) => g.articles)) {
    const where = `articles/${a.id}.md`
    for (const link of a.links) {
      const kind = linkKind(link)
      if (kind === 'anchor' && !ids.has(link.slice(1))) {
        problems.push(`${where}: a link to "${link}": no article or heading has that id (the ids: an article's file name; a heading's, the article's then its words, e.g. #pin-forgot-it)`)
      }
      if (kind !== 'relative') continue
      const u = new URL(link, 'https://birbtag.invalid/wiki/')
      if (u.host !== 'birbtag.invalid') { problems.push(`${where}: a link to "${link}" leaves the site: use https://`); continue }
      const path = decoded(u.pathname.slice(1))
      if (u.hash && path === 'wiki/' && !ids.has(u.hash.slice(1))) problems.push(`${where}: a link to "${link}": nothing on the page has that id`)
      if (path.startsWith('wiki/')) {
        const inWiki = path.slice('wiki/'.length)
        if (inWiki !== '' && !files.has(inWiki)) problems.push(`${where}: a link to "${link}": the wiki's own files are its downloads (${[...files].join(', ')})`)
      } else if (!site(path)) {
        problems.push(`${where}: a link to "${link}": no such page or file on the site`)
      }
    }
    for (const src of a.images) {
      if (!existsSync(join(dir, decoded(src.replace(/[?#].*$/, ''))))) problems.push(`${where}: the image "${src}" isn't in wiki/`)
    }
  }
  return problems
}

/** wiki/index.html with the wiki in it, and every problem found. */
export function buildWikiPage(page: string, dir = WIKI_DIR, root = ROOT): { html: string; wiki: Wiki; problems: string[] } {
  const wiki = readWiki(dir)
  const html = fillPage(page, wiki)
  return { html, wiki, problems: [...wiki.problems, ...linkProblems(wiki, html, root, dir)] }
}

/* ------------------------------------------------------------- Vite */

/** The plugin: the page filled in (dev and build), its downloads (written by
 *  the build, served by dev), and a reload in dev when an article changes. */
export function wikiPage(): Plugin {
  let page = join(ROOT, 'wiki', 'index.html')
  return {
    name: 'birb-wiki',
    configResolved(c) { page = join(c.root, 'wiki', 'index.html') },
    transformIndexHtml: {
      // Before Vite's own work on the page, so an article's images are bundled like any.
      order: 'pre',
      handler(html, ctx) {
        if (ctx.filename !== page) return html
        const built = buildWikiPage(html)
        if (built.problems.length) throw new Error(`The Tag Wiki (wiki/) has problems:\n  ${built.problems.join('\n  ')}`)
        return built.html
      },
    },
    generateBundle() {
      for (const [name, source] of wikiFiles()) this.emitFile({ type: 'asset', fileName: `wiki/${name}`, source })
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/wiki\/(files\/[^/?#]+)/.exec(req.url ?? '')
        const file = m && wikiFiles().get(m[1])
        if (!file) return next()
        res.setHeader('Content-Type', m[1].endsWith('.png') ? 'image/png' : 'text/plain; charset=utf-8')
        res.end(file)
      })
      // An article saved: the wiki's page again (Vite knows nothing of the
      // Markdown). Only that page: the app's, perhaps with a tag connected, stays.
      server.watcher.on('all', (_event, file) => {
        if (file.startsWith(WIKI_DIR) && file.endsWith('.md')) server.ws.send({ type: 'full-reload', path: '/wiki/index.html' })
      })
    },
  }
}
