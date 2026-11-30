# Tag Wiki

https://birbtag.com/wiki/: how BirB Tag works, for the people who own one.
Each article is a Markdown file here, so anyone can edit it in a text editor
or on GitHub. The build turns them into one page (`tools/wiki.ts`); nothing
else is needed.

- `articles/<name>.md`: one article each. Its file name is its link:
  `articles/smart-power.md` is https://birbtag.com/wiki/#smart-power.
- `contents.md`: the order, in groups. A new article goes in there too, or
  the build says so.
- `index.html`: the page around them (header, search box, footer).

`npm run dev` and https://localhost:5173/wiki/ show the page as you edit:
it reloads when you save. A mistake (a missing article, a link to nothing)
shows there in red, and stops `npm run build`.

## Writing one

Keep it short: what to do, then what to expect. Words the app shows on
screen in **bold**.

```
# The article's title           (once, on the first line)

A paragraph. **Bold**, *italics*, `code`.

## A heading                    (### for one under it)

- a list
- of things
  - indented two spaces: a list inside

1. numbered
2. steps

> A note that stands out.

| Press | Does |
|---|---|
| Tap | Next picture |

[a link](https://example.com)   (opens in a new tab)
[a link](https://example.com "Its title")   (a title shows on hover)
[an article](#pin)              (another article: its file name)
[a heading](#pin-forgot-it)     (the article's name, then the heading's words)
[the app](../)                  [the leaderboard](../leaderboard/)
![a picture](images/name.png)   (put the picture in wiki/images/)
```

HTML in an article shows as text: it is never passed through. Links go to
`https://`, `mailto:` or somewhere relative to the page, as above, with no
spaces in the address (`%20` for one).
