# Plan iteratie 5: monitor-app opnieuw ingedeeld, met handigheidjes

Mockups: claude.ai-artifact "LV1 Monitor-app (telefoon) — nieuwe opzet" (2026-12-20).
Besloten: alle handigheidjes uit de mockups en de lijst gaan mee.

## Doel
De muzikant ziet zijn groepen als faders naast elkaar, met de master vast rechts. Tik op een
groep: de losse kanalen van die groep, met de groepsfader ernaast. Daarbij hulp om niets per
ongeluk te verschuiven (slot, ongedaan maken) en om snel en precies te regelen (fijn regelen,
IK-kanaal, DIM).

## Besluiten (voorstel; aanpassen waar nodig)
- **Indeling.** Tabbalk onderin: Groepen, Kanalen, EQ, Slot. Groepen = IK-kanaal + groepsfaders
  (horizontaal scrollen) + master vast rechts. Groep open = groepsfader + leden. Kanalen = alle
  kanalen met "Alleen ON" (standaard aan) en sprongknoppen per groep. Liggend: alles in beeld,
  bediening aan de zijkant. Geen mixkeuze: de telefoon zit vast aan zijn aux.
- **IK-kanaal.** Een of meer vastgepinde kanalen per telefoon. Bewaard in de bridge bij het
  apparaat (`data/devices.json`, veld `pinned: ChannelRef[]`), zodat het een herstart of nieuwe
  telefoon-cache overleeft. Alleen de telefoon zelf en de engineer passen het aan.
- **Fijn regelen.** Tik op een kanaalnaam: sheet met −1, −0,5, +0,5, +1 dB, pan, ON, "Terug naar
  <vorige>" en "Op Groepen-scherm" (pinnen). Vervangt het huidige pan-venster.
- **Ongedaan maken.** Per telefoon, in de app zelf (niet in de bridge): de laatste 20 eigen
  wijzigingen. Eén gebaar (fader loslaten, groepsbeweging tot endGroup, knop) = één stap. Een stap
  terugzetten gebeurt alleen als de waarde nog is wat de telefoon zelf zette; heeft de engineer of
  iemand anders hem intussen veranderd, dan slaat de app die stap over en meldt dat.
- **Slot.** Per telefoon, in de app (localStorage). Vergrendeld: faders, pan, ON en EQ reageren
  niet; DIM wel. Ontgrendelen: Slot 1 s vasthouden. Blijft na herladen staan.
- **DIM.** Mix tijdelijk −20 dB. In de bridge per aux (alle apparaten op die aux zien het, en het
  overleeft een herladen): de bridge onthoudt de masterstand van voor DIM en zet die terug bij
  DIM uit. Schuift iemand tijdens DIM aan de master, dan eindigt DIM en geldt de nieuwe stand.
  Master op of onder −144 + 20: DIM zet op −∞ en terug naar de oude stand.
- **Groep-ON.** Toets op de groepsstrook. Uit: de bridge onthoudt welke leden aan stonden en zet
  ze uit. Aan: alleen die leden weer aan (niet de kanalen die al uit stonden). Is er niets
  onthouden (bijv. na herstart), dan gaan alle leden aan. Toets brandt als minstens één lid aan
  staat. Het onthouden staat in de bridge per aux en groep.
- **Scherm aan.** Screen Wake Lock API zolang de app open en zichtbaar is. Werkt alleen over HTTPS
  (dus via 8443 met het eigen certificaat; iOS 16.4+, Android Chrome). Over HTTP: een melding
  "Zet het scherm-slot van je telefoon zelf uit" en een link naar /setup.
- **Klik bij 0 dB.** De fader blijft even hangen bij 0 dB (en bij groepsoffset ±0): binnen ±0,4 dB
  snapt hij, wie verder schuift komt los. Android trilt kort (Vibration API); iOS kan dat niet
  vanuit een webapp, daar alleen het hangen.
