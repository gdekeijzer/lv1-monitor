/**
 * Test-CLI voor de protocollaag tegen een echte LV1.
 *
 *   node src/cli.ts scan <LV1-IP>
 *   node src/cli.ts connect <LV1-IP> [--port N] [--aux 0] [--name "CLI test"] [--raw]
 *
 * In connect-modus is er een prompt; typ `help` voor de commando's.
 */
import readline from 'node:readline';
import { Lv1Client } from './protocol/lv1-client.ts';
import { findLv1Port } from './protocol/discover.ts';
import { formatOsc } from './protocol/osc.ts';
import { TRACK_TYPE_AUX, type ChannelRef } from './protocol/messages.ts';
import type { ChannelState } from './protocol/mix-state.ts';

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const VALUE_FLAGS = new Set(['--port', '--aux', '--name', '--from', '--to']);
const positional = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.has(argv[i - 1] ?? ''));
const [command, host] = positional;

const ts = () => new Date().toISOString().slice(11, 23);
const out = (line: string) => console.log(`${ts()} ${line}`);

function usage(): never {
  console.log(`Gebruik:
  node src/cli.ts scan <LV1-IP> [--from 49152] [--to 65535]
  node src/cli.ts connect <LV1-IP> [--port N] [--aux <index>] [--name <apparaatnaam>] [--raw]`);
  process.exit(1);
}

const HELP = `Commando's (kanaal = nummer 1–32, naam, of type:index zoals 2:0 voor Fx 1):
  show                     alle kanalen van deze aux
  info                     console, aux, master, EQ, verbinding
  auxes                    lijst van auxen
  aux <index>              wissel van aux (0 = eerste)
  gain <kanaal> <dB>       send-niveau (−144 = −∞, max +10)
  on <kanaal> on|off       send aan/uit
  pan <kanaal> <−45..45>   send-pan
  master <dB>              aux-master
  mute on|off              aux-master mute
  eq <band 1–4> freq|gain <waarde>
  sweep <kanaal> <van> <naar> <sec>   fadersimulatie op 100 Hz (test van de rem)
  raw on|off               alle berichten tonen (zonder ping/pong)
  quit`;

async function scan() {
  if (!host) usage();
  out(`zoek LV1 op ${host}…`);
  const t0 = performance.now();
  const port = await findLv1Port(host, { from: Number(opt('from') ?? 49152), to: Number(opt('to') ?? 65535) });
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  out(port ? `LV1 gevonden op poort ${port} (${secs} s)` : `geen LV1 gevonden (${secs} s)`);
}

const fmtDb = (db: number | undefined) => (db === undefined ? '?' : db <= -144 ? '-inf' : db.toFixed(1));

function channelLine(c: ChannelState): string {
  const id = c.type === 0 ? String(c.index + 1).padStart(5) : `${c.type}:${c.index}`.padStart(5);
  return `${id} ${c.name.padEnd(12)} ${fmtDb(c.gain).padStart(6)} dB  ${c.on ? 'aan' : 'uit'}  pan ${c.pan.toFixed(1)}`;
}

