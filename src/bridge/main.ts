/**
 * Bridge-daemon vanaf de opdrachtregel. Hetzelfde als "Bridge hier starten" in de desktop-app.
 *
 *   node src/bridge/main.ts --lv1 192.168.8.214 [--engineer-pin 1234]
 *
 * Zie --help voor alle opties.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BridgeService } from './service.ts';
import { timestamp } from './log-buffer.ts';

const argv = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const HELP = `Usage: node src/bridge/main.ts --lv1 <LV1-IP> [options]

  --lv1-port N          fixed LV1 port (otherwise the bridge finds it)
  --listen 8080         HTTP port (app at /, admin at /admin)
  --https-port 8443     HTTPS port; --no-https to turn it off
  --tls-host a,b        extra names in the certificate
  --engineer-pin 1234   PIN for the admin (or LV1_ENGINEER_PIN)
  --data ./data         folder for groups, shows, profiles, certificates
  --name "FOH-bridge"   name on the network; --no-mdns to not announce it
  --primary-aux 0       aux that always stays connected
  --rate 25             messages per second per parameter to the LV1
  --web web/dist        folder with the built apps`;

const lv1 = opt('lv1');
if (!lv1 || argv.includes('--help')) {
  console.log(HELP);
  process.exit(lv1 ? 0 : 1);
}

const defaultWeb = fileURLToPath(new URL('../../web/dist', import.meta.url));
const service = new BridgeService({
  lv1,
  lv1Port: opt('lv1-port') ? Number(opt('lv1-port')) : undefined,
  httpPort: Number(opt('listen', '8080')),
  httpsPort: argv.includes('--no-https') ? false : Number(opt('https-port', '8443')),
  tlsHosts: (opt('tls-host') ?? '').split(',').map((x) => x.trim()).filter(Boolean),
  dataDir: opt('data', './data')!,
  engineerPin: opt('engineer-pin') ?? process.env.LV1_ENGINEER_PIN,
  primaryAux: Number(opt('primary-aux', '0')),
  rateHz: Number(opt('rate', '25')),
  webRoot: opt('web', existsSync(defaultWeb) ? defaultWeb : undefined),
  advertise: argv.includes('--no-mdns') ? false : opt('name'),
});
service.on('log', (e) => console.log(`${timestamp(e.time)} ${e.line}`));

try {
  await service.start();
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(
      `Port ${opt('listen', '8080')} or ${opt('https-port', '8443')} is already in use (is another bridge running?). Stop it first, or choose --listen / --https-port.`,
    );
    process.exit(1);
  }
  throw err;
}

let stopping = false;
const stop = async (sig: string) => {
  if (stopping) return;
  stopping = true;
  service.log(`${sig}: shutting down`);
  await service.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
// Gestart door de macOS-app: stoppen zodra die wegvalt (stdin gaat dan dicht).
if (process.env.LV1_EXIT_WITH_PARENT) {
  process.stdin.on('end', () => void stop('app closed'));
  process.stdin.resume();
}
