# LV1 Monitor

Personal monitor mixes for Waves eMotion LV1: musicians control their own mix from their phone,
the engineer sets everything up from a Mac or a browser.

**[⬇ Download for Mac](https://github.com/gdekeijzer/lv1-monitor/releases/latest/download/LV1-Monitor.dmg)**
(Apple Silicon, macOS 14 or newer) · [All releases](https://github.com/gdekeijzer/lv1-monitor/releases)

Unofficial and still in testing, so try it on a spare mix first. Background, design decisions and
the (reverse-engineered) protocol are in [CLAUDE.md](CLAUDE.md) (in Dutch, like the code comments).

| Groups | Channels | Fine adjust |
|---|---|---|
| ![Groups side by side](docs/screenshots/phone-1-groups.png) | ![All channels](docs/screenshots/phone-3-channels.png) | ![Fine adjust and pan](docs/screenshots/phone-4-fine-adjust.png) |

![The Mac app with a request from a musician](docs/screenshots/mac-2-group-and-request.png)

## What it does

- Musicians open a web page on their phone and get their own mix; nothing to install.
- Groups side by side (drums, keys, vocals…), with every channel adjustable.
- Their own channel (ME) up front, fine ±0.5 dB steps, undo and a lock.
- DIM, group on/off and a "Request to engineer" button.
- The engineer manages groups, shows, profiles and phones in the Mac app or a browser.

Works with eMotion LV1 v16 and v17 (tested with v17.6). Newer features, such as DIM, group on/off
and profiles, have so far only been tested against a simulated LV1, not on a real console.

## Quick start

1. [Download the DMG](https://github.com/gdekeijzer/lv1-monitor/releases/latest/download/LV1-Monitor.dmg),
   open it and drag **LV1 Monitor** to Applications. The Mac must be on the same network as the LV1.
2. Open the app. The first time, macOS says it can't check it, because it isn't notarized by Apple.
   Click Done, go to System Settings → Privacy & Security and click **Open Anyway**.
3. Allow **Local Network** access when macOS asks, otherwise the app can't find the LV1.
4. Press ⌘, → **Bridge**, enter the LV1's IP address, set an engineer PIN and start the bridge.
5. Musicians scan the QR code in the **Bridge** tab with their phone and pick their mix.

## How it is built

There are three parts:
- **Bridge**: the only part that talks to the LV1 (Node.js).
- **Admin**: for the engineer; mixes, groups, colors, shows, profiles, phones, bridge status.
- **Monitor app**: for the musician; choose a group, then set the volume.

The bridge and the admin come together in the **Mac app**. The admin also opens in the browser at
`http://<bridge>:8080/admin`. The monitor app is at `http://<bridge>:8080/`.

## Mac app (native)

[Download it](https://github.com/gdekeijzer/lv1-monitor/releases/latest) or build it yourself:

```bash
npm run mac         # builds "macos/build/LV1 Monitor.app" (web apps, bridge and Node.js included)
npm run mac:open    # build and open
npm run mac:dmg     # build a DMG to share
```

A SwiftUI app with realistic faders and the complete admin. All mixes are buttons across the full
width at the top (in more rows when the window is narrow). The **Mixer** tab has the groups on the
left, the channels of the selected group in the middle (or all channels, in two or more rows when
the window is tall) and the mix master with EQ (4 bands), mute and DIM on the right. Dragging is
relative, hold ⌥ for fine adjustment, double-click for 0 dB. Switch mixes with the buttons or
⌘1–⌘9, ⌘[ and ⌘]. **Only ON** (⇧⌘O) hides channels that are off, in all mixes.

Groups: + or ⌘N creates a group; right-click a group to edit, reorder, copy to another mix or
delete it. Right-click a mix button for its name and color, or a channel name for the channel
color. The **Shows**, **Profiles**, **Phones** and **Bridge** tabs (status, QR code for phones,
connections to the LV1) are the admin; ⌥⌘1–⌥⌘5 switches tabs.

**Settings (⌘,)** → Bridge: choose "On this Mac" (start/stop the bridge, LV1 address, ports, PIN,
name, data folder; by default `~/Library/Application Support/LV1 Monitor/data`) or "On the network"
(bridges found via Bonjour, or an address). ⇧⌘B starts/stops the local bridge, ⌥⌘L shows the log,
⇧⌘A opens the admin in the browser.

The app needs Apple Silicon and macOS 14 or newer. Building only needs the Command Line Tools, not
Xcode. The app is ad-hoc signed and not notarized by Apple: on another Mac, open it once and then
allow it in System Settings → Privacy & Security → "Open Anyway". The bridge runs as a Node process
inside the app and stops when the app stops, even after a crash.

## Desktop app (Electron, bridge + admin)

```bash
npm run desktop     # builds the web apps and the Electron main process, and starts the app
```

The start screen has two sides:
- **Bridge on this computer**: LV1 address (with "Test" to find the LV1), HTTP and HTTPS port, PIN
  and name on the network. After "Start bridge" you see which LV1 was found, the connections and the
  live log; "Open admin" opens the admin in the same window.
- **Connect to a bridge**: bridges on the network appear automatically (Bonjour,
  `_lv1monitor._tcp`), or enter an address. This lets you control a bridge on another computer.

The menu Bridge → Start screen (⌘0) takes you back; closing the window stops the bridge. Settings
are stored in the app's folder (`settings.json`); during development the app uses the repo's
`data/` folder, just like the command line. There is no installable package of this version.

## Bridge

Node.js ≥ 22.18, TypeScript without a build step.

```bash
npm install
npm test            # unit tests on the captures in research/ + a fake LV1
npm run typecheck
```

### Web apps

```bash
npm run web:build          # builds web/dist: monitor app at /, admin at /admin
npm run web:dev            # Vite dev server with hot reload; start the bridge separately on :8080
```

**Monitor app** (musician). Choose your mix once; after that you have these tabs:
- **Groups**: all groups side by side, with the mix master (MUTE and DIM) fixed on the right. Tap a
  group name for its channels. DIM makes the mix 20 dB quieter until you turn it off.
- **Channels**: every channel, filtered by group, with "Only ON" to hide channels that are off.
- **EQ**: the four bands of the aux EQ (gain and frequency).
- **Lock**: locks the faders while you play; hold for 1 second to unlock.

Tap a channel name for fine adjustment (±0.5 and ±1 dB), pan, and to pin it as your own channel
(ME), which then always comes first. The buttons at the top send a request to the engineer, undo
your last change and keep the screen on (HTTPS only).

Faders have a dB scale with 0 dB marked. Dragging is relative (no jump when you touch it) and a
double tap sets 0 dB. Hold still for a moment before you move (or hold Shift/Alt on a computer) for
fine adjustment: 4× as slow ("FINE" in the display).

**Admin** (engineer, `/admin`): all monitor mixes are buttons at the top; tap to switch, tap the
active mix (or double-click) for its name and color. The last four mixes stay connected, so
switching back is instant. Tabs:
- **Mix**: the console view of that mix, with channel strips per type, the app groups as faders,
  master, mute and EQ. Tap a channel name for pan and channel color.
- **Groups**: list on the left (reorder with ▲▼), editor on the right with name, color and channels
  as buttons. Also "Copy to" another mix and delete.
- **Shows**, **Profiles**, **Phones**: see below.
- **Bridge**: LV1 address and version, connections per mix, QR code for the monitor app and the
  live log with a filter.

**Names and colors**: as far as we know, the console provides no colors and can't be renamed through
this protocol. So the engineer chooses them in the admin and the bridge stores them in
`data/labels.json`. A mix name is an alias: the console keeps its own name, which the admin also
shows. Channel colors apply to all mixes.

**Phones**: with a PIN set, every phone is locked to the first mix it chooses, so nobody changes
someone else's mix by accident. Only the engineer can release a phone, assign it to another mix or
rename it. Assignments are stored in `data/devices.json`. This prevents mistakes; it is not
protection against misuse.

**Shows** store all groups (of all mixes) and phone assignments under a name, to load again later.
Loading does not touch the console: levels, pan and EQ come from the LV1 scene. Phones that are not
in the show become unassigned. If you change something after loading, the show is marked "changed"
until you save it. Stored in `data/shows.json`.

**Profiles** store the groups and the mix (levels, on/off, pan, master, EQ) of one aux. "Apply to
<mix>" puts the profile on the aux you are viewing: its groups are replaced and only the values that
differ are sent to the console, at a limited rate (25 per 50 ms). This does write to the LV1 and
overrides the scene for that aux. Stored in `data/profiles.json`.

Add the monitor app to your home screen to use it as an app (manifest + service worker).

### Daemon

```bash
node src/bridge/main.ts --lv1 192.168.8.214            # finds the port itself
```

Options: `--lv1-port N`, `--listen 8080`, `--data ./data`, `--primary-aux 0`, `--rate 25`,
`--web <folder>` (default web/dist if it exists), `--engineer-pin 1234` (or `LV1_ENGINEER_PIN`),
`--name "FOH-bridge"` (name on the network; `--no-mdns` to not announce it). All options: `--help`.
Without a PIN everyone on the network is an engineer; the bridge warns about this at startup.

HTTPS: the bridge also listens on `--https-port 8443` (turn it off with `--no-https`). On first
start it uses `openssl` to create its own CA in `data/tls/` and a server certificate for this
computer's names and IP addresses (extra names: `--tls-host name,name`). When an address is added,
it creates a new server certificate with the same CA at the next start. The CA can only sign local
names (.local, .lan, …) and private addresses, so a leaked key can't be used for real websites.
Phones install the CA once via `http://<bridge>:8080/setup` (iOS profile or Android certificate);
after that `https://<bridge>:8443` works and the app can go on the home screen and open offline.
Without the CA, `http://<bridge>:8080` keeps working.
`GET /health` returns the status per aux and the number of reconnects (200 = primary aux ready).

WebSocket at `ws://<bridge>:8080/ws`, JSON. Full message definitions are in
[src/bridge/api.ts](src/bridge/api.ts). In short:

| client → bridge | |
|---|---|
| `{"type":"subscribe","aux":0}` | follow an aux; reply `state` with all channels and groups |
| `{"type":"setSend","aux":0,"ch":{"type":0,"index":3},"gain":-6}` | also `on`, `pan` |
| `{"type":"setMaster","aux":0,"gain":-3,"muted":false}` | |
| `{"type":"setEq","aux":0,"band":2,"gain":3}` | also `freq` |
| `{"type":"defineGroup","aux":0,"group":{"name":"Drums","members":[…]}}` | `deleteGroup` with `id` |
| `{"type":"setGroup","aux":0,"id":"…","value":-4}` | group position in dB, `endGroup` on release |
| `{"type":"login","pin":"1234"}` | become engineer; reply `role`. After 5 wrong attempts the bridge closes the connection |
| `{"type":"identify","device":"<id>","name":"iPhone"}` | register a device (before `subscribe`); reply `device` |
| `{"type":"listDevices"}` | engineer: device list, then `devices` on every change |
| `{"type":"setDevice","device":"<id>","aux":1,"name":"Jan"}` | engineer: assign (`aux: null` = unassigned) or rename; `forgetDevice` |
| `{"type":"listShows"}` | engineer: shows, then `shows` on every change |
| `{"type":"saveShow","name":"Saturday"}` | engineer: new show; with `id` to overwrite. `loadShow`, `deleteShow` with `id` |
| `{"type":"saveProfile","aux":0,"name":"Jan"}` | engineer: groups + mix of aux 0 as a profile; `listProfiles`, `deleteProfile` |
| `{"type":"applyProfile","aux":1,"id":"…"}` | engineer: apply a profile to aux 1 (writes to the console); reply `notice` |
| `{"type":"setAuxLabel","aux":1,"name":"Vocals","color":"#d6409f"}` | engineer: display name/color of a mix (`null` = back to the console's) |
| `{"type":"setChannelColor","ch":{"type":0,"index":3},"color":"#46a758"}` | engineer: channel color (`null` = default); everyone receives `labels` |
| `{"type":"reorderGroups","aux":0,"ids":["…"]}` | engineer: order of the groups; `copyGroup` with `id` and `toAux` |
| `{"type":"watchBridge"}` | engineer: `bridgeStatus` every 2 s, `logs` and then single `log` lines |

Only an engineer can manage groups and devices. With a PIN set, a musician can only `subscribe` to
the aux of their device (an unassigned device gets locked to the first one it chooses).

The bridge sends `hello` (with `role` and `pinRequired`), `role`, `device`, `devices`, `shows`,
`profiles`, `notice`, `labels`, `bridgeStatus`, `logs`, `log`, `console`, `state`, `status`, `send`,
`channels`, `master`, `eq`, `groups`, `group`, and `ack`/`error` if the request had a `req`. Your own
changes are not echoed back for 500 ms, so a fader doesn't jump back under your finger. Channels
moved by a group are echoed back.

### Testing against a real LV1

```bash
node src/cli.ts scan 192.168.8.214                  # finds the dynamic port
node src/cli.ts connect 192.168.8.214 --aux 0       # finds the port itself if --port is missing
```

At the prompt: `help`, `show`, `info`, `gain kick -6`, `on 3 off`, `pan 2 -20`, `master -3`,
`mute on`, `eq 2 gain 3`, `aux 1`, `sweep 1 -40 0 2` (fader simulation), `raw on`, `quit`.
The connection recovers by itself after a drop or a port change; `info` shows how often. The CLI's
own output is still in Dutch.

## License

MIT, see [LICENSE](LICENSE). Included third-party software: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). Unofficial and not made by Waves; "eMotion LV1" and "MyMon" are names of
Waves Audio.
