/**
 * The Tag Wiki (wiki/index.html). Its articles are plain HTML made from
 * wiki/articles/*.md at build time (tools/wiki.ts), so it reads with no script
 * at all. This adds the search box, the contents' folding, and marks the
 * article being read.
 *
 * No React: it shares only its stylesheet with the app (styles.ts, cached
 * once). The app's service worker never answers this page with the app
 * (src/sw/policy.ts).
 */
import '../styles.ts'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const search = $<HTMLInputElement>('wiki-search')
const contents = $<HTMLDetailsElement>('wiki-contents')
const none = $('wiki-none')
const articles = [...document.querySelectorAll<HTMLElement>('#wiki-articles article[id]')]
/** In the articles and in the contents. */
const groups = [...document.querySelectorAll<HTMLElement>('[data-wiki-group]')]
const entry = new Map(articles.map((a) => [a, contents.querySelector<HTMLAnchorElement>(`a[href="#${a.id}"]`)]))

/** Lower case, without accents. */
const plain = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
const words = new Map(articles.map((a) => [a, plain(a.textContent ?? '')]))

/** Open beside the articles from lg (64rem), folded on a phone once a link is followed. */
const wide = matchMedia('(min-width: 64rem)')
const fit = () => { contents.open = wide.matches }
fit()
wide.addEventListener('change', fit)
contents.addEventListener('click', (e) => {
  if (!wide.matches && (e.target as Element).closest('a')) contents.open = false
})

function filter() {
  const want = plain(search.value).split(/\s+/).filter(Boolean)
  let shown = 0
  for (const a of articles) {
    const on = want.every((w) => words.get(a)!.includes(w))
    a.hidden = !on
    const li = entry.get(a)?.parentElement
    if (li) li.hidden = !on
    if (on) shown++
  }
  // An article's own lists don't count.
  for (const g of groups) g.hidden = !g.querySelector(':scope > article:not([hidden]), :scope > ul > li:not([hidden])')
  none.hidden = shown > 0
}

search.addEventListener('input', filter)
search.addEventListener('keydown', (e) => {
  // Enter: to the first article found, with the phone's keyboard away.
  if (e.key === 'Enter') {
    const first = articles.find((a) => !a.hidden)
    if (first) { search.blur(); location.hash = first.id; first.scrollIntoView() }
  } else if (e.key === 'Escape' && search.value) {
    search.value = ''
    filter()
  }
})
$('wiki-search-box').hidden = false

/* A link to something the search hides clears the search. */
window.addEventListener('hashchange', () => {
  // A bad %-escape (#%E0) names nothing, rather than throwing.
  let id = ''
  try { id = decodeURIComponent(location.hash.slice(1)) } catch { /* nothing to show */ }
  const target = id ? document.getElementById(id) : null
  if (target?.closest('article[hidden]')) {
    search.value = ''
    filter()
    target.scrollIntoView()
  }
})

/** The article at the top of the screen, marked in the contents. */
const onScreen = new Set<Element>()
const mark = () => {
  const current = articles.find((a) => onScreen.has(a))
  for (const [a, link] of entry) {
    if (a === current) link?.setAttribute('aria-current', 'location')
    else link?.removeAttribute('aria-current')
  }
}
const watch = new IntersectionObserver((seen) => {
  for (const s of seen) {
    if (s.isIntersecting) onScreen.add(s.target)
    else onScreen.delete(s.target)
  }
  mark()
}, { rootMargin: '-80px 0px -55% 0px' })
for (const a of articles) watch.observe(a)
