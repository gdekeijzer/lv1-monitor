# LV1 Monitor

Persoonlijke monitormix voor Waves eMotion LV1. Zie [CLAUDE.md](CLAUDE.md) voor achtergrond,
besluiten en het (reverse-engineerde) protocol.

Drie onderdelen:
- **Bridge**: de enige die met de LV1 praat (Node.js).
- **Admin**: voor de engineer; mixen, groepen, kleuren, shows, profielen, telefoons, bridge-status.
- **Monitor-app**: voor de artiest; groep kiezen, dan het volume.

Bridge en admin zitten samen in de **desktop-app**; de admin is ook in de browser te openen
op `http://<bridge>:8080/admin`. De monitor-app staat op `http://<bridge>:8080/`.

## macOS-app (native)

```bash
npm run mac         # bouwt "macos/build/LV1 Monitor.app" (web-apps, bridge, Node.js erin)
npm run mac:open    # bouwen en openen
```

SwiftUI-app met echte faders en alles van de admin erin. Bovenin alle mixen als knoppen over de
volle breedte (bij een smal venster in meer rijen). Tabblad **Mixer**: links de groepen, in het
midden de kanalen van de gekozen groep (of alle kanalen; bij een hoog venster in twee of meer
rijen), rechts de mix-master met EQ (4 banden) en mute. Slepen is relatief, ⌥ ingedrukt = fijn
regelen, dubbelklik = 0 dB. Mix wisselen met de knoppen of ⌘1–⌘9, ⌘[ en ⌘].

Groepen: + of ⌘N voor een nieuwe groep; rechtsklik op een groep voor bewerken, volgorde,
kopiëren naar een andere mix en verwijderen. Rechtsklik op een mixknop voor naam en kleur, op een
kanaalnaam voor de kanaalkleur. Tabbladen **Shows**, **Profielen**, **Telefoons** en **Bridge**
(status, QR-code voor telefoons, verbindingen met de LV1) zijn de admin; ⌥⌘1–⌥⌘5 wisselt.

**Instellingen (⌘,)** → Bridge: kies "Op deze Mac" (start/stop de bridge, LV1-adres, poorten,
pincode, naam, datamap; standaard `~/Library/Application Support/LV1 Monitor/data`) of
"Op het netwerk" (bridges via Bonjour, of een adres). ⇧⌘B start/stopt de lokale bridge,
⌥⌘L toont de log. De admin in de browser (⇧⌘A) blijft ook werken.

Bouwen kan met alleen de Command Line Tools (geen Xcode). De app is ad-hoc ondertekend: hij
draait op deze Mac; op een andere Mac de eerste keer openen met rechtsklik → Open. De bridge
draait als Node-proces in de app en stopt mee als de app stopt (ook bij een crash).
Alleen getest tegen de nep-LV1.

## Desktop-app (Electron, Bridge + Admin)

```bash
npm run desktop     # bouwt de web-apps en het Electron-hoofdproces, en start de app
```

Het startscherm heeft twee kanten:
- **Bridge op deze computer**: LV1-adres (met "Test" om de LV1 te zoeken), HTTP- en HTTPS-poort,
  pincode en naam op het netwerk. Na "Bridge starten" zie je welke LV1 gevonden is, de
  verbindingen en de live log; "Admin openen" opent de admin in hetzelfde venster.
- **Verbinden met een bridge**: bridges op het netwerk verschijnen vanzelf (Bonjour,
  `_lv1monitor._tcp`), of vul een adres in. Zo bedien je een bridge op een andere computer.

Menu Bridge → Startscherm (⌘0) brengt je terug; het venster sluiten stopt de bridge.
Instellingen staan in de app-map (`settings.json`); tijdens ontwikkelen gebruikt de app de
`data/`-map van de repo, net als de opdrachtregel. Een installeerbaar pakket (ondertekend
.app/.dmg) is er nog niet.

## Bridge

Node.js ≥ 22.18, TypeScript zonder buildstap.

```bash
npm install
npm test            # unit-tests op de captures in research/ + nep-LV1
npm run typecheck
```

### Web-apps

```bash
npm run web:build          # bouwt web/dist: monitor-app op /, admin op /admin
npm run web:dev            # Vite-devserver met hot reload; zet de bridge apart aan op :8080
```

Monitor-app (artiest): kies je mix, dan een groep, dan het volume (zoals een DP48/Aviom).
"Kanalen" geeft losse kanaalstrips (tik op de naam of het panlampje voor de pan), "Master" het
aux-niveau en mute, "EQ" de vier banden van de aux-EQ (gain en frequentie). De oude link
`#/engineer` gaat naar de admin.

