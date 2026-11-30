# Development notes

The quick start, tests and build are in the [README](../README.md).

## Tag Wiki

https://birbtag.com/wiki/ (`wiki/index.html`, `src/wiki/main.ts`) is the owners' guide, in
place of the app's old "How it works" pop-up: the app's header links it (**Wiki** on the front
page, **?** → **Tag Wiki** with a tag connected, in a new tab so the tag stays connected). Its
articles are Markdown files, `wiki/articles/<name>.md`, in the order `wiki/contents.md` lists
them; [wiki/README.md](../wiki/README.md) says how to write one. The build puts them into the
page as HTML (`tools/wiki.ts`, with its own small converter, `tools/wiki-md.ts`: no Markdown
reaches a browser, and HTML in an article shows as text), and writes the downloads the Making
art article links (`wiki/files/`: the palette, a blank canvas at each screen's size). A missing
or unlisted article, a link to nothing or an image from elsewhere stops the build; in
`npm run dev`, https://localhost:5173/wiki/ shows it and reloads on each save. An article edit
changes only the wiki's page: not the app's files, so no app update.

## Event leaderboard

https://birbtag.com/leaderboard/ (`leaderboard/index.html`, `src/leaderboard/main.ts`) shows
`public/leaderboard.json`, which starts empty. Its format, and the checks it must pass (no
default names, nothing like a Bluetooth address), are in `src/lib/leaderboard.ts`.

## Firmware updates

Tag Settings → **Update the firmware** sends a new firmware file (a BirB Tag `.gbl`) to the tag over
Bluetooth.
The app checks the file first (intact, BirB Tag firmware), needs the owner's PIN and a battery
above 2.7 V, then restarts the tag into its bootloader, sends the file, and reconnects to read
the new version. An update that is cut short leaves the tag waiting in its bootloader (it shows
up as `OTA`); the pop-up — or "Tag stuck in update mode?" on the connect screen — sends the file
again, no cable needed.

**From the site.** The Tag Settings tab also reads `firmware/manifest.json` next to the app (on the server:
`https://birbtag.com/firmware/manifest.json`; `src/lib/fwmanifest.ts`). When it names a newer
version than a BirB tag runs (its version read), the card shows **Update available** and one tap downloads the `.gbl`,
checks its size, sha256, the checks above and that its version is the manifest's, then updates as
above; otherwise it says **Up to date**. No manifest, or offline: no offer, and **Use a file** is
the picker. The recovery pop-up offers **Download latest** too. The firmware's release script
writes the manifest, the `.gbl` and its source archive (`birb-tag-firmware-vX.Y-src.tar.gz`,
named in the manifest's `source`), which the site serves beside the `.gbl`. The app doesn't link
the archive; a manifest without it, or naming another version's, still offers the update
(`source` is then null).

To try it locally, `npm run dev` serves a folder at `/firmware/` (`tools/dev-firmware.ts`): by
default `firmware/` in the repo (git-ignored; the firmware's release files: `manifest.json`, the
`.gbl` and its source archive), or `BIRB_FIRMWARE_DIR`. The Docker image serves the same folder
(`compose.yaml` mounts it). For the simulated tag, `npm run firmware:sim` writes a test update
and a stand-in source archive to `dev-firmware/` (git-ignored; `-- 0.52` for another version),
then `BIRB_FIRMWARE_DIR=dev-firmware npm run dev`.
That manifest says `"sim": true` and the test files carry a sim-only product id, so a real tag
is never offered or sent them. `BIRB_GBL=<a .gbl> npm test` also checks a real build (`src/lib/gbl.test.ts`).

From an iPhone or iPad (Bluefy) no update works: the app says so on the card and in the dialog.

## Simulated tag

**The demo tag** is on the live site: **Try a demo tag** on the front page (2.66", 2.9" or 4.2"),
or `?demo` (`&screen=2.9` or `&screen=4.2`; `&locked` waits for its PIN, 123456; `&newpin` is a
new tag on its random PIN). It lives in memory only, with a fixed id and toy Pass keys
(`src/sim/met-demo.ts` in place of `met.ts`: a normal build has no real signing, issuer or kept
tag, and `npm run check:build` checks that). Its slots start with the designs in `public/demo/`
(`<screen>-<n>.json`, design files), and the editor opens slot 1's. **End demo** clears what the
app kept about it. `?advanced` adds the panel's log, timings, sliders and failure switches;
`?sim=0` hides the demo (a stand that takes only real tags). On a computer the panel can pop out
into its own window, and **3D** (experimental) shows the tag as a model to spin
(`src/sim/model3d.ts`, WebGL 2, no library).

**The full simulator** is in `npm run dev` (`VITE_BIRB_SIM=1` in `.env.development`) and builds
made with `VITE_BIRB_SIM=1`. It runs firmware 0.50 and answers the same bytes as the firmware, so
the app's real Bluetooth transport runs against it unchanged, in any browser, Safari included.
Its panel picks the screen size and shows the e-paper screen (the refresh flashing too), the LED and the button (press,
×2, ×3, ×5, hold), with an NFC tap and **Pull batteries**. **Details** has its link,
advertising, clock, Smart Power and Pass. Its state (PIN, slots, screen) lives in localStorage,
so a reload isn't a battery pull.

- **Pass**: **A Pass tag walks by** brings a tag certified by the simulator's own issuer (made in
  this browser); **A fake tag** brings a forgery, which it checks with real P-256 signatures and
  never logs. **Certify with the sim's issuer** gives it a key and certificate.
- **Simulation** has the rest: a warm **Reset** (Stealth survives it), the battery and its sag
  in a paint, **Next refresh times out** (a failed paint), **Test firmware
  (.gbl)** for Tag Settings → Update the firmware, and **Browser forgets the tag (Chrome on a
  Mac)**, which makes Reconnect open a simulated Bluetooth list after the tag's timeout. With
  **Connection timeout** at 20 s that takes seconds.
- `?sim=0` / `?sim=1` turns it off or on for one page load; `VITE_BIRB_SIM=0` in
  `.env.development.local` turns the default off.
- `npm run build` leaves it out unless built with `VITE_BIRB_SIM=1`.
- `npm test` includes `src/sim/sim.test.ts`: the real transport against the simulator, Pass
  certificates and signatures included.

## Front page examples

The front page shows the designs listed in `public/examples/index.json`. The list is empty
here, so it shows the four inks instead. To add your own:

1. Save each design from the editor (**Save as file**) into `exampleimages/` (git-ignored).
2. `npm run examples` writes their pictures and the list to `public/examples/`.
3. `npm run og-image` remakes `public/og.png`, the link preview (up to five of them; with
   none, the bird and wordmark).

More in the comments at the top of `scripts/examples.mjs`.

## Offline and caching (release builds)

`npm run build` adds a service worker (instant repeat loads, offline after one visit, a
**New version ready · Reload** prompt that never shows while a tag is connected), `.br`/`.gz`/`.zst`
copies of the text files, and a web app manifest for Add to Home Screen (`npm run icons` remakes
its icons from `public/favicon.svg`). Firmware under `firmware/` is never cached. Dev has none of
this. `VITE_BIRB_SW=off npm run build` ships the off switch. Details, the headers the server must
send (`docker/Caddyfile`) and measurements: [offline-and-caching.md](offline-and-caching.md).
