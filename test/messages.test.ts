import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeOsc, type OscMessage } from '../src/protocol/osc.ts';
import { auxIdFor, build, parseLv1, type Lv1Event } from '../src/protocol/messages.ts';
import { ALL_CAPTURES, capture, mainStream } from './helpers.ts';

const enc = (m: OscMessage) => encodeOsc(m.address, m.types, m.args);

/** Alle client-berichten met dit adres uit een capture. */
function sent(file: string, address: string) {
  return capture(file).flatMap((st) => st.messages.filter((m) => m.dir === 'toLv1' && m.msg.address === address));
}

function received<K extends Lv1Event['kind']>(file: string, kind: K): Extract<Lv1Event, { kind: K }>[] {
  return mainStream(file)
    .messages.filter((m) => m.dir === 'fromLv1')
    .map((m) => parseLv1(m.msg))
    .filter((e): e is Extract<Lv1Event, { kind: K }> => e.kind === kind);
}

/** Bouwt elk vastgelegd client-bericht na met `rebuild` en eist byte-gelijkheid. */
function assertRebuilds(file: string, address: string, rebuild: (args: OscMessage['args']) => OscMessage) {
  const msgs = sent(file, address);
  assert.ok(msgs.length > 0, `geen ${address} in ${file}`);
  for (const m of msgs) assert.ok(enc(rebuild(m.msg.args)).equals(m.raw), `${address} ${JSON.stringify(m.msg.args.map(String))}`);
}

test('handshake-berichten zijn byte-gelijk aan MyMon (01-handshake)', () => {
  assertRebuilds('01-handshake.pcap', '/Get/Aux/Tracks', () => build.getAuxTracks());
  assertRebuilds('01-handshake.pcap', '/YourHostIP', (a) => build.yourHostIp(a[0] as string));
  assertRebuilds('01-handshake.pcap', '/handshake', () => build.handshake());
  assertRebuilds('01-handshake.pcap', '/device_name', (a) => build.deviceName(a[0] as string, a[1] as string));
  assertRebuilds('01-handshake.pcap', '/Set/AuxId', (a) => build.setAuxId(a[0] as number));
  assertRebuilds('01-handshake.pcap', '/Get/Sends', (a) => build.getSends(a[0] as number, a[2] as number));
  assertRebuilds('01-handshake.pcap', '/ping', (a) => build.ping(a[0] as bigint, a[1] as number));
  assertRebuilds('01-handshake.pcap', '/pong', (a) => build.pong(a[0] as bigint, a[1] as number));
});

test('volgorde van de handshake in 01-handshake', () => {
  const order = mainStream('01-handshake.pcap')
    .messages.filter((m) => m.dir === 'toLv1' && !['/ping', '/pong', '/Device/LinkSettings'].includes(m.msg.address))
    .map((m) => m.msg.address);
  assert.deepEqual(order.slice(0, 6), ['/Get/Aux/Tracks', '/YourHostIP', '/handshake', '/device_name', '/Set/AuxId', '/Get/Sends']);
});

test('aux kiezen: /Get/Sends gebruikt aux-ID, 25, aux-index (02-aux-select)', () => {
  for (const m of sent('02-aux-select.pcap', '/Get/Sends')) {
    const [auxId, type, index] = m.msg.args as number[];
    assert.equal(type, 25);
    assert.equal(auxId, 8 + index!);
  }
});

