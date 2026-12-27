import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { AuxPool } from '../src/bridge/aux-pool.ts';
import { BridgeServer } from '../src/bridge/server.ts';
import { GroupStore } from '../src/bridge/group-store.ts';
import { ensureTls, mobileconfig } from '../src/bridge/tls.ts';
import { FakeLv1 } from './fake-lv1.ts';

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const want = { names: ['localhost', 'bridge.local'], ips: ['127.0.0.1', '192.168.8.50'] };

test('TLS: CA en servercertificaat maken, hergebruiken en beperken', { skip: !hasOpenssl && 'geen openssl' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'lv1-tls-'));
  const logs: string[] = [];
  const a = ensureTls(dir, want, (l) => logs.push(l));
  assert.deepEqual([a.names, a.ips], [want.names, want.ips]);
  // Later een publieke naam of publiek IP: valt buiten de naambeperking van de CA, overgeslagen.
  const pub = ensureTls(dir, { names: [...want.names, 'example.com'], ips: [...want.ips, '8.8.8.8'] }, (l) => logs.push(l));
  assert.deepEqual([pub.names, pub.ips], [want.names, want.ips]);
  assert.ok(logs.some((l) => l.includes('example.com, 8.8.8.8')));

  const b = ensureTls(dir, want);
  assert.deepEqual(b.cert, a.cert, 'zelfde adressen: certificaat hergebruiken');
  const c = ensureTls(dir, { ...want, ips: [...want.ips, '10.1.2.3'] });
  assert.notDeepEqual(c.cert, a.cert, 'nieuw adres: nieuw servercertificaat');
  assert.deepEqual(c.caDer, a.caDer, 'CA blijft hetzelfde');

  // De CA kan geen certificaat voor een echte website uitgeven.
  writeFileSync(join(dir, 'evil.ext'), 'subjectAltName = DNS:www.example.com\nextendedKeyUsage = serverAuth\n');
  const o = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  o(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'evil.key', '-out', 'evil.csr', '-subj', '/CN=www.example.com']);
  o(['x509', '-req', '-in', 'evil.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'evil.crt', '-extfile', 'evil.ext']);
  assert.throws(() => o(['verify', '-CAfile', 'ca.crt', 'evil.crt']));
  assert.doesNotThrow(() => o(['verify', '-CAfile', 'ca.crt', 'server.crt']));

  const profile = mobileconfig(a);
  assert.match(profile, /com\.apple\.security\.root/);
  assert.ok(profile.includes(a.caDer.toString('base64').slice(0, 64)));
});

test('TLS: bridge serveert HTTPS, wss en de installatiepagina', { skip: !hasOpenssl && 'geen openssl' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lv1-tls-'));
  const tls = ensureTls(dir, { names: ['localhost'], ips: ['127.0.0.1'] });
  const fake = new FakeLv1();
  const lv1Port = await fake.listen();
  const pool = new AuxPool({ client: { host: '127.0.0.1', port: lv1Port, discover: false, reconnectMinMs: 50, pingIntervalMs: 100 } });
  const server = new BridgeServer({ pool, store: new GroupStore(), host: '127.0.0.1', port: 0, httpsPort: 0, tls });
  const port = await server.listen();
  pool.start();
  t.after(async () => {
    pool.close();
    await server.close();
    await fake.close();
  });
  const hp = server.httpsPort!;
  assert.ok(hp > 0);
  const ca = readFileSync(join(dir, 'ca.crt'));

  const get = (path: string, opts: https.RequestOptions = { ca }) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      https
        .get({ host: '127.0.0.1', port: hp, path, ...opts }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject);
    });
  const health = await get('/health');
  assert.ok([200, 503].includes(health.status), `status ${health.status}: ${health.body.slice(0, 80)}`);
  await assert.rejects(get('/health', {}), /self[- ]signed|unable to get local issuer|certificate/i);

  const setup = await get('/setup');
  assert.match(setup.body, /already viewing this page over HTTPS/);
  const plain = await fetch(`http://127.0.0.1:${port}/setup`).then((r) => r.text());
  assert.ok(plain.includes(`https://127.0.0.1:${hp}/`));
  const der = Buffer.from(await fetch(`http://127.0.0.1:${port}/lv1-monitor-ca.crt`).then((r) => r.bytes()));
  assert.deepEqual(der, tls.caDer);

  // WebSocket via wss, met de CA vertrouwd.
  const ws = new WebSocket(`wss://127.0.0.1:${hp}/ws`, { ca });
  const hello = await new Promise<{ type: string; httpsPort?: number }>((resolve, reject) => {
    ws.once('message', (d) => resolve(JSON.parse(d.toString())));
    ws.once('error', reject);
  });
  assert.deepEqual([hello.type, hello.httpsPort], ['hello', hp]);
  ws.terminate();
});
