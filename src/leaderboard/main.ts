/**
 * The event leaderboard (leaderboard/index.html): the events the BirB event
 * beacon was at, and the renamed tags by how many of them they went to. From
 * /leaderboard.json, made after each event; the app's service worker, where
 * there is one, fetches it network first and never answers this page with the app.
 *
 * No React, so the page is a few KB and shares only its stylesheet with the
 * app. Text goes in as text, never as HTML.
 */
import '../styles.ts'
import { parseBoard, places, type Board } from '../lib/leaderboard.ts'

type Child = Node | string | null | false
/** An element with attributes and children (strings as text). */
function h(tag: string, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  for (const c of children) if (c !== null && c !== false) el.append(c)
  return el
}

/** 2026-10-11 as "11 Oct 2026", the same day wherever the reader is. */
const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The search box shows from this many tags. */
const SEARCH_FROM = 8
const NOTE = 'mt-10 text-[14px] text-muted'
const H2 = 'font-display text-[22px] font-extrabold tracking-tight'

const root = document.getElementById('board')!

function show(...children: Child[]) { root.replaceChildren(...children.filter((c): c is Node | string => c !== null && c !== false)) }

function events(board: Board): HTMLElement {
  return h('section', { 'aria-labelledby': 'events', class: 'mt-10' },
    h('h2', { id: 'events', class: H2 }, plural(board.events.length, 'event')),
    h('ul', { class: 'mt-3 grid gap-2 sm:grid-cols-2' }, ...board.events.map((e) =>
      h('li', { class: 'flex items-center justify-between gap-3 rounded-block border border-line bg-card px-3.5 py-3 shadow-block' },
        h('span', { class: 'min-w-0' },
          h('span', { class: 'block truncate font-display text-[16px] font-bold', title: e.name }, e.name),
          h('span', { class: 'font-mono text-[11px] text-muted' }, day(e.date))),
        h('span', { class: 'shrink-0 font-mono text-[12px] tabular-nums text-muted' }, plural(e.tags, 'tag'))))))
}

function ranking(board: Board): HTMLElement {
  const names = new Map(board.events.map((e) => [e.id, e.name]))
  const at = places(board.people)
  const rows = board.people.map((p, i) => {
    const place = at[i]
    const li = h('li', { class: 'flex gap-3 px-3.5 py-3' },
      h('span', {
        class: `grid h-9 w-9 shrink-0 place-items-center rounded-block font-display text-[16px] font-black tabular-nums ${
          place === 1 ? 'bg-sun text-[#141311]' : place <= 3 ? 'bg-ink text-paper' : 'bg-ink/[0.07] text-muted'}`,
      }, h('span', { class: 'sr-only' }, 'Place '), String(place)),
      h('div', { class: 'min-w-0 flex-1' },
        h('div', { class: 'flex items-baseline justify-between gap-3' },
          h('span', { class: 'truncate font-display text-[17px] font-extrabold' }, p.name),
          h('span', { class: 'shrink-0 font-mono text-[12px] tabular-nums text-muted' }, plural(p.events.length, 'event'))),
        h('ul', { class: 'mt-1.5 flex flex-wrap gap-1', 'aria-label': 'Events' }, ...p.events.map((id) =>
          h('li', { class: 'max-w-[14rem] truncate rounded-[2px] bg-ink/[0.07] px-1.5 py-0.5 font-mono text-[10.5px] text-muted' }, names.get(id) ?? '')))))
    return { name: p.name.toLowerCase(), li }
  })
  const list = h('ol', { class: 'mt-3 divide-y divide-dashed divide-line rounded-block border border-line bg-card shadow-block' }, ...rows.map((r) => r.li))
  const none = h('p', { class: 'mt-4 text-[14px] text-muted', hidden: '' }, 'No tag by that name.')
  const search = rows.length >= SEARCH_FROM && (() => {
    const input = h('input', {
      type: 'search', placeholder: 'Find a tag', 'aria-label': 'Find a tag by name', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search',
      class: 'h-10 w-full rounded-block border border-line bg-paper px-3 text-sm text-ink outline-none transition placeholder:text-muted hover:border-ink/40 focus:border-ink focus:shadow-red',
    }) as HTMLInputElement
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase()
      let n = 0
      for (const r of rows) { const on = !q || r.name.includes(q); r.li.hidden = !on; if (on) n++ }
      list.hidden = n === 0
      none.hidden = n > 0
    })
    return h('div', { class: 'w-full sm:w-64' }, input)
  })()
  return h('section', { 'aria-labelledby': 'ranking', class: 'mt-10' },
    h('div', { class: 'flex flex-wrap items-end justify-between gap-3' }, h('h2', { id: 'ranking', class: H2 }, 'Ranking'), search),
    rows.length ? list : h('p', { class: 'mt-4 text-[14px] text-muted' }, 'No renamed tags yet.'),
    none)
}

show(h('p', { class: NOTE, role: 'status' }, 'Loading…'))
fetch(new URL('../leaderboard.json', location.href), { cache: 'no-cache' })
  .then(async (r) => {
    if (r.status === 404) return null                     // none published yet
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return parseBoard(await r.json())
  })
  .then((board) => {
    if (!board?.events.length) return show(h('p', { class: 'mt-10 font-display text-[18px] font-bold' }, 'No events yet.'))
    show(events(board), ranking(board), h('p', { class: 'mt-6 font-mono text-[11px] text-muted' }, `Updated ${day(board.updated.slice(0, 10))}`))
  }, (e: Error) => show(h('p', { class: 'mt-10 text-[14px] text-accent', role: 'status' }, `Couldn't load the leaderboard (${e.message}). Try again later.`)))