async function connect() {
  if (!host) usage();
  const port = opt('port') ? Number(opt('port')) : undefined;
  const client = new Lv1Client({
    host,
    port,
    auxIndex: Number(opt('aux') ?? 0),
    deviceName: opt('name') ?? 'LV1 Monitor CLI',
  });
  let raw = flag('raw');
  let reconnects = 0;
  let lastReady = 0;
  const started = Date.now();

  client.on('status', (s, d) => {
    if (s === 'reconnecting') reconnects++;
    out(`[status] ${s}${d ? ` (${d})` : ''}`);
  });
  client.on('log', (l) => out(`[log] ${l}`));
  client.on('port', (p) => out(`[poort] LV1 luistert op ${p}`));
  client.on('ready', (snap) => {
    lastReady = Date.now();
    out(`[ready] ${snap.version} · scene "${snap.sceneName}" · aux ${snap.aux?.index} "${snap.aux?.name}" (id ${snap.aux?.auxId}) · ${snap.channels.length} kanalen · master ${fmtDb(snap.master.db)} dB${snap.master.muted ? ' (mute)' : ''}`);
  });
  client.on('rx', (m) => raw && m.address !== '/ping' && m.address !== '/pong' && out(`<- ${formatOsc(m, 12)}`));
  client.on('tx', (m) => raw && out(`-> ${formatOsc(m, 12)}`));
  client.on('change', (changes, ev) => {
    if (raw) return;
    for (const c of changes) {
      if (c.what === 'send') out(`[send] ${channelLine(c.channel)}`);
      else if (c.what === 'master' && client.status === 'ready')
        out(`[master] ${fmtDb(client.state.master.db)} dB${client.state.master.muted ? ' (mute)' : ''}`);
      else if (c.what === 'eq' && client.status === 'ready' && ev.kind === 'eqBand')
        out(`[eq] band ${c.band} ${ev.param} = ${String(ev.value)}`);
    }
  });

  const findChannel = (spec: string | undefined): ChannelRef => {
    if (!spec) throw new Error('kanaal ontbreekt');
    const m = /^(\d+):(\d+)$/.exec(spec);
    if (m) return { type: Number(m[1]), index: Number(m[2]) };
    if (/^\d+$/.test(spec)) return { type: 0, index: Number(spec) - 1 };
    const byName = [...client.state.channels.values()].find((c) => c.name.toLowerCase() === spec.toLowerCase());
    if (!byName) throw new Error(`onbekend kanaal '${spec}'`);
    return byName;
  };
  const number = (s: string | undefined, what: string) => {
    const n = s === '-inf' ? -144 : Number(s);
    if (s === undefined || Number.isNaN(n)) throw new Error(`${what} ontbreekt of is geen getal`);
    return n;
  };
  const onOff = (s: string | undefined) => {
    if (s === 'on' || s === 'aan') return true;
    if (s === 'off' || s === 'uit') return false;
    throw new Error('verwacht on of off');
  };
  const sent = (ok: boolean) => !ok && out('niet verstuurd: geen verbinding');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'lv1> ' });
  const run = async (line: string) => {
    const [cmd, ...a] = line.trim().split(/\s+/);
    switch (cmd) {
      case '':
      case undefined:
        return;
      case 'help':
        console.log(HELP);
        return;
      case 'show':
        for (const c of client.state.channels.values()) console.log(channelLine(c));
        return;
      case 'info': {
        const s = client.state;
        const up = (ms: number) => `${Math.round(ms / 1000)} s`;
        console.log(`verbinding: ${client.status} op ${host}:${client.currentPort ?? '?'}, ${reconnects}× herverbonden, actief ${up(Date.now() - started)}${lastReady ? `, laatste ready ${up(Date.now() - lastReady)} geleden` : ''}`);
        console.log(`console:    ${s.version ?? '?'} · sessie ${s.sessionId ?? '?'} · scene "${s.sceneName ?? ''}"`);
        console.log(`aux:        index ${s.auxIndex} · id ${s.auxId} · "${s.auxName ?? ''}"`);
        console.log(`master:     ${fmtDb(s.master.db)} dB${s.master.muted ? ' (mute)' : ''}`);
        for (const [b, e] of [...s.eq].sort((x, y) => x[0] - y[0]))
          console.log(`eq band ${b}:  ${e.freq ?? '?'} Hz  ${e.gain ?? '?'} dB  Q ${e.q ?? '?'}  ${e.on ? 'aan' : 'uit'}`);
        return;
      }
      case 'auxes':
        for (const t of client.state.tracks.filter((t) => t.type === TRACK_TYPE_AUX))
          console.log(`${String(t.index).padStart(3)}  ${t.name}${t.index === client.state.auxIndex ? '  ← gekozen' : ''}`);
        return;
      case 'aux':
        client.selectAux(number(a[0], 'aux-index'));
        return;
      case 'gain':
        sent(client.setSendGain(findChannel(a[0]), number(a[1], 'dB')));
        return;
      case 'on':
        sent(client.setSendOn(findChannel(a[0]), onOff(a[1])));
        return;
      case 'pan':
        sent(client.setSendPan(findChannel(a[0]), number(a[1], 'pan')));
        return;
      case 'master':
        sent(client.setMasterGain(number(a[0], 'dB')));
        return;
      case 'mute':
        sent(client.setMasterMute(onOff(a[0])));
        return;
      case 'eq': {
        const band = number(a[0], 'band');
        const v = number(a[2], 'waarde');
        if (a[1] === 'freq') sent(client.setEqFreq(band, v));
        else if (a[1] === 'gain') sent(client.setEqGain(band, v));
        else throw new Error('verwacht freq of gain');
        return;
      }
      case 'sweep': {
        const ch = findChannel(a[0]);
        const from = number(a[1], 'van');
        const to = number(a[2], 'naar');
        const secs = number(a[3], 'seconden');
        let txCount = 0;
        const count = (m: { address: string }) => m.address === '/Set/Aux/Send/Gain' && txCount++;
        client.on('tx', count);
        const steps = Math.max(1, Math.round(secs * 100));
        for (let i = 0; i <= steps; i++) {
          client.setSendGain(ch, from + ((to - from) * i) / steps);
          await new Promise((r) => setTimeout(r, 10));
        }
        await new Promise((r) => setTimeout(r, 100));
        client.off('tx', count);
        out(`sweep klaar: ${steps + 1} faderstanden, ${txCount} berichten naar de LV1 (${(txCount / secs).toFixed(1)}/s)`);
        return;
      }
      case 'raw':
        raw = onOff(a[0]);
        return;
      case 'quit':
      case 'exit':
        return;
      default:
        out(`onbekend commando '${cmd}', typ help`);
    }
  };

  out(`verbinden met ${host}${port ? `:${port}` : ' (poort zoeken)'}… typ help voor commando's`);
  client.start().catch(() => {});
  rl.prompt();
  let inputClosed = false;
  rl.once('close', () => (inputClosed = true));
  // Regels één voor één afhandelen (sweep duurt even), ook als stdin uit een pipe komt.
  for await (const line of rl) {
    try {
      await run(line);
    } catch (err) {
      out(`fout: ${(err as Error).message}`);
    }
    if (line.trim() === 'quit' || line.trim() === 'exit') break;
    if (!inputClosed) rl.prompt();
  }
  rl.close();
  client.flush();
  await new Promise((r) => setTimeout(r, 200)); // laatste waarde en terugmelding afwachten
  client.close();
  process.exit(0);
}

if (command === 'scan') await scan();
else if (command === 'connect') await connect();
else usage();
