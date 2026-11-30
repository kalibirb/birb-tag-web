/**
 * The Tag Wiki's Markdown (wiki/articles/*.md) as HTML at build time
 * (tools/wiki.ts), with a small converter of its own so no Markdown parser
 * goes to the browser. It knows what the articles need and nothing more:
 *   # Title, ## and ### headings (#### too), each with an anchor
 *   paragraphs; a line ending in a backslash or two spaces breaks there
 *   - lists and 1. numbered lists, nested by indenting two spaces or more
 *   > quotes (a note to stand out)
 *   | tables | with a | --- | row under the first
 *   ``` code blocks ```, `code`, **bold**, *italics* (or _italics_)
 *   [links](https://...), <https://...>, bare https:// addresses; a link
 *     or an image may have a title: [words](https://... "Its title")
 *   ![images](images/name.png), from the wiki's own folder
 *   --- a line across
 *   \* a backslash shows the next character as it is
 * HTML in an article is shown as text (&amp;-style entities are kept). A link
 * that isn't https, http, mailto or relative, an address with a space, an
 * image from elsewhere, or any other heading goes in `problems`, and the
 * build stops on it.
 *
 * No Node or DOM here, so the tests (wiki-md.test.ts) run it as it is.
 */

export interface Heading {
  /** 1 for the article's title, 2 for ##, and so on. */
  level: number
  /** Its anchor: the article's id for the title, `<article>-<words>` below it. */
  id: string
  text: string
}

export interface Converted {
  /** The # title's words, as text (null: none). */
  title: string | null
  /** The same as HTML text, for the contents: an entity in it (&times;) shows
   *  as it does in the heading, not as written. */
  titleHtml: string | null
  /** The article: its title as <h2>, ## as <h3>, ### as <h4>, #### as <h5>. */
  html: string
  headings: Heading[]
  /** Every link's address in it, as written, for the build to check. */
  links: string[]
  /** Every image's, likewise. */
  images: string[]
  /** What's wrong with it: "line 3: ...". */
  problems: string[]
}

export interface ConvertOptions {
  /** The article's id (its file name): the title's anchor, and the start of its headings'. */
  id: string
}

/* ------------------------------------------------------------- text */

/** Text as HTML text: nothing in it can open a tag or end an attribute. */
export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Text between tags (never in an attribute): only & < > need escaping. */
const escapeBody = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** As escapeBody, but an entity written in the article (&times;, &#215;) stays one. */
const ENTITY = /^&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/i
function escapeText(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '&') {
      const m = ENTITY.exec(s.slice(i))
      if (m) { out += m[0]; i += m[0].length - 1; continue }
    }
    out += escapeBody(c)
  }
  return out
}

/** Words as an anchor: lower case, letters and digits, hyphens between. */
export function slug(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section'
}

/* ------------------------------------------------------------- links */

export type LinkKind = 'external' | 'mailto' | 'anchor' | 'relative'

/** A space or a control character: never in an address (a browser drops
 *  the ones in front, so `\u0001javascript:` would be javascript:). */
// eslint-disable-next-line no-control-regex -- control characters are what it finds
const NOT_IN_ADDRESS = /[\s\u0000-\u001f\u007f-\u009f]/

/** What kind of address a link has, or null when it may not be one: another
 *  scheme (javascript:, data:, ...), //host, /root (relative only: the site
 *  works from any folder), a # that names nothing, or one with a space or a
 *  control character in it. */
