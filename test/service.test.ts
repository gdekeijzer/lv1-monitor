import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeService } from '../src/bridge/service.ts';
import { LogBuffer } from '../src/bridge/log-buffer.ts';
import { FakeLv1, sleep } from './fake-lv1.ts';

test('logbuffer: niveau, maximum en live', () => {
  const b = new LogBuffer(3);
  const seen: string[] = [];
  b.on('entry', (e) => seen.push(e.level));
  b.add('[aux 0] ready');
  b.add('warning: no PIN');
  b.add('creating the certificate failed');
  b.add('vierde');
  assert.deepEqual(seen, ['info', 'warn', 'error', 'info']);
  assert.deepEqual(b.recent().map((e) => e.line), ['warning: no PIN', 'creating the certificate failed', 'vierde']);
  assert.equal(b.recent(1)[0]!.seq, 4);
});

test('service: starten, status met LV1, stoppen en opnieuw starten', async (t) => {
  const fake = new FakeLv1();
  const lv1Port = await fake.listen();
  t.after(() => fake.close());
  const svc = new BridgeService({
    lv1: '127.0.0.1',
    lv1Port,
    httpPort: 0,
    httpsPort: false,
    dataDir: mkdtempSync(join(tmpdir(), 'lv1-svc-')),
    advertise: false,
    engineerPin: '1234',
  });
  const st = await svc.start();
  assert.equal(st.running, true);
  assert.ok(st.httpPort! > 0);
  assert.equal(st.pinRequired, true);
  for (let i = 0; i < 50 && svc.status().detail?.lv1.status !== 'ready'; i++) await sleep(20);
  assert.equal(svc.status().detail!.lv1.status, 'ready');
  const health = await (await fetch(`http://127.0.0.1:${st.httpPort}/health`)).json();
  assert.equal(health.ok, true);
  assert.ok(svc.logs.recent().some((e) => e.line.includes('bridge listening')));
  await svc.stop();
  assert.equal(svc.status().running, false);
  await assert.rejects(fetch(`http://127.0.0.1:${st.httpPort}/health`));
  const again = await svc.start();
  assert.equal(again.running, true);
  await svc.stop();
});
