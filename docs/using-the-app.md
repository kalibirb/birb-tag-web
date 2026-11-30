# Using the app

What the BirB Tag web app does, tab by tab, and how the tag behaves. The app is at
https://birbtag.com/. For owners, the [Tag Wiki](../wiki/README.md) (https://birbtag.com/wiki/)
says it in short.

## The tag

A Solum M3 Newton Pro board with one of three BWRY e-paper screens, running BirB Tag firmware
(derived from OpenDisplay's). The app reads which screen it has and makes everything at its size.

| | |
|---|---|
| Screens | 2.66" (`EL026F6W4A`): 360 x 184 · 2.9" (`ep29yr-168x384`): 384 x 168 · 4.2" (`EL042F6W4A`, panel 0x3A, landscape its own way up): 400 x 300 · four inks (black / white / red / yellow) |
| Frame | 2 bpp, 4 px per byte: **16,560 bytes** (2.66"), **16,128 bytes** (2.9"), **30,000 bytes** (4.2") |
| GATT | service and characteristic both `0x2446` |
| Security | no pairing or bonding: the owner's PIN guards everything (below) |
| Name | `BirBTag` + 6 hex characters of chip ID, e.g. `BirBTag0B24D7`; the owner can choose another |
| Button | press: next picture (or the slot's own choice) · double press: wake · three presses: QR code and PIN · five presses: Stealth on or off · hold 1.5 s: first picture |

## Finding the tag

A tag that doesn't show up in the Bluetooth list, or that the app can't reach, is woken with a
**double press** of its button: its light blinks blue twice and it's easy to find for a minute,
with its picture left as it is. The same double press frees a tag held by another phone or a
forgotten tab. While it paints a new picture (20–60 s) it can't be found at all, so the connect
keeps trying for up to 45 s, with a card that says so and a Stop button.

**Stealth mode.** Five presses (it flashes red, blue, red, blue) stop everything the tag sends
over Bluetooth: nothing can find, track or connect to it, this app included. Its pictures, the
button, live text, cycling and NFC keep working. Five presses again (three green blinks), or new
batteries, turn Bluetooth back on. The presses can come at an easy pace.

**A new tag starts in Stealth.** Its screen says `PRESS 5 TIMES`. Until then new batteries don't
end it. Five presses do: three green blinks, then the screen shows its PIN and QR code.

**The PIN.** A new or factory-reset tag shows a random PIN on its screen; the app then asks you
to choose your own. The tag keeps it through restarts, updates and new batteries. Forgotten?
Three presses of the button show it, and so do new batteries. The PIN card can **hide the PIN on
three presses** (then only new batteries show it). Five wrong tries lock the tag until its
batteries come out and go back in.

## The tabs

Nothing about a tag (its slots, readings or settings) shows until its owner's PIN is in.

- **Create**: the editor. A background colour, up to eight images (drag, zoom, turn, stack, crop
  to a square or circle), text, drawing, live values, up to four QR codes (drawn in whole pixels
  of exact inks so they scan) and up to sixteen Font Awesome icons. **Layers** lists it all, top
  first: drag to change what's over what. An image's **Overlay** can be See-through, so what's
  under it shows through its white. **Export image** saves a PNG, as on the tag or in full
  colour. A design made for another screen is fitted to the connected tag's.
- **Slots**: the pictures stored on the tag (up to twelve), each with an optional tap-to-open NFC
  link (up to 80 bytes). Each slot can be left out of auto-cycle, have its own time on screen,
  send a press to another slot, and **Come back after** a time (the tag returns to it by itself,
  even while asleep). Saving to a slot keeps the design in this browser too, so **Edit design**
  opens it again. **Save as file** keeps a design safe or moves it to another device.
- **Pass** (*Met* in the protocol and the code): **My BirB Pass** (this tag's own pass: icon,
  name, message and settings), then the **passes collected**, one ticket per tag met. Every tag
  gets one of 96 icons on one of 8 two-ink tiles, picked from its fingerprint
  (`src/lib/passicons.ts`, frozen, so the same tag looks the same everywhere). Find, sort, and
  **Export CSV**. This browser keeps a copy, so the list shows while the tag is away, and **Sync**
  reads only what's new.
- **Tag Settings**: temperature, battery, firmware, screen and clock (**Details** has restarts,
  uptime and the last paint's lowest reading); the **Bluetooth name**; which way up it's mounted;
  the PIN and Stealth; **Smart Power**; **Quick Paint** (2.9" only); **Home Assistant**; firmware
  updates; and setup again or factory reset. The battery reads **OK**, **Low** at 2.80 V or less,
  or **Change** under 2.70 V. While it's low, the pictures the tag shows carry a small battery icon.
- **Templates**: designs to start from, drawn for the tag's screen, in groups (Price labels,
  Price lists, Name tags, Con, Signs, Info, Live, Pets, More). A few fit some sizes only. One with
  a photo slot starts with it selected: **Add photo** fills it. **My templates** (once the PIN is
  in) are your own, kept in this browser: **Save as template**, **Share** and **Add from file**.
- **Tools**: the colour test, the LED, the NFC link and design files.

## Pass

A tag with Pass on listens now and then for other BirB tags (never while a phone is connected,
in Stealth or while it paints) and logs the ones that prove they're genuine: each carries a
certificate from its owner's **issuer key** and signs what it sends, so a phone or a radio
board can't invent a tag or change what a real one says. The issuer's public key is built into
the firmware; the private key never goes near a tag.

A double press listens for 30 s and sends for a minute, so two tags pressed together meet at
once. Otherwise it listens for about a second as often as it's set to (every 5 to 60 minutes,
or only on a double press). Each tag is logged once until the log is cleared. The log holds
about 1,200 to 3,200 tags, depending on how long their names and messages are; when it's full
the oldest go, and this browser keeps what it synced.

## Good to know

**Renaming.** The new name shows in Bluetooth lists once the phone disconnects, and the tag's
NFC link follows if it held the tag's own link. The QR code on its screen updates on the next
three presses. A computer or phone that connected before may show the old name until its
Bluetooth is turned off and on. A QR or NFC link to a tag (`https://birbtag.com/#Kitchen`)
opens the app ready to connect to it; if the list comes up empty, use **Connect a different tag**.

**Your design is kept** in this browser as you make it, so a reload doesn't lose it. **Start
fresh** clears it. It only goes to a tag when you show it or save it to a slot. Designs save as
`.birb` files (JSON). A file saved by the app also carries two pictures of the design under a
`render` key; opening a file ignores them, and `npm run examples` builds the front page's
examples from them.

**When the connection drops**, nothing is lost. The tag lets go of a link with nothing sent for
5 minutes (30 minutes at most), and a bar under the header says why. The design, slots and
readings stay on screen: tap **Reconnect** (or do anything with the tag) and it reconnects and
unlocks with the PIN this page already has. **On a Mac**, Chrome forgets a Bluetooth device it
hasn't heard for 3 minutes, so Reconnect then opens the Bluetooth list, showing only this tag:
pick it and you're back. If it isn't there, double-press its button and tap Reconnect again.
