import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLv1 } from '../src/protocol/messages.ts';
import { MixState } from '../src/protocol/mix-state.ts';
import { mainStream } from './helpers.ts';

/** Speelt de LV1-kant van een capture af in een MixState, met aux-keuzes van de client. */
function replay(file: string): MixState {
  const s = new MixState();
  for (const m of mainStream(file).messages) {
    if (m.dir === 'toLv1') {
      // Zoals de client: bij /Set/AuxId opnieuw beginnen (een herhaling van dezelfde aux telt niet).
      const id = m.msg.args[0] as number;
      if (m.msg.address === '/Set/AuxId' && id !== s.auxId) s.selectAux(id, s.tracks[id]!.index);
      continue;
    }
    s.apply(parseLv1(m.msg));
  }
  return s;
}

test('beginstand na de handshake (01-handshake)', () => {
  const snap = replay('01-handshake.pcap').snapshot();
  assert.equal(snap.version, 'v.17.6.26.456');
  assert.equal(snap.sceneName, 'No Scene');
  assert.deepEqual(snap.aux, { auxId: 8, index: 0, name: 'BASS' });
  assert.deepEqual(snap.master, { db: 0.7, muted: false });
  assert.deepEqual(Object.keys(snap.eq), ['1', '2', '3', '4']);
  assert.deepEqual(snap.eq[2], { q: 569.6, freq: 351, gain: 0, on: true });
  assert.equal(snap.channels.length, 48);
  const kick = snap.channels[0]!;
  assert.deepEqual(kick, { type: 0, index: 0, name: 'KICK', gain: -0.2, pan: 0, on: true });
  // Kanalen 10+ staan in deze sessie uit.
  assert.equal(snap.channels[10]!.on, false);
});

test('gain-terugmeldingen werken de stand bij (14c-link-fader)', () => {
  const s = new MixState();
  s.selectAux(8, 0);
  const st = mainStream('14c-link-fader.pcap');
  const last = new Map<string, number>();
  for (const m of st.messages) {
    if (m.dir !== 'fromLv1') continue;
    const ev = parseLv1(m.msg);
    if (ev.kind === 'sendGain' && ev.auxId === 8) last.set(`${ev.ch.type}:${ev.ch.index}`, ev.db);
    s.apply(ev);
  }
  assert.ok(last.size > 0, 'notificaties voor aux 8');
  for (const [k, db] of last) assert.equal(s.channels.get(k)!.gain, db);
});

test('meldingen voor een andere aux worden genegeerd', () => {
  const s = new MixState();
  s.selectAux(8, 0);
  assert.deepEqual(s.apply({ kind: 'sendGain', ch: { type: 0, index: 1 }, auxId: 9, db: -3 }), []);
  assert.deepEqual(s.apply({ kind: 'masterGain', trackType: 25, index: 1, db: -3 }), []);
  assert.equal(s.channels.size, 0);
  assert.equal(s.apply({ kind: 'masterGain', trackType: 25, index: 0, db: -3 }).length, 1);
  assert.equal(s.master.db, -3);
});
