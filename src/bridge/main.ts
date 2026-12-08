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
import { join } from 'node:path';
import { AuxPool } from './aux-pool.ts';
import { BridgeServer } from './server.ts';
import { GroupStore } from './group-store.ts';

const argv = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const lv1 = opt('lv1');
if (!lv1 || argv.includes('--help')) {
  console.log('Gebruik: node src/bridge/main.ts --lv1 <LV1-IP> [--lv1-port N] [--listen 8080] [--data ./data] [--primary-aux 0] [--rate 25]');
  process.exit(lv1 ? 0 : 1);
}

const ts = () => new Date().toISOString().replace('T', ' ').slice(0, 23);
const log = (line: string) => console.log(`${ts()} ${line}`);
const dataDir = opt('data', './data')!;

/** Vaste apparaat-UUID per aux, afgeleid van de LV1-host, zodat de LV1 ons na een herstart herkent. */
const deviceIdFor = (aux: number) => {
  const h = createHash('sha1').update(`lv1-monitor-bridge|${lv1}|${aux}`).digest('hex').toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

const lv1Port = opt('lv1-port');
const pool = new AuxPool({
  client: { host: lv1, port: lv1Port ? Number(lv1Port) : undefined, rateHz: Number(opt('rate', '25')) },
  primaryAux: Number(opt('primary-aux', '0')),
  deviceName: 'LV1 Monitor',
  deviceIdFor,
});
const server = new BridgeServer({
  pool,
  store: new GroupStore(join(dataDir, 'groups.json')),
  port: Number(opt('listen', '8080')),
  log,
});

pool.on('status', (aux, s, d) => log(`[aux ${aux}] ${s}${d ? ` (${d})` : ''}`));
pool.on('ready', (aux, snap) =>
  log(`[aux ${aux}] klaar: ${snap.version} · "${snap.aux?.name}" · ${snap.channels.length} kanalen · scene "${snap.sceneName}"`),
);

const port = await server.listen();
log(`bridge luistert op :${port} (ws /ws, /health) · LV1 ${lv1}${lv1Port ? `:${lv1Port}` : ' (poort zoeken)'}`);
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
