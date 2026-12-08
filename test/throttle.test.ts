import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeyedThrottle } from '../src/protocol/throttle.ts';
import { sleep } from './fake-lv1.ts';

test('eerste waarde direct, tussenwaarden samengevoegd, eindwaarde altijd', async () => {
  const out: [string, number][] = [];
  const th = new KeyedThrottle<number>(25, (k, v) => out.push([k, v]));
  const start = performance.now();
  // 1 seconde lang elke ms een nieuwe faderstand
  for (let i = 0; performance.now() - start < 1000; i++) {
    th.push('a', i);
    await sleep(1);
  }
  th.push('a', -1); // loslaten
  await sleep(60);
  assert.ok(out.length >= 20 && out.length <= 28, `${out.length} berichten in ~1 s`);
  assert.deepEqual(out.at(-1), ['a', -1]);
  assert.equal(th.pendingCount, 0);
});

test('sleutels remmen los van elkaar', () => {
  const out: string[] = [];
  const th = new KeyedThrottle<number>(25, (k) => out.push(k));
  th.push('a', 1);
  th.push('b', 1);
  th.push('a', 2);
  assert.deepEqual(out, ['a', 'b']);
  th.flush();
  assert.deepEqual(out, ['a', 'b', 'a']);
});

test('clear gooit wachtende waarden weg', async () => {
  const out: number[] = [];
  const th = new KeyedThrottle<number>(25, (_k, v) => out.push(v));
  th.push('a', 1);
  th.push('a', 2);
  th.clear();
  await sleep(60);
  assert.deepEqual(out, [1]);
});