export function linkKind(url: string): LinkKind | null {
  if (url === '' || NOT_IN_ADDRESS.test(url)) return null
  if (/^https?:\/\/[^/]+/i.test(url)) return 'external'
  if (/^mailto:.+$/i.test(url)) return 'mailto'
  if (/^#[A-Za-z0-9][\w-]*$/.test(url)) return 'anchor'
  if (url.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('/') || url.startsWith('\\')) return null
  return 'relative'
}

/** An image may only come from the wiki's own folder (Vite bundles it): no
 *  `..`, written as it is or %-escaped (%2e%2e), nor behind a backslash. */
function imageOk(src: string): boolean {
  if (linkKind(src) !== 'relative') return false
  let path: string
  try { path = decodeURIComponent(src) } catch { return false }
  return !path.split(/[/\\?#]/).includes('..')
}

/* ------------------------------------------------------------- inline */

interface Ctx {
  id: string
  links: string[]
  images: string[]
  problems: string[]
  /** The line the text being read starts on. */
  line: number
}

/** Where `[` at `at` closes (its `]`), skipping escapes and nested brackets; -1 if it doesn't. */
function closeBracket(s: string, at: number): number {
  let depth = 0
  for (let i = at; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') { i++; continue }
    if (c === '`') { const end = s.indexOf('`', i + 1); if (end > 0) { i = end; continue } }
    if (c === '[') depth++
    else if (c === ']' && --depth === 0) return i
  }
  return -1
}

/** A link's address and title: `(url)` or `(url "Title")` (or 'Title', or
 *  (Title)), up to its closing `)` (one level of brackets inside is fine).
 *  Anything else after a space stays in the address, where linkKind turns it down. */
function linkTarget(s: string, at: number): { url: string; title: string | null; end: number } | null {
  if (s[at] !== '(') return null
  let depth = 0
  for (let i = at; i < s.length; i++) {
    const c = s[i]
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) {
      const inner = s.slice(at + 1, i).trim()
      const m = /^(<[^<>\n]*>|\S+)\s+("[^"]*"|'[^']*'|\([^()]*\))$/.exec(inner)
      const url = (m ? m[1] : inner).replace(/^<(.*)>$/, '$1')
      return { url, title: m ? m[2].slice(1, -1).replace(/\s+/g, ' ') : null, end: i + 1 }
    } else if (c === '\n') return null
  }
  return null
}

/** A title="" attribute, or nothing. */
const titleAttr = (title: string | null | undefined) => (title ? ` title="${escapeHtml(title)}"` : '')

/** A bare address in text, and where it ends: trailing punctuation stays text. */
const BARE = /^https?:\/\/[^\s<>()]*[^\s<>().,:;!?"'*_]/i

/** One link as HTML, or its words alone (and a problem, on `line`) when its address may not be one. */
function anchor(text: string, url: string, c: Ctx, line: number, title?: string | null): string {
  c.links.push(url)
  const kind = linkKind(url)
  if (!kind) {
    c.problems.push(/ /.test(url.trim())
      ? `line ${line}: a link to "${url}": no spaces in an address (%20 for one); a title goes in quotes, [words](https://... "Title")`
      : `line ${line}: a link to "${url}": use https://, mailto: or a link relative to the page (../, #id)`)
    return text
  }
  const attrs = kind === 'external' ? ' target="_blank" rel="noopener noreferrer"'
    : kind === 'relative' && /^files\//.test(url) ? ' download' : ''
  return `<a href="${escapeHtml(url)}"${titleAttr(title)}${attrs}>${text}</a>`
}

/**
 * A paragraph's (or cell's, or heading's) text as HTML. The parts whose
 * insides aren't Markdown (escapes, code, links, images, addresses) go in as
 * finished HTML behind markers; then the rest is escaped, bold and italics
 * are found in it, and the parts go back in.
 */
export function inline(src: string, c: Ctx, inLink = false): string {
  const parts: string[] = []
  const keep = (html: string) => `\uE000${parts.push(html) - 1}\uE001`
  const s = src.replace(/[\uE000\uE001]/g, '').replace(/ {2,}\n/g, '\\\n')
  let text = ''
  let i = 0
  /** The article's line at `i` (a paragraph runs over several). */
  const lineAt = () => c.line + (s.slice(0, i).match(/\n/g)?.length ?? 0)
  while (i < s.length) {
    const ch = s[i]
    const rest = s.slice(i)
    if (ch === '\\' && i + 1 < s.length) {
      const next = s[i + 1]
      if (next === '\n') { text += keep('<br>\n'); i += 2; continue }
      if (/[!-/:-@[-`{-~]/.test(next)) { text += keep(escapeBody(next)); i += 2; continue }
    }
    if (ch === '`') {
      const run = /^`+/.exec(rest)![0]
      const end = s.indexOf(run, i + run.length)
      if (end > 0 && s[end + run.length] !== '`') {
        const code = s.slice(i + run.length, end).replace(/\n/g, ' ')
        text += keep(`<code>${escapeBody(code.length > 2 && code.startsWith(' ') && code.endsWith(' ') ? code.slice(1, -1) : code)}</code>`)
        i = end + run.length
        continue
      }
      text += run
      i += run.length
      continue
    }
    const image = ch === '!' && s[i + 1] === '['
    if ((ch === '[' || image) && !inLink) {
      const open = image ? i + 1 : i
      const close = closeBracket(s, open)
      const target = close > 0 ? linkTarget(s, close + 1) : null
      if (target) {
        const words = s.slice(open + 1, close)
        if (image) {
          c.images.push(target.url)
          if (!imageOk(target.url)) {
            c.problems.push(`line ${lineAt()}: an image from "${target.url}": images come from the wiki's own folder (images/name.png)`)
            text += keep(escapeText(words))
          } else {
            text += keep(`<img src="${escapeHtml(target.url)}" alt="${escapeHtml(words.replace(/[\\*_`]/g, ''))}"${titleAttr(target.title)} loading="lazy">`)
          }
        } else {
          text += keep(anchor(inline(words, c, true), target.url, c, lineAt(), target.title))
        }
        i = target.end
        continue
      }
    }
    if (ch === '<') {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest)
      if (m && !inLink) { text += keep(anchor(escapeBody(m[1].replace(/^mailto:/i, '')), m[1], c, lineAt())); i += m[0].length; continue }
    }
    if ((ch === 'h' || ch === 'H') && !inLink && !/[\w/]$/.test(text)) {
      const m = BARE.exec(rest)
      if (m) { text += keep(anchor(escapeBody(m[0]), m[0], c, lineAt())); i += m[0].length; continue }
    }
    text += ch
    i++
  }
  const html = escapeText(text)
    .replace(/\*\*\*(?=[^\s*])([^*]*?[^\s*]|[^\s*])\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?![\w])/g, '$1<strong>$2</strong>')
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?![\w*])/g, '$1<em>$2</em>')
    .replace(/(^|[^\w*])\*([^\s*])\*(?![\w*])/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_]|[^\s_])_(?![\w])/g, '$1<em>$2</em>')
  return html.replace(/\uE000(\d+)\uE001/g, (_, n: string) => parts[Number(n)])
}