test('setters zijn byte-gelijk aan MyMon', () => {
  const ch = (a: OscMessage['args']) => ({ type: a[0] as number, index: a[1] as number });
  assertRebuilds('03a-send-sweep.pcap', '/Set/Aux/Send/Gain', (a) => build.setSendGain(ch(a), a[2] as number, a[3] as number));
  assertRebuilds('14c-link-fader.pcap', '/Set/Aux/Send/Gain', (a) => build.setSendGain(ch(a), a[2] as number, a[3] as number));
  assertRebuilds('04-on-pan.pcap', '/Set/Aux/Send/On', (a) => build.setSendOn(ch(a), a[2] as number, a[3] as boolean));
  assertRebuilds('04-on-pan.pcap', '/Set/Aux/Send/Pan', (a) => build.setSendPan(ch(a), a[2] as number, a[3] as number));
  assertRebuilds('15-master.pcap', '/Set/Track/Out/Gain', (a) => build.setMasterGain(a[1] as number, a[2] as number));
  assertRebuilds('18-master-on.pcap', '/Set/Track/Out/Mute', (a) => build.setMasterMute(a[1] as number, a[2] as boolean));
  assertRebuilds('16-eq-band.pcap', '/Set/EQ/Band/Freq', (a) => build.setEqFreq(a[1] as number, a[2] as number, a[3] as number));
  assertRebuilds('16-eq-band.pcap', '/Set/EQ/Band/Gain', (a) => build.setEqGain(a[1] as number, a[2] as number, a[3] as number));
  assertRebuilds('17-eq-corners.pcap', '/Set/EQ/Band/Gain', (a) => build.setEqGain(a[1] as number, a[2] as number, a[3] as number));
});

test('gain en pan worden begrensd', () => {
  const k = { type: 0, index: 0 };
  assert.equal(build.setSendGain(k, 8, 25).args[3], 10);
  assert.equal(build.setSendGain(k, 8, -500).args[3], -144);
  assert.equal(build.setSendGain(k, 8, -Infinity).args[3], -144);
  assert.equal(build.setSendPan(k, 8, 99).args[3], 45);
  assert.equal(build.setMasterGain(0, 11).args[2], 10);
});

test('elk LV1-bericht in elke capture is te parsen', () => {
  const unknown = new Set<string>();
  for (const file of ALL_CAPTURES)
    for (const st of capture(file))
      for (const m of st.messages)
        if (m.dir === 'fromLv1') {
          const ev = parseLv1(m.msg); // gooit bij een onverwachte opbouw
          if (ev.kind === 'unknown') unknown.add(m.msg.address);
        }
  // Bekend maar (nog) niet gebruikt:
  assert.deepEqual([...unknown].sort(), [
    '/CP/UpdateHiddenChannels',
    '/Notify/Aux/Send/Pos',
    '/Notify/Aux/Send/Width',
    '/Notify/InternalAssign',
    '/Notify/Send/ChainPos',
    '/Notify/StemFormatForSource',
  ]);
});

test('/Notify/ServiceVersion en sessie (01-handshake)', () => {
  assert.deepEqual(received('01-handshake.pcap', 'serviceVersion')[0], {
    kind: 'serviceVersion',
    version: 'v.17.6.26.456',
    build: 456,
    major: 17,
    minor: 6,
  });
  assert.equal(received('01-handshake.pcap', 'sessionId')[0]!.id, '16ac202dbca0e37d');
  assert.deepEqual(received('01-handshake.pcap', 'handshake'), [{ kind: 'handshake', ok: true }]);
});

test('/Aux/Tracks: 8 FX-returns, 16 auxen; aux-ID = positie (01-handshake)', () => {
  const { tracks } = received('01-handshake.pcap', 'auxTracks')[0]!;
  assert.equal(tracks.length, 24);
  assert.deepEqual(tracks[0], { index: 0, type: 2, name: 'Fx 1' });
  assert.deepEqual(tracks[8], { index: 0, type: 25, name: 'BASS' });
  assert.deepEqual(tracks[23], { index: 15, type: 25, name: 'Mon 16' });
  assert.equal(auxIdFor(tracks, 0), 8);
  assert.equal(auxIdFor(tracks, 1), 9);
  assert.equal(auxIdFor(tracks, 99), undefined);
});

test('/Aux/Info klopt met de gekozen aux (02-aux-select)', () => {
  const infos = received('02-aux-select.pcap', 'auxInfo').map((e) => e.info);
  assert.deepEqual(infos[0], { auxId: 9, name: 'BASS', trackId: 49, masterDb: -144, type: 25, index: 1 });
  assert.deepEqual(infos[1], { auxId: 8, name: 'DRUMS', trackId: 48, masterDb: 0.3, type: 25, index: 0 });
  for (const i of infos) assert.equal(i.trackId, 48 + i.index);
});

