<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
    <img src="docs/images/logo-light.png" alt="BirB Tag" width="402">
  </picture>
</p>

<p align="center">
  The web app for the BirB Tag, an e-paper badge in black, white, red and yellow.<br>
  Design pictures and send them to the tag over Bluetooth, straight from the browser.
</p>

<p align="center">
  <a href="https://birbtag.com/">birbtag.com</a> ·
  <a href="https://birbtag.com/?demo">Try a demo tag</a> ·
  <a href="https://birbtag.com/wiki/">Tag Wiki</a> ·
  <a href="https://github.com/kalibirb/birb-tag-firmware">Firmware</a>
</p>

## Getting started

### Run it with Docker

```sh
docker compose up -d --build
```

Open http://localhost:8080. Caddy serves the build ([docker/Caddyfile](docker/Caddyfile)).

Web Bluetooth needs HTTPS everywhere but `localhost`. To use it from a phone, set
`SITE_ADDRESS=your.domain` and map ports 80 and 443 in [compose.yaml](compose.yaml) (Caddy gets
the certificate), or put it behind your own TLS proxy.

### Develop

Node 24 (`.nvmrc`).

```sh
npm ci
npm run dev
```

Open https://localhost:5173 and accept the self-signed certificate (or `BIRB_HTTP=1 npm run dev`
for plain http://localhost:5173). On a phone, open `https://<your-lan-ip>:5173`.

Dev builds start with a simulated tag, so you don't need one: `?sim=0` turns it off.

### Test and build

```sh
npx tsc -b
npm run lint
npm test                 # about 25 minutes, most of it the simulator
npm run build            # into dist/
npm run check:build      # what the build ships, and docker/Caddyfile against it
```

## Browsers

| Browser | Works? |
|---|---|
| Chrome or Edge on Android, Windows, macOS, ChromeOS | yes |
| Chrome on Linux | with `chrome://flags/#enable-experimental-web-platform-features` on |
| iPhone and iPad | with [Bluefy](https://apps.apple.com/app/id1492822055) (no firmware updates) |
| Safari, Firefox | no |

No tag, or no Bluetooth? **Try a demo tag** on the front page (or open `?demo`).

## Firmware

The tag's firmware is a separate GPL-3.0 project, a fork of OpenDisplay's Firmware_Silabs:
[kalibirb/birb-tag-firmware](https://github.com/kalibirb/birb-tag-firmware). Comments here that
cite "live-spec" or the gallery spec mean the specs in its `docs/`.

To offer firmware updates from your own server, put a release's files (`manifest.json`, the
`.gbl` and its source archive) in `firmware/` as plain files. With the folder empty or missing,
the app offers none. More in [docs/development.md](docs/development.md#firmware-updates).

## Docs

- [Tag Wiki](wiki/README.md): the owners' guide at https://birbtag.com/wiki/, and how to write an article
- [Using the app](docs/using-the-app.md): what each tab does, in full
- [Development notes](docs/development.md): the simulator, firmware updates, the wiki
- [Offline and caching](docs/offline-and-caching.md): the service worker and the headers

## Licence

MIT ([LICENSE](LICENSE)). Fonts, icons and other third-party parts:
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The firmware is GPL-3.0 (above).