- **Verzoek aan de engineer.** Knop "Vraag de engineer" met snelle keuzes ("Meer mezelf",
  "Meer <groep>", "Minder <groep>", "Kom even kijken") en vrije tekst (max. 80 tekens). De bridge
  stuurt het naar alle engineers (admin in de browser en de Mac-app), met apparaatnaam en mix;
  niet bewaard, max. 1 verzoek per 10 s per telefoon. De engineer kan "gezien" tikken; de
  telefoon ziet dat.
- **Signaallampje.** Wacht op onderzoek 3.0 (O2, `/Notify/Meters`). Ruimte in de strook houden.

## Stappen

| Stap | Wat | Waar | Klaar als |
|---|---|---|---|
| 5.1 | Strook-onderdeel: naamveld, toets, fader met schaal, venster; staand en liggend | web/src/mixer.tsx, fader.tsx, style.css | Groepen-, groep- en kanalenscherm gebruiken dezelfde strook |
| 5.2 | Nieuwe indeling: tabbalk, Groepen met master vast, Groep open, Kanalen met Alleen ON en sprongknoppen, liggend | web/src/monitor.tsx | Mockups 1–3 en 6 werken tegen de nep-LV1 |
| 5.3 | Fijn regelen (sheet) en klik bij 0 dB | monitor.tsx, fader.tsx | ±-knoppen, pan, ON en terugzetten werken; snap getest |
| 5.4 | Ongedaan maken en slot | web/src/store.ts (geschiedenis), monitor.tsx | Test: stap overslaan als een ander de waarde veranderde |
| 5.5 | Bridge: DIM, groep-ON, IK-kanaal | api.ts, server.ts, device-store.ts, nieuwe aux-state | Unit-tests in test/bridge.test.ts tegen de nep-LV1 |
| 5.6 | Verzoek aan de engineer | api.ts, server.ts; admin.tsx en Mac-app tonen het | Verzoek komt binnen in admin en Mac-app; limiet getest |
| 5.7 | Scherm aan (Wake Lock) en HTTP-melding | monitor.tsx | Op een echte iPhone en Android getest via HTTPS |
| 5.8 | Mac-app: DIM, groep-ON en verzoeken ook daar | macos/Sources | Zelfde gedrag als de web-admin |
| 5.9 | Op de console: DIM, groep-ON en een uur spelen met twee telefoons | — | Met toestemming, op Mon 16 |

Stand 2026-12-20: 5.1–5.8 gebouwd en alleen tegen de nep-LV1 getest (91 tests). Nog open:
5.7 op een echte iPhone/Android via HTTPS, en 5.9 op de console. Afwijkingen van het plan: de
groepsknoppen bij Kanalen filteren in plaats van te springen; DIM, groep-UIT en open verzoeken
leven alleen in het geheugen van de bridge (weg na herstart), het IK-kanaal staat in devices.json.

## Nieuwe berichten (api.ts)
Client → bridge:
- `setDim { aux, on }`
- `setGroupOn { aux, id, on }`
- `pinChannel { ch, pinned }` (eigen apparaat; engineer ook met `device`)
- `requestEngineer { text, kind }`
- `ackRequest { id }` (engineer)

Bridge → client:
- `dim { aux, on, restore }`
- `groupOn { aux, id, on }` (of als veld in `groups`)
- `pinned { channels }` (in `role`/identify-antwoord)
- `request { id, device, name, aux, text, at }` (aan engineers)
- `requestAck { id }` (aan de telefoon)

## Risico's
- Groep-ON en DIM zijn nog niet op de echte console getest; ON zetten is wel bewezen, het
  terugzetten van een onthouden stand niet.
- Wake Lock vraagt HTTPS: telefoons die via HTTP op 8080 werken, krijgen het niet.
- Ongedaan maken naast andere bedieners (engineer, tweede telefoon) kan verrassen; daarom
  alleen terugzetten als de waarde nog die van de telefoon zelf is.
- De mockups gebruiken ~80 pt brede stroken; op kleine telefoons (SE, 320–375 pt) passen er
  minder naast elkaar. Te testen.