/** HTML without its tags: its text, still as HTML (the attributes' values
 *  are escaped, so no `>` ends a tag early). */
const stripTags = (html: string) => html.replace(/<[^>]*>/g, '')

/** HTML as plain text (a heading's words, for its anchor and the search).
 *  An entity written in the article stays as written. */
export const textOf = (html: string) =>
  stripTags(html).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/* ------------------------------------------------------------- blocks */

interface Line { text: string; n: number }

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const QUOTE = /^ {0,3}> ?/
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/
const DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

const blank = (l: Line | undefined) => !l || l.text.trim() === ''
const indentOf = (s: string) => /^ */.exec(s.replace(/\t/g, '    '))![0].length
/** A line with its first `n` columns of indent taken off. */
const dedent = (l: Line, n: number): Line => {
  const t = l.text.replace(/\t/g, '    ')
  return { text: t.slice(Math.min(n, indentOf(t))), n: l.n }
}

/** The cells of a table's row. */
function cells(row: string): string[] {
  let r = row.trim()
  if (r.startsWith('|')) r = r.slice(1)
  if (r.endsWith('|') && !r.endsWith('\\|')) r = r.slice(0, -1)
  const out: string[] = []
  let cur = ''
  for (let i = 0; i < r.length; i++) {
    if (r[i] === '\\' && r[i + 1] === '|') { cur += '\\|'; i++; continue }
    if (r[i] === '|') { out.push(cur.trim()); cur = '' } else cur += r[i]
  }
  out.push(cur.trim())
  return out
}

const tableStarts = (lines: Line[], i: number) =>
  lines[i].text.includes('|') && !!lines[i + 1] && DELIMITER.test(lines[i + 1].text) && lines[i + 1].text.includes('-')
  && cells(lines[i].text).length === cells(lines[i + 1].text).length

/** A line that starts a block of its own, so a paragraph ends before it. */
function startsBlock(lines: Line[], i: number): boolean {
  const t = lines[i].text
  return FENCE.test(t) || HEADING.test(t) || RULE.test(t) || QUOTE.test(t) || ITEM.test(t) || tableStarts(lines, i)
}