Faders: schaal in dB, 0 dB gemarkeerd. Slepen is relatief (geen sprong bij aanraken), dubbeltik
zet op 0 dB. Even stil vasthouden voor je schuift (of Shift/Alt op een computer) geeft fijn
regelen: 4× zo langzaam ("FINE" in het venstertje).

Admin (engineer, `/admin`): bovenaan alle monitormixen als knoppen; tik om te wisselen, tik op
de actieve mix (of dubbelklik) voor naam en kleur. De laatste vier mixen blijven verbonden,
dus terugschakelen is direct. Tabbladen:
- **Mix**: de console van die mix, met kanaalstrips per type, de app-groepen als faders,
  master, mute en EQ. Tik op een kanaalnaam voor pan en kanaalkleur.
- **Groepen**: lijst links (volgorde met ▲▼), editor rechts met naam, kleur en kanalen als
  knoppen. Ook "Kopiëren naar" een andere mix en verwijderen.
- **Shows**, **Profielen**, **Telefoons**: zie hieronder.
- **Bridge**: LV1-adres en -versie, verbindingen per mix, QR-code naar de monitor-app en de
  live log met filter.

Namen en kleuren: de console levert (voor zover nu bekend) geen kleuren en laat zich via dit
protocol niet hernoemen. Daarom kiest de engineer ze in de admin; de bridge bewaart ze in
`data/labels.json`. Een mixnaam is een alias: de console houdt haar eigen naam, de admin toont
die erbij. Kanaalkleuren gelden voor alle mixen.

Met een pincode zit elke telefoon vast aan de eerste mix die hij kiest, zodat niemand per
ongeluk andermans mix verstelt. Alleen de engineer kan een telefoon losmaken, aan een andere
mix koppelen of hernoemen (lijst "Telefoons" op het engineerscherm). Koppelingen staan in
`data/devices.json`. Dit voorkomt vergissingen; het is geen beveiliging tegen opzet.

Shows: bovenaan het engineerscherm bewaar je alle groepen (alle mixen) en telefoonkoppelingen
onder een naam, en zet je ze later met "Laden" terug. Laden raakt de console niet: niveaus,
pan en EQ komen uit de LV1-scene. Telefoons die niet in de show staan worden los. Wijzig je
na het laden iets, dan staat de show op "gewijzigd" tot je hem bewaart. Opslag: `data/shows.json`.

Profielen: een profiel bewaart de groepen én de mix (niveaus, aan/uit, pan, master, EQ) van
één aux. "Op <mix>" zet het op de aux die je bekijkt: de groepen worden vervangen en alleen de
waarden die verschillen gaan naar de console, gedoseerd (25 per 50 ms). Dit schrijft wél naar
de LV1 en overschrijft de scene voor die aux. Opslag: `data/profiles.json`. Toevoegen aan het beginscherm maakt er een app van (manifest + service worker).
Faders en schuiven slepen relatief (geen sprong bij aanraken); dubbeltik zet terug (0 dB, C).

### Daemon

```bash
node src/bridge/main.ts --lv1 192.168.8.214            # poort zoekt hij zelf
```

Opties: `--lv1-port N`, `--listen 8080`, `--data ./data` (groepen), `--primary-aux 0`, `--rate 25`,
`--web <map>` (standaard web/dist als die bestaat), `--engineer-pin 1234` (of `LV1_ENGINEER_PIN`),
`--name "FOH-bridge"` (naam op het netwerk; `--no-mdns` om niet bekend te maken). Alle opties: `--help`.
Zonder pincode is iedereen op het netwerk engineer; de bridge waarschuwt daarvoor bij het starten.

HTTPS: de bridge luistert ook op `--https-port 8443` (uitzetten met `--no-https`). Bij de eerste
start maakt hij met `openssl` een eigen CA in `data/tls/` en een servercertificaat voor de
namen en IP-adressen van deze Mac (extra namen: `--tls-host naam,naam`). Komt er een adres bij,
dan maakt hij bij het starten een nieuw servercertificaat met dezelfde CA. De CA mag alleen
lokale namen (.local, .lan, …) en privé-adressen ondertekenen, dus een uitgelekte sleutel is
niet bruikbaar voor echte websites. Telefoons installeren de CA eenmalig via
`http://<bridge>:8080/setup` (iOS-profiel of Android-certificaat); daarna werkt
`https://<bridge>:8443` en kan de app op het beginscherm met offline-werking.
Zonder CA blijft gewoon `http://<bridge>:8080` werken.
`GET /health` geeft status per aux en het aantal herverbindingen (200 = primaire aux klaar).

