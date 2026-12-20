# LV1 Monitor App

Persoonlijke monitormix-app voor Waves eMotion LV1, in de stijl van een Midas DP48 of Aviom:
eerst een groep kiezen, dan het volume. Muzikanten bedienen hun eigen aux vanaf iPhone of
Android; de engineer bereidt shows, profielen en groepen voor in een web-app. Open source.

## Architectuur
- Bridge-daemon (Node.js) is de enige die met LV1 praat. Draait op een losse Mac.
- Clients: één PWA (muzikant + engineer, met rollen) via WebSocket naar de bridge.
- Virtuele groepen leven in de bridge: een groepsbeweging wordt per kanaal een
  /Set/Aux/Send/Gain. LV1 kent geen groepen; MyMon-links werken precies zo.
- Ondersteunde LV1-versies: v16 en v17 (getest: v17.6.26.456).

## Besluiten
- Groepsplafond: de groep stopt zodra één kanaal op max (+10 dB) staat.
- Onderkant: groep stopt zodra het laagste kanaal −144 (−∞) haalt (zelfde als MyMon).
- Bridge remt zelf af naar 20–30 berichten/s en stuurt bij loslaten altijd de eindwaarde.
- Groepsoffset in dB (VCA-stijl, exacte balans), besloten 2026-12-08. Kanalen op −∞ blijven
  op −∞ en tellen niet mee voor de grenzen. Een gebaar legt bij het begin de kanaalstanden vast;
  het eindigt bij endGroup of na 500 ms stilstand.
- Eén LV1-verbinding per aux (zoals elk MyMon-apparaat); de primaire aux (0) blijft altijd open,
  andere auxen sluiten 30 s na de laatste gebruiker.
- SoundGrid-mixengine: later onderzoeken, buiten MVP.

## Protocol (reverse-engineered, getest op LV1-console tenzij anders vermeld)
Transport: TCP naar de LV1 op een dynamische poort (vind hem met
`sudo lsof -iTCP -sTCP:LISTEN -n -P`, of uit de eerste capture). Nooit hardcoden.

Framing, alles big-endian:
  [uint32 lengte OSC-deel][uint32 = 2][uint32 = 0][OSC 1.0-bericht]
Wireshark herkent dit niet als OSC; gebruik research/lv1osc.py.

Verbinden (client → LV1, in deze volgorde):
  /Get/Aux/Tracks
  /YourHostIP ,s <IP van de LV1>
  /handshake ,iii 1, -1, 0          (LV1 antwoordt /handshake ,i 1)
  /device_name ,ss <naam>, <UUID>
  /Set/AuxId ,i <aux-ID>
  /Get/Sends ,iii <aux-ID>, 25, <aux-index>
Keepalive: beide kanten sturen elke ~200 ms /ping ,hi <tijdstempel>, <teller>; antwoord met
/pong en dezelfde waarden.

Identiteit van een aux:
- aux-ID (voor sends) = positie in de /Aux/Tracks-lijst (8 FX-returns, dan de auxen),
  dus 8 + aux-index (aanname, klopt voor index 0 en 1; /Aux/Info bevestigt)
- type + index (voor master en EQ) = 25, <aux-index>; FX-returns hebben type 2
- /Aux/Info ,isidii = aux-ID, naam, trackID (48 + index), master-dB, type, index

