# Plan iteratie 3: aparte apps, admin, echte faders, meters en kleuren

Status 2026-12-09: 3.1–3.4 gebouwd en getest tegen de nep-LV1. Gekozen: Electron, eigen mDNS,
admin ook op /admin. Open: onderzoek 3.0 aan de console; tot dan zijn mixnamen een alias in de
bridge, kiest de engineer de kleuren, en zijn cue/solo en VU-meters er nog niet.

## Wat er gevraagd is

1. Drie rollen, twee apps:
   - **Bridge + Admin** in één desktop-app: "start hier de bridge" (poort instelbaar), status
     (welke LV1 gevonden, welke mixen verbonden, wie er aan hangt) en logging. Of verbinden met
     een bridge op een andere computer, die de app zelf op het netwerk vindt.
   - **Monitor-app** voor de artiest (de huidige PWA, zonder engineer-deel).
2. Admin: monitormixen als knoppen bovenin om snel te wisselen.
3. Admin: een monitormix op de CUE-bus zetten (solo) om mee te luisteren, plus "clear cue".
4. Groepen makkelijker bewerken en verwijderen.
5. Monitormixen hernoemen.
6. Echte faders en VU-meters.
7. Kleuren overnemen van de console: monitormixen, kanalen, LV1-groepen, FX.

## Eerst: wat weten we (niet) van het protocol

De bridge praat het MyMon-protocol. In alle twaalf captures staan géén berichten voor:

| Functie | In captures? | Wat dat betekent |
|---|---|---|
| VU-meters | nee | MyMon vraagt ze niet op, of ze komen via een ander kanaal |
| Kleuren | nee, op één aanwijzing na | `/Aux/Channels` heeft per kanaal 5 onbekende ints, bijv. `[1,1,1,-2,-2]`. De `-2, -2` kunnen "geen kleur" betekenen; alle kanalen in de captures hadden standaardkleur |
| Cue/solo | nee | MyMon heeft geen cue-knop |
| Mix hernoemen | nee | MyMon kan geen namen wijzigen |

Vier van de zeven wensen (3, 5, 6, 7) hangen dus af van onderzoek. Daarom begint dit plan met
een onderzoeksstap, met per functie een terugvaloptie als de console het via deze weg niet biedt.

## Fase 3.0: onderzoek (captures, alleen lezen of op een vrije aux)

Doel: per functie "kan via MyMon-protocol / kan via andere weg / kan niet". Elke stap is een
capture met MyMon op de Mac (zoals eerder, lokaal compleet) of een poging van de bridge op een aux
die niemand gebruikt (Mon 16), alleen na akkoord.

| # | Onderzoek | Hoe | Klaar als |
|---|---|---|---|
| O1 | Kleuren | Op de console kanalen, een LV1-groep, een FX-return en een aux een kleur geven, dan opnieuw verbinden en `/Aux/Channels`, `/Aux/Tracks`, `/Aux/Info` vergelijken met de huidige capture. | We weten welk veld de kleur is (of dat hij er niet in zit). |
| O2 | Meters | MyMon (Mac en iPad) bekijken: toont hij ergens meters of "signaal"-lampjes? Capture met muziek op de kanalen, ook UDP. Daarnaast de 5 ints en `/Notify/StemFormatForSource` bij signaal vs. stilte vergelijken. | Meterberichten gevonden met adres, frequentie en schaal, of vastgesteld dat MyMon ze niet krijgt. |
|  | Tip (gebruiker, 2026-12-20, nog niet getest) | Volgens Waves stuurt LV1 meters als `/Notify/Meters` naar OSC-clients die zich op updates abonneren, voor algemene OSC-feedback rond 0,8 Hz. Zoeken in de captures, kijken hoe je abonneert, of MyMon (of MyFOH) sneller krijgt en wat de schaal is. Bij ~0,8 Hz alleen een signaallampje, geen VU-meter. | Adres, opbouw, frequentie en abonnement bekend. |
| O3 | Cue/solo en hernoemen | Zoeken naar andere ingangen van de LV1: een tweede LV1 als remote, ondersteunde controllers (MIDI / Mackie), eventuele OSC-documentatie van Waves. Pas daarna, met akkoord, een paar voorzichtige proefberichten op Mon 16 (bijv. `/Set/Track/Name`, `/Set/Track/Cue`), met een capture erbij. | Werkende berichten, of de conclusie dat het via deze weg niet kan. |
| O4 | Grenzen | Hoeveel MyMon-verbindingen tegelijk accepteert de LV1? Nodig voor "snel wisselen" (zie 3.3). | Getest tot 16 auxen tegelijk, of de grens gevonden. |
| O5 | LV1 v16 | Zelfde handshake en `/Aux/Channels` op een v16-installatie, als die beschikbaar is. | Bevestigd of verschillen vastgelegd. |

