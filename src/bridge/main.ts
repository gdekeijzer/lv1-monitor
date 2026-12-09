/**
 * Bridge-daemon.
 *
 *   node src/bridge/main.ts --lv1 192.168.8.214 [--lv1-port N] [--listen 8080] [--data ./data]
 *                           [--primary-aux 0] [--rate 25]
 *
 * Zonder --lv1-port zoekt de bridge de poort zelf. WebSocket op ws://<host>:<listen>/ws,
 * gezondheid op http://<host>:<listen>/health.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuxPool } from './aux-pool.ts';
import { BridgeServer } from './server.ts';
import { GroupStore } from './group-store.ts';
import { DeviceStore } from './device-store.ts';
import { ShowStore } from './show-store.ts';
import { ProfileStore } from './profile-store.ts';
import { ensureTls, localIdentity, type TlsMaterial } from './tls.ts';

const argv = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const lv1 = opt('lv1');
if (!lv1 || argv.includes('--help')) {
  console.log('Gebruik: node src/bridge/main.ts --lv1 <LV1-IP> [--lv1-port N] [--listen 8080] [--data ./data] [--primary-aux 0] [--rate 25] [--web web/dist] [--engineer-pin <pin>] [--https-port 8443] [--tls-host naam,naam] [--no-https]');
  process.exit(lv1 ? 0 : 1);
}

const ts = () => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
};
const log = (line: string) => console.log(`${ts()} ${line}`);
const dataDir = opt('data', './data')!;

/** Vaste apparaat-UUID per aux, afgeleid van de LV1-host, zodat de LV1 ons na een herstart herkent. */
const deviceIdFor = (aux: number) => {
  const h = createHash('sha1').update(`lv1-monitor-bridge|${lv1}|${aux}`).digest('hex').toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

const lv1Port = opt('lv1-port');
const engineerPin = opt('engineer-pin') ?? process.env.LV1_ENGINEER_PIN;
const defaultWeb = fileURLToPath(new URL('../../web/dist', import.meta.url));
const webRoot = opt('web', existsSync(defaultWeb) ? defaultWeb : undefined);
// HTTPS met een eigen CA (data/tls). Lukt dat niet (geen openssl), dan alleen HTTP.
let tls: TlsMaterial | undefined;
if (!argv.includes('--no-https')) {
  try {
    const extra = (opt('tls-host') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    tls = ensureTls(join(dataDir, 'tls'), localIdentity(extra), log);
  } catch (err) {
    log(`let op: HTTPS uit, certificaat maken mislukt (${(err as Error).message.split('\n')[0]})`);
  }
}

const pool = new AuxPool({
  client: { host: lv1, port: lv1Port ? Number(lv1Port) : undefined, rateHz: Number(opt('rate', '25')) },
  primaryAux: Number(opt('primary-aux', '0')),
  deviceName: 'LV1 Monitor',
  deviceIdFor,
});
const server = new BridgeServer({
  pool,
  store: new GroupStore(join(dataDir, 'groups.json')),
  devices: new DeviceStore(join(dataDir, 'devices.json')),
  shows: new ShowStore(join(dataDir, 'shows.json')),
  profiles: new ProfileStore(join(dataDir, 'profiles.json')),
  port: Number(opt('listen', '8080')),
  webRoot,
  engineerPin,
  tls,
  httpsPort: Number(opt('https-port', '8443')),
  log,
});

pool.on('status', (aux, s, d) => log(`[aux ${aux}] ${s}${d ? ` (${d})` : ''}`));
pool.on('ready', (aux, snap) =>
  log(`[aux ${aux}] klaar: ${snap.version} · "${snap.aux?.name}" · ${snap.channels.length} kanalen · scene "${snap.sceneName}"`),
);

let port: number;
try {
  port = await server.listen();
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(
      `Poort ${opt('listen', '8080')} of ${opt('https-port', '8443')} is al in gebruik (draait er nog een bridge?). Stop die eerst, of kies --listen / --https-port.`,
    );
    process.exit(1);
  }
  throw err;
}
log(`bridge luistert op :${port} (ws /ws, /health${webRoot ? ', app /' : ', geen app: draai npm run web:build'}) · LV1 ${lv1}${lv1Port ? `:${lv1Port}` : ' (poort zoeken)'}`);
if (server.httpsPort) log(`https op :${server.httpsPort} · telefoons instellen: http://${tls!.ips.find((ip) => ip !== '127.0.0.1') ?? 'localhost'}:${port}/setup`);
if (!engineerPin) log('let op: geen --engineer-pin (of LV1_ENGINEER_PIN); iedereen mag groepen beheren');
pool.start();

let stopping = false;
const stop = async (sig: string) => {
  if (stopping) return;
  stopping = true;
  log(`${sig}: afsluiten`);
  pool.close();
  await server.close();
  process.exit(0);
};
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