Kanalen zijn (type, index): type 0 = ingang (32), 1 = LV1-groepsbus ("Group 1–8", 8),
2 = FX-return (8). Bevestigd op de console op 2026-12-08.
Aux-naar-aux (bevestigd 2026-12-09): /Aux/Channels van aux N bevat ook alle eerdere auxen
0…N−1 als bron (type 25, index = aux-index, naam = auxnaam, standaard −∞). Aux 0 heeft er geen,
aux 15 heeft er 15. Geen parseerfout: het bericht is precies 11 × aantal + 2 velden. Dit zijn
ook de "extra bronnen van type 25" in /Notify/Sends. De app verbergt ze; profielen slaan ze
niet op. Zetten op zo'n bron is niet getest. De eerste
int van /Set/Aux/Send/* en /Notify/Aux/Send/* is dat type (in de captures steeds 0).

Zetten (client → LV1):
  /Set/Aux/Send/Gain ,iiid   0, kanaal, aux-ID, dB       (−144 = −∞, max +10)
  /Set/Aux/Send/On   ,iiiT   0, kanaal, aux-ID, bool
  /Set/Aux/Send/Pan  ,iiid   0, kanaal, aux-ID, −45 (L) … +45 (R)
  /Set/Track/Out/Gain ,iid   25, aux-index, dB           (aux-master)
  /Set/Track/Out/Mute ,iiT   25, aux-index, bool         (True = gemute, bevestigd in 18)
  /Set/EQ/Band/Freq  ,iiid   25, aux-index, band 1–4, Hz
  /Set/EQ/Band/Gain  ,iiid   25, aux-index, band 1–4, dB
  /Device/LinkSettings ,b    hele blob met MyMon-link-indeling (zie onder)
Q en EQ aan/uit zijn in MyMon niet te zetten; alleen uit te lezen.

Terugmeldingen (LV1 → client):
  /Notify/Aux/Send/Gain ,iiidT  0, kanaal, aux-ID, dB, vlag   (afgerond op 0,1 dB)
  /Notify/Sends ,ii(iid)*     aux-ID, tweede getal (meestal 48 + aux-index, soms 50), dan per
                              bron (type, index, dB). Na de 48 kanalen soms extra bronnen van
                              type 8/25 (betekenis onbekend). /Get/Sends levert er vaak twee.
  /Notify/Sends/On, /Width, /Pos, /ChainPos   zelfde opbouw; /Sends/Pan per bron (type, index, bool, pan)
  /Aux/Channels   per kanaal 11 velden: naam, type, index, send-dB, bool (niet "aan"), pan,
                  5 ints; daarna aux-ID en 100
  /Notify/Track/Out/Mute ,iiiT  25, index, mute als int (1 = gemute), vlag
  Doubles zijn vaak net niet rond (0.30000000000000004); de parser rondt af op 0,0001.
  /Aux/Tracks     aantal, dan per track (index, type, naam)
  /Notify/Track/Out/Gain, /Mute, /Notify/EQ/Band/*  type, index, …, vlag
  /CP/UpdateHiddenChannels ,ib  blob: aantal (128) + vlag per kanaal (betekenis aanname)
Ruis: /Notify/TempoBlink, /MT/Status, /MT/AIO.
Meters (niet getest, tip van de gebruiker uit Waves-documentatie): LV1 stuurt /Notify/Meters naar
OSC-clients die zich op updates abonneren, rond 0,8 Hz voor algemene OSC-feedback. Te
onderzoeken in 3.0 (O2): abonnement, opbouw, schaal en of MyMon/MyFOH sneller krijgen.

LinkSettings-blob (deels ontcijferd): tekst met ';', begint met
1004;<aux-ID>;16;<sessie-ID>;…, linknamen G1–G4, daarna per kanaal
(type; kanaal; link; 0) met link −1 = geen, 0 = A, 1 = B. Een getal ervoor lijkt de
lengte van de sectie in tekens en moet bij schrijven opnieuw berekend worden.

## Lessen uit het capturen
- MyMon verbindt soms met IPv4 én IPv6; het echte werk ging over IPv4. IPv6 uit = simpeler.
- Capture via SSH op de router kapte het einde af. Lokaal capturen met MyMon op de Mac
  (App Store-versie) is compleet.
- MyMon op de Mac stuurt honderden berichten per beweging; op de iPad maar een paar.
- Testnetwerk: LV1 192.168.8.214, GL.iNet-router 192.168.8.1.

## Code
src/protocol/          osc.ts (OSC 1.0), framing.ts, messages.ts (bouwers + parsers),
                       mix-state.ts (stand van één aux), throttle.ts, discover.ts (poortscan),
                       lv1-client.ts (verbinding, handshake, ping, herverbinden, afremmen)
src/bridge/            groups.ts (GroupMover, dB-groepen), aux-pool.ts (verbinding per aux),
                       api.ts (WebSocket-berichten), server.ts (HTTP /health + ws /ws),
                       group-store.ts (groepen in data/groups.json), device-store.ts
                       (telefoons en hun aux in data/devices.json), show-store.ts
                       (shows in data/shows.json), profile-store.ts (profielen in
                       data/profiles.json), label-store.ts (mixnamen en kleuren in
                       data/labels.json), tls.ts (eigen CA + certificaat), setup-page.ts
                       (/setup), log-buffer.ts, mdns.ts (eigen Bonjour: bekendmaken + zoeken),
                       service.ts (BridgeService: alles starten/stoppen), main.ts (CLI)
web/                   Preact + Vite, twee apps: monitor.tsx (artiest, /) en admin.tsx
                       (engineer, /admin). Gedeeld: store.ts (ws-verbinding, mode monitor|admin),
                       mixer.tsx (strips, scribble strips, kleuren), fader.tsx (fadercurve:
                       0,75 = 0 dB, schaal, fijn regelen), style.css (mixer-look).
                       Types gedeeld met de bridge via src/bridge/api.ts. Build → web/dist.
desktop/               Electron-app (Bridge + Admin): main.ts (bundel via esbuild → dist/main.mjs),
                       preload.cjs, launcher.html/js/css (startscherm). `npm run desktop`.
macos/                 Native macOS-app (SwiftUI, gekozen 2026-12-20): Package.swift, Sources/LV1Monitor/
                       (BridgeClient = ws als engineer, BridgeProcess = Node-bridge in de app,
                       Discovery = Bonjour via NWBrowser, MainView, Editors, AdminViews, Controls = fader/pan/toetsen,
                       SettingsView = ⌘,). build.sh maakt de .app (npm run mac), dmg.sh een deelbare DMG
                       (npm run mac:dmg; Apple Silicon, macOS 14+, niet genotariseerd). Alleen Command Line
                       Tools: SwiftUI's @State-macro werkt dan niet, gebruik @StateObject/@Observable.
src/cli.ts             test-CLI: `node src/cli.ts scan <ip>` / `node src/cli.ts connect <ip>`
tools/pcap.ts          pcap-lezer met TCP-reassemblage (geen tshark nodig)
tools/pcapdump.ts      `npm run dump -- research/01-handshake.pcap [--filter X] [--all]`
test/                  node --test; tests draaien op de captures en een nep-LV1 (fake-lv1.ts)
Node ≥ 22.18 draait TypeScript direct (type stripping): alleen wisbare syntax, imports met .ts.

## Research
research/lv1osc.py     decoder: tshark -q -z follow,tcp,raw,<stream> | python3 lv1osc.py
research/lv1set.py     zet één send: python3 lv1set.py <LV1-IP> <poort> <aux-ID> <kanaal> <dB>
research/*.pcap        captures per scenario (nummers uit het testplan)

## Iteratie 3 (2026-12-09): aparte apps
Plan: docs/plan-iteratie-3.md. Gebouwd (alleen tegen de nep-LV1 getest):
- Desktop-app in Electron (gekozen 2026-12-09): bridge hier starten of verbinden met een bridge
  op het netwerk. Admin ook in de browser op /admin. Monitor-app op /.
- Eigen mDNS zonder bibliotheek (`_lv1monitor._tcp`, TXT v/https/pin); `dns-sd -B` ziet hem.
- Admin: mixbalk bovenin (laatste 4 mixen blijven geabonneerd), console-weergave, groepseditor
  (kleur, volgorde, kopiëren), bridge-status met QR en live log.
- Mixnamen zijn een alias in de bridge en kleuren kiest de engineer, tot onderzoek 3.0 laat zien
  wat de console levert. Cue/solo en echte VU-meters wachten op dat onderzoek.

## Iteratie 4 (2026-12-20): native macOS-app
- Mockups: claude.ai-artifact "LV1 Monitor voor macOS — mockups". iPhone blijft voorlopig de
  webversie (geen Apple Developer-account).
- De app start de bridge zelf (Node in Contents/Resources) of verbindt met een bridge op het
  netwerk; ⌘, voor instellingen. LV1_EXIT_WITH_PARENT laat de bridge stoppen als stdin sluit.
- Bugfix bridge: een groepsbeweging direct na een fader ging uit van het oude niveau (de LV1
  meldt pas later terug). Nu telt 2 s lang het zelf verstuurde niveau (Lv1Client.sendGain).
- Daarna (zelfde dag): de hele admin in de app (MainView = mixbalk + tabbladen, Editors =
  groepseditor/mixnaam/EQ, AdminViews = shows/profielen/telefoons/bridge). Kanalen in rijen
  naar de vensterhoogte, faders 230–320 pt. Alleen tegen de nep-LV1 getest.

## Iteratie 5 (gepland 2026-12-20): monitor-app opnieuw ingedeeld
Plan: docs/plan-iteratie-5.md. Mockups: claude.ai-artifact "LV1 Monitor-app (telefoon) — nieuwe
opzet". Groepen naast elkaar met master vast rechts, groep openen voor losse kanalen. Alle
handigheidjes gaan mee: IK-kanaal, fijn regelen, ongedaan maken, slot, DIM, groep-ON, scherm aan,
klik bij 0 dB, verzoek aan de engineer; signaallampje na onderzoek 3.0.
Gebouwd 2026-12-20 (5.1–5.8, alleen nep-LV1): web/src/strip.tsx (strook), tabbalk Groepen/
Kanalen/EQ/Slot, fijn-regelvenster, ongedaan maken in store.ts. Bridge: setDim (−20 dB, schuiven
aan de master beëindigt DIM), setGroupOn (onthoudt wat aan stond), pinChannel (devices.json),
requestEngineer/ackRequest (1 per 10 s, alleen naar engineers met listDevices). DIM, groep-uit en
verzoeken staan alleen in het geheugen. Mac-app: DIM naast MUTE, ON op groepen, verzoekbalk.

## Fase 2: PWA
- Gekozen: Preact + Vite (2026-12-08). Bridge serveert web/dist.
- Werkt tegen de nep-LV1: mix kiezen, groepen maken (engineer), groep/kanaal/master/mute,
  pan (tik op kanaalnaam), aux-EQ (4 banden, gain + freq).
- Rollen: engineer-pincode via --engineer-pin / LV1_ENGINEER_PIN; groepen en apparaten beheren
  vraagt engineer. Geen pincode = iedereen engineer en niemand zit vast.
- Telefoon vast aan één aux (besloten 2026-12-08): de app heeft een eigen apparaat-ID
  (localStorage), meldt zich met identify; de eerste gekozen aux wordt de zijne. Alleen de
  engineer wisselt of maakt los. Tegen vergissingen, niet tegen opzet. data/devices.json.
- Shows (besloten 2026-12-08): een show bewaart alleen groepen (alle auxen) en
  telefoonkoppelingen; laden raakt de console niet (de mix komt uit de LV1-scene). Telefoons
  die niet in de show staan worden los. data/shows.json, met actieve show en "gewijzigd".
- Profielen (besloten 2026-12-09): groepen + mixstand (sends gain/on/pan, master, EQ freq/gain)
  van een aux; de engineer zet een profiel op een aux. Dat vervangt de groepen en schrijft
  alleen verschillen naar de console, 25 waarden per 50 ms. data/profiles.json.
  Alleen getest tegen de nep-LV1; nog niet op de echte console.
- HTTPS (2026-12-09): eigen CA via openssl in data/tls (10 jaar, naambeperking tot lokale
  domeinen en privé-IP's), servercertificaat 397 dagen voor alle eigen adressen, vernieuwt
  zichzelf bij nieuw adres of 30 dagen voor het einde. HTTPS op 8443 naast HTTP op 8080;
  /setup legt installatie uit (iOS .mobileconfig, Android .crt). Werkt op de telefoon van
  de gebruiker (2026-12-09).

## Fase 1 (bridge, gebouwd)
Bridge-daemon in Node.js:
- verbinden, handshake, ping/pong, herverbinden bij poortwissel of wegvallen
- beginstand ophalen en bijhouden via /Notify-berichten
- WebSocket-API: aux kiezen, send/on/pan zetten, virtuele groep zetten
- afremmen naar 20–30 berichten/s per parameter, eindwaarde altijd versturen
Gate: de bridge houdt een soundcheck van een uur stabiel vast zonder handmatig herstarten.
Uurtest 2026-12-08 tegen de echte LV1 (v17.6.26.456): 61/61 controles ok, 0 herverbindingen,
nette afsluiting. Alleen lezen, zonder bediening; met muzikanten die schuiven nog te herhalen.