Terugvalopties als iets niet via de console kan:
- **Kleuren:** de engineer kiest kleuren in de admin; de bridge bewaart ze per kanaal/groep/mix.
- **Hernoemen:** een eigen weergavenaam in de bridge (alias). De console houdt haar eigen naam;
  de apps tonen de alias.
- **Meters:** geen echte meters, wel een "send staat open"-indicatie. Echte meters vragen dan een
  andere bron (bijv. SoundGrid, staat al als "later onderzoeken" in CLAUDE.md).
- **Cue:** vervalt of wordt een aparte onderzoeksstap. De terugvaloptie is luisteren via een eigen
  telefoon op die aux (de engineer opent de monitor-app voor die mix).

## Fase 3.1: architectuur, apps uit elkaar

**Bridge als bibliotheek.** `src/bridge/main.ts` wordt een dunne CLI rond een `BridgeService`
met `start(opties)`, `stop()`, gebeurtenissen voor status en log, en een logbuffer (laatste
~1000 regels). Zo kan zowel de CLI als de desktop-app de bridge starten. Opties: LV1-IP (of
zoeken), HTTP- en HTTPS-poort, pincode, datamap.

**Twee web-apps uit één codebasis.** Vite met twee ingangen, gedeelde componenten (fader, store,
stijl):
- `web/monitor/`: alleen de muzikant. De bridge serveert die op `/`. Geen engineer-link meer;
  inloggen als engineer kan hier niet.
- `web/admin/`: alles van de engineer. Draait in de desktop-app en blijft ook bereikbaar op
  `/admin` (bijv. vanaf een iPad aan de FOH), altijd achter de pincode.

**API.** Uitbreiden, niet breken:
- `status` / `logs` voor de admin (LV1-adres en versie, auxverbindingen, clients, logregels).
- Engineer kan meerdere auxen tegelijk volgen (bestaat al technisch; admin gaat het gebruiken).
- Nieuwe berichten uit fase 3.0 (kleur, alias, cue, meters) pas na onderzoek.

**Bridge vindbaar op het netwerk.** De bridge maakt zich bekend via Bonjour/mDNS
(`_lv1monitor._tcp`, met naam, versie, HTTP- en HTTPS-poort in de TXT-record). De admin-app zoekt
ernaar en toont een lijst. Een browser kan geen mDNS; daarom doet de desktop-app het zoeken.
Daarnaast blijft "verbinden met IP-adres" mogelijk.

Klaar als: de monitor-app en de admin zijn los te openen, de CLI-bridge werkt zoals nu, en alle
bestaande tests slagen.

## Fase 3.2: desktop-app Bridge + Admin

Een Mac-app (later ook Windows) met twee knoppen op het startscherm:
1. **Bridge hier starten**: LV1-IP (met "zoek"), poorten, pincode, map voor data. Daarna het
   statusscherm: LV1 gevonden (IP:poort, versie, scene), verbonden mixen, telefoons, live log
   (filter op fouten), knop stop/herstart. Optie "start bij inloggen".
2. **Verbinden met bridge**: lijst gevonden bridges (mDNS), of IP invullen; daarna pincode.

Na verbinden opent de admin-UI uit fase 3.3. Een QR-code toont het adres van de monitor-app,
zodat muzikanten hem snel openen.

Technische keuze (zie "Besluiten"): Electron ligt het meest voor de hand, omdat de bridge al
Node is en dan in hetzelfde proces of als child-proces kan draaien.

Klaar als: op een schone Mac de app starten, de bridge starten, de LV1 vinden en een telefoon
laten verbinden, zonder terminal.

## Fase 3.3: admin-UI

