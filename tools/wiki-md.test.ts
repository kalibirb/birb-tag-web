/**
 * The Tag Wiki's Markdown converter (tools/wiki-md.ts): headings and their
 * anchors, paragraphs, lists, links, code, quotes, tables -- and that
 * nothing in an article becomes HTML it didn't ask for: tags show as text,
 * an attribute can't be broken out of, a javascript: link is no link.
 * node --experimental-strip-types tools/wiki-md.test.ts
 */
import { escapeHtml, linkKind, markdownToHtml, slug } from './wiki-md.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
/** An article's HTML, its title line taken off. */
const body = (md: string, id = 'a') => markdownToHtml(`# T\n\n${md}`, { id }).html.replace(/^<h2>.*\n/, '')
const run = (md: string, id = 'a') => markdownToHtml(`# T\n\n${md}`, { id })

console.log('the title and headings')
{
  const r = markdownToHtml('# Smart *Power*\n\nWords.\n\n## Asleep & awake\n\n### Deep\n\n#### Deeper\n\n## Asleep & awake', { id: 'smart-power' })
  check('the title: its words, an <h2> linking to the article', [r.title, r.html.split('\n')[0]],
    ['Smart Power', '<h2>Smart <em>Power</em> <a class="wiki-anchor" href="#smart-power" aria-label="Link to this article">#</a></h2>'])
  check('## is an <h3>, its anchor the article\'s id then its words', r.html.includes('<h3 id="smart-power-asleep-awake">Asleep &amp; awake <a class="wiki-anchor" href="#smart-power-asleep-awake"'), true)
  check('### an <h4>, #### an <h5>', [/<h4 id="smart-power-deep">/.test(r.html), /<h5 id="smart-power-deeper">/.test(r.html)], [true, true])
  check('a heading again: its anchor gets -2', r.html.includes('id="smart-power-asleep-awake-2"'), true)
  check('the headings, listed', r.headings.map((h) => [h.level, h.id]),
    [[1, 'smart-power'], [2, 'smart-power-asleep-awake'], [3, 'smart-power-deep'], [4, 'smart-power-deeper'], [2, 'smart-power-asleep-awake-2']])
  check('no problems', r.problems, [])
  check('slug: accents, symbols, case', [slug('Café & Crème: 2.9"!'), slug('***'), slug('Tap ×2')], ['cafe-creme-2-9', 'section', 'tap-2'])
  check('#hashtag is not a heading', body('#hashtag'), '<p>#hashtag</p>\n')
  check('a closing # run is not part of it', /<h3 id="a-x">x </.test(body('## x ##')), true)
}

console.log('a title where it belongs')
check('no title: a problem', markdownToHtml('Words.', { id: 'a' }).problems, ['line 1: an article starts with its # title'])
check('a title after words: a problem', markdownToHtml('Words.\n\n# Late', { id: 'a' }).problems.length, 1)
check('two titles: a problem', run('# Again').problems, ['line 3: "# Again": one # title, on the article\'s first line; use ## below it'])
check('##### : a problem (headings go to ####)', run('##### Five').problems, ['line 3: "##### Five": headings go from # to ####'])
check('an empty heading: a problem', run('##').problems, ['line 3: an empty heading'])

console.log('paragraphs')
check('lines run together; a blank line starts another', body('one\ntwo\n\nthree'), '<p>one\ntwo</p>\n<p>three</p>\n')
check('two spaces or a backslash at a line\'s end break it', body('one  \ntwo\\\nthree'), '<p>one<br>\ntwo<br>\nthree</p>\n')
check('...but not at the paragraph\'s end', body('one\\\n\ntwo  '), '<p>one</p>\n<p>two</p>\n')
check('a rule', body('a\n\n---\n\nb'), '<p>a</p>\n<hr>\n<p>b</p>\n')

console.log('bold, italics, code')
check('**bold**, *italics*, _italics_', body('**b** *i* _u_'), '<p><strong>b</strong> <em>i</em> <em>u</em></p>\n')
check('***both***, and bold inside italics', body('***x*** and *a **b** c*'), '<p><strong><em>x</em></strong> and <em>a <strong>b</strong> c</em></p>\n')
check('snake_case and 2*3*4 stay as they are', body('snake_case_name and 2*3*4'), '<p>snake_case_name and 2*3*4</p>\n')
check('a lone * or _ stays', body('a * b _ c'), '<p>a * b _ c</p>\n')
check('`code`, its insides as text', body('`<b>**x**</b>`'), '<p><code>&lt;b&gt;**x**&lt;/b&gt;</code></p>\n')
check('``code with a ` in it``', body('`` a`b ``'), '<p><code>a`b</code></p>\n')
check('a backslash shows the next character as it is', body('\\*not em\\* and \\[x\\](y)'), '<p>*not em* and [x](y)</p>\n')
check('a code block: as text, nothing in it read', body('```js\n<script>alert(1)</script>\n**x** [a](b)\n```'),
  '<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;\n**x** [a](b)</code></pre>\n')
check('a code block that never ends: a problem', run('```\nx').problems, ['line 3: a code block that never ends (no closing ```)'])

