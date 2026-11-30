# Third-party notices

The app's own code is MIT ([LICENSE](LICENSE)). These parts come from others, under their own
licences. On the site: LICENSE.txt, this file as THIRD-PARTY-NOTICES.txt, and licenses.md (the
licence texts of the packages in the build).

## Fonts

Self-hosted from the `@fontsource` npm packages. Each package carries the full licence text.

**SIL Open Font License 1.1:** Abril Fatface (TypeTogether), Anton, Archivo Black, Bebas Neue,
Black Ops One (Sorkin Type), Bungee, Caveat, Comic Neue, Fredoka, Inter, JetBrains Mono,
Lilita One (Juan Montoreano), Micro 5, Nunito, Oswald, Pacifico, Pixelify Sans,
Playfair Display, Press Start 2P, Silkscreen, Space Grotesk, Space Mono, Tiny5, Urbanist,
VT323. Where no holder is named, the copyright belongs to that font's project authors.

**Apache License 2.0:** Permanent Marker (Font Diner), Roboto Slab (The Roboto Slab Project
Authors).

## Icons

[Font Awesome Free](https://fontawesome.com/license/free) by Fonticons, Inc.:

- the icons (`@fortawesome/free-*-svg-icons`): [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  The editor's Icon element draws them into designs (resized, in the tag's inks), so they are in
  design files and the pictures sent to a tag too, still under CC BY 4.0.
- the code (`fontawesome-svg-core`, `react-fontawesome`): MIT
- Font Awesome's font files (SIL OFL 1.1) aren't used.

Brand icons are trademarks of their owners, who don't endorse this app or anything made with it.

## Libraries in the app

- [React](https://react.dev) and React DOM: MIT, Meta Platforms, Inc. and affiliates
- [uqr](https://github.com/unjs/uqr): MIT, Anthony Fu and Project Nayuki
- [@opendisplay/epaper-dithering](https://github.com/OpenDisplay/epaper-dithering): MIT, OpenDisplay.
  Its WebAssembly is built from Rust and includes these crates, each MIT OR Apache-2.0 (used
  here under MIT, the text as in LICENSE): rayon, rayon-core and crossbeam-epoch (the Rayon
  and Crossbeam developers), wasm-bindgen and dlmalloc (Alex Crichton), and the Rust standard
  library (the Rust Project Developers).
- [Tailwind CSS](https://tailwindcss.com): MIT, Tailwind Labs, Inc. (its base styles are in the built CSS)

## Firmware

The firmware updates the app offers are GPL-3.0 (a fork of OpenDisplay's Firmware_Silabs). Its
source: https://github.com/kalibirb/birb-tag-firmware

## Sources the code follows

- [py-opendisplay](https://github.com/OpenDisplay/py-opendisplay) (MIT): the wire protocol is
  implemented from it and from the firmware source.
- [ricmoo/QRCode](https://github.com/ricmoo/QRCode) (MIT, Richard Moore): the simulator's QR
  mask choice (`src/sim/boot.ts`) is ported from its `getPenaltyScore()`, as the firmware uses it.
- No code is taken from the OpenDisplay website tooling: it ships no licence file. Protocol
  facts seen there were checked against the MIT and GPL sources above.