- **Mixen als knoppen bovenin:** een vaste balk met alle monitormixen (naam, kleur als bekend,
  stip voor "telefoon verbonden"). Eén tik wisselt; de admin houdt de laatst gebruikte mixen
  open zodat wisselen direct is (grens uit O4).
- **Cue/solo** (alleen als O3 het oplevert): per mix een CUE-knop in de balk, plus "Clear cue".
  Duidelijk zichtbaar welke mix op cue staat.
- **Groepen bewerken:** de groepen van de mix staan als tegels; tik = bewerken in een paneel
  ernaast (naam, kleur, kanalen per type als knoppen aan/uit), verwijderen met bevestiging,
  volgorde slepen, "kopieer naar andere mix". Geen apart scherm meer.
- **Mix hernoemen:** dubbeltik op de mixknop. Via de console als O3 dat toestaat, anders als
  alias in de bridge (zie terugval).
- Bestaande blokken (shows, profielen, telefoons) verhuizen naar eigen tabbladen in de admin.

Klaar als: wisselen tussen mixen < 0,5 s, een groep maken/wijzigen/verwijderen kan zonder
schermwissel, en hernoemen zichtbaar is in de monitor-app.

## Fase 3.4: monitor-app voor de artiest

- **Echte faders:** lange fader met dB-schaal (+10, 0, −10, −20, −40, −∞), grotere knop, 0 dB
  gemarkeerd, waarde tijdens slepen groot in beeld, fijn regelen (bijv. met twee vingers of lang
  drukken). Zelfde fadercurve als nu (0,75 = 0 dB), want die volgt de console.
- **VU-meters** (als O2 iets oplevert): naast elke fader en bij de master; de bridge stuurt meters
  apart en gedoseerd (bijv. 15–20 per seconde, alleen voor wie kijkt), zodat het de bediening
  niet vertraagt.
- **Kleuren:** kanaalkleur als streep op fader en naam; groepen en FX in hun kleur; de mixkleur in
  de kopbalk.
- Landschap op tablet: meer faders naast elkaar.

Klaar als: op een iPhone en een Android-telefoon prettig bedienbaar met één hand, meters
(indien beschikbaar) zonder merkbare vertraging.

## Volgorde en omvang

| Fase | Afhankelijk van | Schatting |
|---|---|---|
| 3.0 Onderzoek | toegang tot de console, MyMon op Mac/iPad | 1–2 sessies aan de console |
| 3.1 Architectuur | niets | middel |
| 3.2 Desktop-app | 3.1 | groot |
| 3.3 Admin-UI | 3.1; cue/hernoemen na 3.0 | middel |
| 3.4 Monitor-app | faders los; meters/kleuren na 3.0 | middel |

3.0 en 3.1 kunnen tegelijk: het onderzoek vraagt de console, de architectuur niet. Echte faders
(3.4) en de groepseditor (3.3) hangen niet van het onderzoek af en kunnen ook vroeg.

## Besluiten nodig

1. **Desktop-app:** Electron (bridge draait er direct in, grootste app) of Tauri (kleiner, maar de
   bridge moet als los Node-programma mee)? Voorstel: Electron.
2. **Afhankelijkheden:** tot nu toe alleen `ws` in de bridge. Voor mDNS een kleine eigen
   implementatie (alleen bekendmaken en zoeken) of een bibliotheek? Voorstel: zelf, het is weinig.
3. **Admin ook in de browser** op `/admin` houden (handig vanaf een iPad aan FOH)? Voorstel: ja.
4. **Proefberichten op de console** (O3) op een vrije aux: akkoord om dat op Mon 16 te doen?
5. **Als cue niet via de console kan:** laten vallen, of doorzoeken (andere controllers,
   SoundGrid)?
6. **Hernoemen:** als de console het niet toestaat, is een alias in de bridge goed genoeg?

## Risico's

- Meters, kleuren, cue en hernoemen zitten mogelijk niet in het MyMon-protocol. Dan worden het
  bridge-functies (kleur, alias) of vallen ze af (cue, meters).
- Veel auxverbindingen tegelijk (snel wisselen) kan tegen een grens van de LV1 aanlopen (O4).
- Proefberichten naar de console kunnen onverwachte dingen doen; daarom alleen op een vrije aux,
  met capture en na akkoord.
- Electron maakt het project zwaarder om te bouwen en te ondertekenen (macOS notarisatie) voor
  een open-sourceproject.
