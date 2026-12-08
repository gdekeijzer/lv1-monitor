import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GroupMover, offsetLimits, type GroupDef } from '../src/bridge/groups.ts';
import { channelKey, type ChannelRef } from '../src/protocol/messages.ts';
import { sleep } from './fake-lv1.ts';

function rig(gains: Record<string, number>, idleMs = 50) {
  const g = new Map(Object.entries(gains));
  const sets: [string, number][] = [];
  const mover = new GroupMover({
    getGain: (ch) => g.get(channelKey(ch)),
    setGain: (ch, db) => {
      g.set(channelKey(ch), db);
      sets.push([channelKey(ch), db]);
    },
    idleMs,
  });
  return { g, sets, mover };
}

const ch = (index: number): ChannelRef => ({ type: 0, index });
const drums: GroupDef = { id: 'drums', name: 'Drums', members: [ch(0), ch(1), ch(2)] };

test('grenzen: plafond door het hoogste kanaal, bodem door het laagste', () => {
  assert.deepEqual(offsetLimits([-10, 0, 4]), { min: -134, max: 6 });
  assert.deepEqual(offsetLimits([-144, -20]), { min: -124, max: 30 }); // −∞ telt niet mee
  assert.deepEqual(offsetLimits([-144]), { min: 0, max: 0 });
  assert.deepEqual(offsetLimits([]), { min: 0, max: 0 });
});

test('beweging verschuift alle kanalen evenveel dB, balans blijft gelijk', (t) => {
  const { g, mover } = rig({ '0:0': -10, '0:1': -4, '0:2': -20 });
  t.after(() => mover.dispose());
  assert.equal(mover.move(drums, -3), -3);
  assert.deepEqual([...g.values()], [-13, -7, -23]);
  assert.equal(mover.move(drums, 2), 2);
  assert.deepEqual([...g.values()], [-8, -2, -18]);
});

test('groep stopt zodra één kanaal +10 haalt', (t) => {
  const { g, mover } = rig({ '0:0': -10, '0:1': 6, '0:2': -20 });
  t.after(() => mover.dispose());
  assert.equal(mover.move(drums, 9), 4);
  assert.deepEqual([...g.values()], [-6, 10, -16]);
  assert.equal(mover.position('drums'), 4);
});

test('groep stopt zodra het laagste kanaal −∞ haalt; −∞-kanalen blijven staan', (t) => {
  const { g, sets, mover } = rig({ '0:0': -144, '0:1': -30, '0:2': -100 });
  t.after(() => mover.dispose());
  assert.equal(mover.move(drums, -200), -44);
  assert.deepEqual([...g.values()], [-144, -74, -144]);
  assert.ok(!sets.some(([k]) => k === '0:0'), 'kanaal op −∞ wordt niet aangestuurd');
});

test('nieuw gebaar legt de standen opnieuw vast (wijziging van buitenaf telt mee)', async (t) => {
  const { g, mover } = rig({ '0:0': -10, '0:1': -10, '0:2': -10 }, 20);
  t.after(() => mover.dispose());
  mover.move(drums, -5);
  mover.end('drums');
  g.set('0:1', 0); // engineer zet een kanaal op de console
  mover.move(drums, -3); // +2 t.o.v. positie −5
  assert.deepEqual([...g.values()], [-13, 2, -13]);
  // gebaar loopt af na idle
  await sleep(40);
  g.set('0:0', -30);
  mover.move(drums, -4);
  assert.equal(g.get('0:0'), -31);
});

test('ongewijzigde positie stuurt niets', (t) => {
  const { sets, mover } = rig({ '0:0': 10, '0:1': 0, '0:2': 0 });
  t.after(() => mover.dispose());
  mover.move(drums, 5); // geblokkeerd door plafond
  assert.equal(sets.length, 0);
});