console.log('lists')
check('- items', body('- one\n- two'), '<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n')
check('1. items, and where they start', [body('1. a\n2. b'), body('3. c\n4. d')],
  ['<ol>\n<li>a</li>\n<li>b</li>\n</ol>\n', '<ol start="3">\n<li>c</li>\n<li>d</li>\n</ol>\n'])
check('nested by two spaces (under 1. too)', [body('- a\n  - b\n- c'), body('1. a\n  - b')],
  ['<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul></li>\n<li>c</li>\n</ul>\n', '<ol>\n<li>a\n<ul>\n<li>b</li>\n</ul></li>\n</ol>\n'])
check('an item carries on over the next line', body('- one\ncarries on\n- two'), '<ul>\n<li>one\ncarries on</li>\n<li>two</li>\n</ul>\n')
check('blank lines between items: each a paragraph', body('- a\n\n- b'), '<ul>\n<li><p>a</p></li>\n<li><p>b</p></li>\n</ul>\n')
check('a second paragraph indented under its item', body('- a\n\n  more\n- b'), '<ul>\n<li><p>a</p>\n<p>more</p></li>\n<li><p>b</p></li>\n</ul>\n')
check('another marker starts another list', body('- a\n* b'), '<ul>\n<li>a</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>\n')
check('a list ends a paragraph', body('Words:\n- a'), '<p>Words:</p>\n<ul>\n<li>a</li>\n</ul>\n')

console.log('quotes and tables')
check('> a quote, read as blocks', body('> **Note** one\n> two\n\nafter'), '<blockquote>\n<p><strong>Note</strong> one\ntwo</p>\n</blockquote>\n<p>after</p>\n')
{
  const t = body('| Press | Does | Light |\n|---|:---:|--:|\n| Tap | Next \\| one | `blue` |\n| Hold |')
  check('a table: head, cells, alignment as data-align (no style="")', t, '<div class="wiki-table"><table>\n'
    + '<thead><tr><th scope="col">Press</th><th scope="col" data-align="center">Does</th><th scope="col" data-align="right">Light</th></tr></thead>\n<tbody>\n'
    + '<tr><td>Tap</td><td data-align="center">Next | one</td><td data-align="right"><code>blue</code></td></tr>\n'
    + '<tr><td>Hold</td><td data-align="center"></td><td data-align="right"></td></tr>\n</tbody>\n</table></div>\n')
  check('a row of the wrong length: a problem', run('| a | b |\n|---|---|\n| 1 |').problems, ['line 5: this row has 1 cells, the table 2'])
  check('a | in words with no --- row under it is no table', body('a | b\nc'), '<p>a | b\nc</p>\n')
}

console.log('links')
{
  const r = run('[ext](https://example.com/a_b) [rel](../leaderboard/) [here](#pin) [mail](mailto:tag@birbtag.com?subject=x%20y) [dl](files/x.png)')
  check('https: a new tab, no referrer or opener', r.html.includes('<a href="https://example.com/a_b" target="_blank" rel="noopener noreferrer">ext</a>'), true)
  check('relative and #anchors: as they are', r.html.includes('<a href="../leaderboard/">rel</a>') && r.html.includes('<a href="#pin">here</a>'), true)
  check('mailto', r.html.includes('<a href="mailto:tag@birbtag.com?subject=x%20y">mail</a>'), true)
  check('the wiki\'s downloads: download', r.html.includes('<a href="files/x.png" download>dl</a>'), true)
  check('every address listed for the build to check', r.links, ['https://example.com/a_b', '../leaderboard/', '#pin', 'mailto:tag@birbtag.com?subject=x%20y', 'files/x.png'])
  check('no problems', r.problems, [])
  check('a link\'s words can be bold or code', body('[**b** `c`](#x)'), '<p><a href="#x"><strong>b</strong> <code>c</code></a></p>\n')
  check('<https://...> and a bare https:// address; punctuation after it stays out', body('<https://t.me/x> and https://birbtag.com/wiki/.'),
    '<p><a href="https://t.me/x" target="_blank" rel="noopener noreferrer">https://t.me/x</a> and <a href="https://birbtag.com/wiki/" target="_blank" rel="noopener noreferrer">https://birbtag.com/wiki/</a>.</p>\n')
  check('[words] alone is no link', body('[just words] and [x] (y)'), '<p>[just words] and [x] (y)</p>\n')
  check('a link inside a link\'s words stays words', body('[a [b](#c) d](#e)'), '<p><a href="#e">a [b](#c) d</a></p>\n')
  check('a title, in "", \'\' or (): title="", escaped', [body('[a](#b "The <b> & co")'), body("[a](#pin 'Your PIN')"), body('[a](<../> (Up))')],
    ['<p><a href="#b" title="The &lt;b&gt; &amp; co">a</a></p>\n',
      '<p><a href="#pin" title="Your PIN">a</a></p>\n', '<p><a href="../" title="Up">a</a></p>\n'])
  check('a title it can\'t read (a \\" in it): no link, and a problem', [body('[a](#b "x \\" y")'), run('[a](#b "x \\" y")').problems.length], ['<p>a</p>\n', 1])
  check('...the title not in the address', run('[a](https://x.com "Its title")').html.includes('<a href="https://x.com" title="Its title" target="_blank" rel="noopener noreferrer">a</a>'), true)
  check('...nor can it break out of its attribute', body('[a](#b "x\' onmouseover=\'y")'), '<p><a href="#b" title="x&#39; onmouseover=&#39;y">a</a></p>\n')
  const spaced = run('[a](https://x.com title) [b](files/my file.png) [c](<https://x.com/a b>)')
  check('a space in an address (no title in quotes): no link, and a problem each', [spaced.html.split('\n')[1], spaced.problems.length,
    spaced.problems.every((p) => p.includes('no spaces in an address'))], ['<p>a b c</p>', 3, true])
}

