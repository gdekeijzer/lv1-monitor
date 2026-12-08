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

### Daemon

```bash
node src/bridge/main.ts --lv1 192.168.8.214            # poort zoekt hij zelf
```

Opties: `--lv1-port N`, `--listen 8080`, `--data ./data` (groepen), `--primary-aux 0`, `--rate 25`.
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

De bridge stuurt `hello`, `console`, `state`, `status`, `send`, `channels`, `master`, `eq`,
`groups`, `group`, en `ack`/`error` als het verzoek een `req` had. Je eigen wijzigingen krijg
je 500 ms niet als terugmelding, zodat een fader onder je vinger niet terugspringt.

### Testen tegen de echte LV1

```bash
node src/cli.ts scan 192.168.8.214                  # zoekt de dynamische poort
node src/cli.ts connect 192.168.8.214 --aux 0       # zoekt de poort zelf als --port ontbreekt
```

In de prompt: `help`, `show`, `info`, `gain kick -6`, `on 3 off`, `pan 2 -20`, `master -3`,
`mute on`, `eq 2 gain 3`, `aux 1`, `sweep 1 -40 0 2` (fadersimulatie), `raw on`, `quit`.
De verbinding herstelt zichzelf na wegvallen of een poortwissel; `info` toont hoe vaak.