interface State extends Ctx {
  headings: Heading[]
  /** Anchors used in this article, for the next to differ. */
  ids: Set<string>
  title: string | null
  titleHtml: string | null
  /** Blocks seen so far at the article's top level (the title must be first). */
  blocks: number
}

/** A heading. `first`: the article's first block, where its # title goes. */
function heading(level: number, raw: string, l: Line, st: State, first: boolean): string {
  st.line = l.n
  const html = inline(raw, st)
  const text = textOf(html).trim()
  if (!text) { st.problems.push(`line ${l.n}: an empty heading`); return '' }
  if (level === 1) {
    if (!first || st.title !== null) {
      st.problems.push(`line ${l.n}: "# ${text}": one # title, on the article's first line; use ## below it`)
    }
    if (st.title === null) { st.title = text; st.titleHtml = stripTags(html).trim() }
    st.headings.push({ level: 1, id: st.id, text })
    return `<h2>${html} <a class="wiki-anchor" href="#${st.id}" aria-label="Link to this article">#</a></h2>\n`
  }
  if (level > 4) { st.problems.push(`line ${l.n}: "${'#'.repeat(level)} ${text}": headings go from # to ####`); level = 4 }
  let id = `${st.id}-${slug(text)}`
  for (let k = 2; st.ids.has(id); k++) id = `${st.id}-${slug(text)}-${k}`
  st.ids.add(id)
  st.headings.push({ level, id, text })
  const tag = `h${level + 1}`
  return `<${tag} id="${id}">${html} <a class="wiki-anchor" href="#${id}" aria-label="Link to this section">#</a></${tag}>\n`
}

/** Blocks as HTML. `tight`: a list item's paragraphs without <p> (a list
 *  with no blank lines between its items). `top`: the article's own level. */