WebSocket op `ws://<bridge>:8080/ws`, JSON. Volledige berichtdefinities in
[src/bridge/api.ts](src/bridge/api.ts). Kort:

| client → bridge | |
|---|---|
| `{"type":"subscribe","aux":0}` | aux volgen; antwoord `state` met alle kanalen en groepen |
| `{"type":"setSend","aux":0,"ch":{"type":0,"index":3},"gain":-6}` | ook `on`, `pan` |
| `{"type":"setMaster","aux":0,"gain":-3,"muted":false}` | |
| `{"type":"setEq","aux":0,"band":2,"gain":3}` | ook `freq` |
| `{"type":"defineGroup","aux":0,"group":{"name":"Drums","members":[…]}}` | `deleteGroup` met `id` |
| `{"type":"setGroup","aux":0,"id":"…","value":-4}` | groepspositie in dB, `endGroup` bij loslaten |
| `{"type":"login","pin":"1234"}` | engineer worden; antwoord `role`. Na 5 foute pogingen sluit de bridge de verbinding |
| `{"type":"identify","device":"<id>","name":"iPhone"}` | apparaat aanmelden (vóór `subscribe`); antwoord `device` |
| `{"type":"listDevices"}` | engineer: apparatenlijst, daarna `devices` bij elke wijziging |
| `{"type":"setDevice","device":"<id>","aux":1,"name":"Jan"}` | engineer: koppelen (`aux: null` = los) of hernoemen; `forgetDevice` |
| `{"type":"listShows"}` | engineer: shows, daarna `shows` bij elke wijziging |
| `{"type":"saveShow","name":"Zaterdag"}` | engineer: nieuwe show; met `id` overschrijven. `loadShow`, `deleteShow` met `id` |
| `{"type":"saveProfile","aux":0,"name":"Jan"}` | engineer: groepen + mix van aux 0 als profiel; `listProfiles`, `deleteProfile` |
| `{"type":"applyProfile","aux":1,"id":"…"}` | engineer: profiel op aux 1 zetten (schrijft naar de console); antwoord `notice` |
| `{"type":"setAuxLabel","aux":1,"name":"Zang","color":"#d6409f"}` | engineer: weergavenaam/kleur van een mix (`null` = terug naar de console) |
| `{"type":"setChannelColor","ch":{"type":0,"index":3},"color":"#46a758"}` | engineer: kanaalkleur (`null` = standaard); iedereen krijgt `labels` |
| `{"type":"reorderGroups","aux":0,"ids":["…"]}` | engineer: volgorde van de groepen; `copyGroup` met `id` en `toAux` |
| `{"type":"watchBridge"}` | engineer: `bridgeStatus` elke 2 s, `logs` en daarna losse `log`-regels |

Groepen en apparaten beheren mag alleen een engineer. Met een pincode mag een muzikant alleen
`subscribe` op de aux van zijn apparaat (een los apparaat raakt vast aan de eerste die het kiest).

De bridge stuurt `hello` (met `role` en `pinRequired`), `role`, `device`, `devices`, `shows`, `profiles`, `notice`, `labels`, `bridgeStatus`, `logs`, `log`, `console`, `state`, `status`, `send`, `channels`, `master`, `eq`,
`groups`, `group`, en `ack`/`error` als het verzoek een `req` had. Je eigen wijzigingen krijg
je 500 ms niet als terugmelding, zodat een fader onder je vinger niet terugspringt. Kanalen die
een groepsbeweging meeneemt krijg je wél terug.

### Testen tegen de echte LV1

```bash
node src/cli.ts scan 192.168.8.214                  # zoekt de dynamische poort
node src/cli.ts connect 192.168.8.214 --aux 0       # zoekt de poort zelf als --port ontbreekt
```

In de prompt: `help`, `show`, `info`, `gain kick -6`, `on 3 off`, `pan 2 -20`, `master -3`,
`mute on`, `eq 2 gain 3`, `aux 1`, `sweep 1 -40 0 2` (fadersimulatie), `raw on`, `quit`.
De verbinding herstelt zichzelf na wegvallen of een poortwissel; `info` toont hoe vaak.

## Licentie

MIT, zie [LICENSE](LICENSE). Niet officieel en niet gemaakt door Waves; "eMotion LV1" en "MyMon" zijn namen van Waves Audio.
