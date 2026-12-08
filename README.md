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

### Testen tegen de echte LV1

```bash
node src/cli.ts scan 192.168.8.214                  # zoekt de dynamische poort
node src/cli.ts connect 192.168.8.214 --aux 0       # zoekt de poort zelf als --port ontbreekt
```

In de prompt: `help`, `show`, `info`, `gain kick -6`, `on 3 off`, `pan 2 -20`, `master -3`,
`mute on`, `eq 2 gain 3`, `aux 1`, `sweep 1 -40 0 2` (fadersimulatie), `raw on`, `quit`.
De verbinding herstelt zichzelf na wegvallen of een poortwissel; `info` toont hoe vaak.