function parseBlocks(lines: Line[], st: State, tight = false, top = false): string {
  let out = ''
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (blank(l)) { i++; continue }
    const t = l.text
    let m: RegExpExecArray | null
    const first = top && st.blocks === 0
    if (top) st.blocks++

    // ``` code ```
    if ((m = FENCE.exec(t))) {
      const fence = m[1]
      const indent = indentOf(t)
      const body: string[] = []
      let j = i + 1
      while (j < lines.length && !new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`).test(lines[j].text)) {
        body.push(dedent(lines[j], indent).text)
        j++
      }
      if (j >= lines.length) st.problems.push(`line ${l.n}: a code block that never ends (no closing ${fence})`)
      out += `<pre><code>${escapeBody(body.join('\n'))}</code></pre>\n`
      i = j + 1
      continue
    }

    // # headings
    if ((m = HEADING.exec(t))) {
      out += heading(m[1].length, m[2] ?? '', l, st, first)
      i++
      continue
    }

    // ---
    if (RULE.test(t)) { out += '<hr>\n'; i++; continue }

    // > quote
    if (QUOTE.test(t)) {
      const body: Line[] = []
      while (i < lines.length && QUOTE.test(lines[i].text)) {
        body.push({ text: lines[i].text.replace(QUOTE, ''), n: lines[i].n })
        i++
      }
      out += `<blockquote>\n${parseBlocks(body, st)}</blockquote>\n`
      continue
    }

    // | table |
    if (tableStarts(lines, i)) {
      const align = cells(lines[i + 1].text).map((d) => (d.startsWith(':') && d.endsWith(':') ? 'center' : d.endsWith(':') ? 'right' : null))
      const cell = (tag: 'th' | 'td', raw: string, k: number, n: number) => {
        st.line = n
        const a = align[k] ? ` data-align="${align[k]}"` : ''
        return `<${tag}${tag === 'th' ? ' scope="col"' : ''}${a}>${inline(raw, st)}</${tag}>`
      }
      const head = cells(t)
      let html = `<div class="wiki-table"><table>\n<thead><tr>${head.map((h, k) => cell('th', h, k, l.n)).join('')}</tr></thead>\n<tbody>\n`
      let j = i + 2
      while (j < lines.length && !blank(lines[j]) && lines[j].text.includes('|')) {
        const row = cells(lines[j].text)
        if (row.length !== head.length) st.problems.push(`line ${lines[j].n}: this row has ${row.length} cells, the table ${head.length}`)
        html += `<tr>${head.map((_, k) => cell('td', row[k] ?? '', k, lines[j].n)).join('')}</tr>\n`
        j++
      }
      out += `${html}</tbody>\n</table></div>\n`
      i = j
      continue
    }

    // - lists, 1. lists
    if ((m = ITEM.exec(t))) {
      const ordered = /\d/.test(m[2])
      const mark = ordered ? m[2].slice(-1) : m[2]
      const sameList = (mm: RegExpExecArray) => (ordered ? /\d/.test(mm[2]) && mm[2].slice(-1) === mark : mm[2] === mark)
      const start = ordered ? parseInt(m[2], 10) : 1
      const items: Line[][] = []
      let loose = false
      let j = i
      while (j < lines.length) {
        const mm = ITEM.exec(lines[j].text)
        if (!mm || !sameList(mm)) break
        const spaces = (mm[3] ?? ' ').replace(/\t/g, '    ').length
        const width = mm[1].length + mm[2].length + (spaces > 4 || mm[4] === undefined ? 1 : spaces)
        const item: Line[] = [{ text: mm[4] ?? '', n: lines[j].n }]
        j++
        while (j < lines.length) {
          const next = lines[j]
          if (blank(next)) {
            // A blank line: the item goes on if what follows is indented under it.
            let k = j
            while (k < lines.length && blank(lines[k])) k++
            if (k < lines.length && indentOf(lines[k].text) >= width) {
              for (; j < k; j++) item.push({ text: '', n: lines[j].n })
              loose = true
              continue
            }
            break
          }
          // Indented under it: its own. A list item needs only two spaces to nest
          // (under "1. " too, where Markdown elsewhere wants three).
          const ind = indentOf(next.text)
          if (ind >= width || (ind >= mm[1].length + 2 && ITEM.test(next.text))) { item.push(dedent(next, Math.min(width, ind))); j++; continue }
          // Not indented: a new item or block ends it; plain words carry on its paragraph.
          if (startsBlock(lines, j) || blank(item[item.length - 1])) break
          item.push(next)
          j++
        }
        items.push(item)
        // A blank line, then another item of this list: a loose list.
        let k = j
        while (k < lines.length && blank(lines[k])) k++
        const after = k < lines.length ? ITEM.exec(lines[k].text) : null
        if (after && sameList(after) && indentOf(lines[k].text) < width) {
          if (k > j) loose = true
          j = k
        } else break
      }
      const tag = ordered ? 'ol' : 'ul'
      out += `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>\n`
      for (const item of items) {
        while (item.length && blank(item[item.length - 1])) item.pop()
        out += `<li>${parseBlocks(item, st, !loose).replace(/\n$/, '')}</li>\n`
      }
      out += `</${tag}>\n`
      i = j
      continue
    }

    // A paragraph: lines up to a blank one or another block.
    // (Spaces at a line's end stay: two or more break the line there.)
    const para: string[] = [t.trimStart()]
    let j = i + 1
    while (j < lines.length && !blank(lines[j]) && !startsBlock(lines, j)) { para.push(lines[j].text.trimStart()); j++ }
    // A break at a paragraph's very end is nothing.
    para[para.length - 1] = para[para.length - 1].trimEnd().replace(/(^|[^\\])\\$/, '$1')
    st.line = l.n
    const html = inline(para.join('\n'), st)
    out += tight ? `${html}\n` : `<p>${html}</p>\n`
    i = j
  }
  return out
}

export function markdownToHtml(src: string, opts: ConvertOptions): Converted {
  const st: State = { id: opts.id, links: [], images: [], problems: [], line: 1, headings: [], ids: new Set(), title: null, titleHtml: null, blocks: 0 }
  const lines = src.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map((text, k) => ({ text, n: k + 1 }))
  const html = parseBlocks(lines, st, false, true)
  if (st.title === null) st.problems.push('line 1: an article starts with its # title')
  return { title: st.title, titleHtml: st.titleHtml, html, headings: st.headings, links: st.links, images: st.images, problems: st.problems }
}