test('/Aux/Channels: 48 kanalen met naam en send (01-handshake)', () => {
  const ev = received('01-handshake.pcap', 'auxChannels')[0]!;
  assert.equal(ev.channels.length, 48);
  assert.deepEqual(ev.trailer, [8, 100]);
  const kick = ev.channels[0]!;
  assert.deepEqual({ name: kick.name, type: kick.type, index: kick.index, sendDb: kick.sendDb }, {
    name: 'KICK',
    type: 0,
    index: 0,
    sendDb: -0.2,
  });
  assert.deepEqual(
    ev.channels.map((c) => c.type).reduce<Record<number, number>>((acc, t) => ((acc[t] = (acc[t] ?? 0) + 1), acc), {}),
    { 0: 32, 1: 8, 2: 8 },
  );
  assert.equal(ev.channels[47]!.name, 'Fx 8');
});

test('/Notify/Sends*: kop is aux-ID + tweede getal, daarna per kanaal (12-set-link)', () => {
  const gains = received('12-set-link.pcap', 'sends').filter((e) => e.param === 'gain');
  assert.ok(gains.length > 0);
  for (const g of gains) {
    assert.equal(g.auxId, 9);
    assert.ok([49, 50].includes(g.trackId), `trackId ${g.trackId}`);
    // 48 kanalen (32 in, 8 type 1, 8 FX), daarna soms extra bronnen van type 8/25.
    assert.ok(g.values.length >= 48 && g.values.length <= 50);
    assert.ok(g.values.slice(0, 48).every((v) => v.type <= 2));
    assert.ok(g.values.slice(48).every((v) => v.type === 8 || v.type === 25));
  }
  const on = received('12-set-link.pcap', 'sendsOn')[0]!;
  assert.equal(on.values.length, 49);
  const pan = received('12-set-link.pcap', 'sendsPan')[0]!;
  assert.equal(pan.values.length, 49);
  assert.equal(pan.values[0]!.value, 0.3); // 0.30000000000000004 afgerond
});

test('send-gain: terugmelding is de gezette waarde, afgerond op 0,1 dB (03a-send-sweep)', () => {
  const st = mainStream('03a-send-sweep.pcap');
  let pairs = 0;
  for (let i = 0; i < st.messages.length - 1; i++) {
    const s = st.messages[i]!;
    const n = st.messages[i + 1]!;
    if (s.msg.address !== '/Set/Aux/Send/Gain' || n.msg.address !== '/Notify/Aux/Send/Gain') continue;
    const ev = parseLv1(n.msg);
    assert.equal(ev.kind, 'sendGain');
    if (ev.kind !== 'sendGain') continue;
    assert.deepEqual(ev.ch, { type: 0, index: 0 });
    assert.equal(ev.auxId, 8);
    assert.equal(ev.db, Math.round((s.msg.args[3] as number) * 10) / 10);
    pairs++;
  }
  assert.equal(pairs, 3);
});

test('master-mute: 1 = gemute (18-master-on)', () => {
  const mutes = received('18-master-on.pcap', 'masterMute');
  assert.deepEqual(
    mutes.map((m) => m.muted),
    [false, false, true, true, false, false],
  );
  for (const m of mutes) assert.deepEqual([m.trackType, m.index], [25, 1]);
});

test('send aan/uit en pan-terugmeldingen (04-on-pan)', () => {
  const ons = received('04-on-pan.pcap', 'sendOn').map((e) => e.on);
  assert.deepEqual(ons, [true, false, true]);
  const pans = received('04-on-pan.pcap', 'sendPan');
  assert.ok(pans.length > 900);
  for (const p of pans) assert.ok(p.pan >= -45 && p.pan <= 45);
  assert.ok(pans.some((p) => p.pan === -45) && pans.some((p) => p.pan === 45), 'beide uitersten gehaald');
});

test('EQ-terugmeldingen hebben type 25 en band 1–4', () => {
  for (const e of received('16-eq-band.pcap', 'eqBand')) {
    assert.equal(e.trackType, 25);
    assert.ok(e.band >= 1 && e.band <= 4);
  }
});
