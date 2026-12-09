# LV1 Monitor

Persoonlijke monitormix voor Waves eMotion LV1. Zie [CLAUDE.md](CLAUDE.md) voor achtergrond,
besluiten en het (reverse-engineerde) protocol.

## Bridge (fase 1)

Node.js ≥ 22.18, TypeScript zonder buildstap.

```bash
npm install
npm test            # unit-tests op de captures in research/ + nep-LV1
npm run typecheck
```

### App (PWA)

```bash
npm run web:build          # bouwt web/dist; de bridge serveert die op http://<bridge>:8080/
npm run web:dev            # Vite-devserver met hot reload; zet de bridge apart aan op :8080
```

Muzikant: kies je mix, dan een groep, dan het volume (zoals een DP48/Aviom). "Kanalen" geeft
losse faders (tik op een kanaalnaam voor de pan), "Master" het aux-niveau en mute, "EQ" de vier
banden van de aux-EQ (gain en frequentie). Engineer (`#/engineer`): groepen per mix maken en
bewerken, en telefoons aan een mix koppelen; vraagt een pincode als de bridge er een heeft.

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
`--web <map>` (standaard web/dist als die bestaat), `--engineer-pin 1234` (of `LV1_ENGINEER_PIN`).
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

Groepen en apparaten beheren mag alleen een engineer. Met een pincode mag een muzikant alleen
`subscribe` op de aux van zijn apparaat (een los apparaat raakt vast aan de eerste die het kiest).

De bridge stuurt `hello` (met `role` en `pinRequired`), `role`, `device`, `devices`, `shows`, `profiles`, `notice`, `console`, `state`, `status`, `send`, `channels`, `master`, `eq`,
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