console.log('nothing gets through as HTML')
{
  check('tags show as text', body('<b>bold</b> <script>alert(1)</script> <img src=x onerror=alert(1)>'),
    '<p>&lt;b&gt;bold&lt;/b&gt; &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</p>\n')
  check('a raw HTML block too', body('<div onclick="x()">\nhi\n</div>'), '<p>&lt;div onclick="x()"&gt;\nhi\n&lt;/div&gt;</p>\n')
  check('& as &amp;; an entity stays one', body('Fish & chips &times; 2 &#215; &copy'), '<p>Fish &amp; chips &times; 2 &#215; &amp;copy</p>\n')
  const bad = run('[a](javascript:alert(1)) [b](JavaScript:x) [c](data:text/html,x) [d](//evil.example/x) [e](/abs) [f](vbscript:x)')
  check('javascript:, data:, //host, /root: no link, only the words', bad.html.split('\n')[1], '<p>a b c d e f</p>')
  check('...and a problem each, with its line', bad.problems.length === 6 && bad.problems.every((p) => p.startsWith('line 3: a link to')), true)
  // A browser drops spaces and control characters in front of an address: \u0001javascript: is javascript:.
  const ctl = run('[a](\u0001javascript:alert(1)) [b](\u001fhttps://x.com) [c](#pin\u0000) [d](../\u007f)')
  check('a control character in an address: no link, and a problem', [ctl.html.split('\n')[1], ctl.problems.length], ['<p>a b c d</p>', 4])
  check('an address can\'t break out of its attribute', body('[x](https://a.example/"onmouseover="alert(1))'),
    '<p><a href="https://a.example/&quot;onmouseover=&quot;alert(1)" target="_blank" rel="noopener noreferrer">x</a></p>\n')
  check('nor an image\'s words out of alt', body('![a" onerror="x](images/a.png)'), '<p><img src="images/a.png" alt="a&quot; onerror=&quot;x" loading="lazy"></p>\n')
  check('its own markers (two private-use characters) are dropped from the text', body('a\uE0000\uE001b'), '<p>a0b</p>\n')
  check('escapeHtml: & < > " \'', escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;')
}

console.log('images')
{
  const r = run('![The tag](images/tag.png) ![x](https://example.com/a.png) ![y](../secret.png)')
  check('from the wiki\'s folder: an <img>, lazy', r.html.includes('<img src="images/tag.png" alt="The tag" loading="lazy">'), true)
  check('from anywhere else: its words, and a problem', [r.html.includes('<img src="https'), r.problems.length], [false, 2])
  check('listed apart from links', r.images, ['images/tag.png', 'https://example.com/a.png', '../secret.png'])
  const up = run('![a](%2e%2e/secret.png) ![b](images/%2E%2E/%2e%2E/x.png) ![c](images\\..\\x.png) ![d](images%2f..%2fx.png) ![e](%zz.png)')
  check('.. %-escaped or behind a backslash, or a bad escape: its words, and a problem each', [up.html.includes('<img'), up.problems.length], [false, 5])
  check('a title on an image', body('![The tag](images/tag.png "On a lanyard")'), '<p><img src="images/tag.png" alt="The tag" title="On a lanyard" loading="lazy"></p>\n')
  check('a file name with %20 is fine', run('![a](images/my%20tag.png)').problems, [])
}

console.log('the title for the contents')
{
  const r = markdownToHtml('# 5 &times; 3 <b> `x` & *y*', { id: 'a' })
  check('as HTML text: an entity shows as in the heading, the rest escaped', r.titleHtml, '5 &times; 3 &lt;b&gt; x &amp; y')
  check('the text (for the search): the entity as written', r.title, '5 &times; 3 <b> x & y')
}

console.log('linkKind')
check('kinds', ['https://a.b', 'http://a.b/c', 'mailto:x@y.z', '#pin', '../', 'files/a.png', 'javascript:x', '//a.b', '/x', '', 'a b', '#', 'https://',
  'https://a.b "t"', 'https://a.b\t', ' https://a.b', '\u0001javascript:x', 'mailto:a b', 'files/a\u0085.png'].map(linkKind),
  ['external', 'external', 'mailto', 'anchor', 'relative', 'relative', null, null, null, null, null, null, null,
    null, null, null, null, null, null])

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
