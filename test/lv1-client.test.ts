import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Lv1Client, type Lv1ClientOptions } from '../src/protocol/lv1-client.ts';
import { findLv1Port, probeLv1 } from '../src/protocol/discover.ts';
import { FakeLv1, sleep, waitFor } from './fake-lv1.ts';

const FAST: Partial<Lv1ClientOptions> = {
  pingIntervalMs: 50,
  silenceTimeoutMs: 400,
  syncTimeoutMs: 800,
  reconnectMinMs: 50,
  reconnectMaxMs: 200,
};

async function setup(fakeOpts = {}, clientOpts: Partial<Lv1ClientOptions> = {}) {
  const fake = new FakeLv1(fakeOpts);
  const port = await fake.listen();
  const client = new Lv1Client({ host: '127.0.0.1', port, auxIndex: 0, discover: false, ...FAST, ...clientOpts });
  return { fake, client, port };
}

test('handshake in MyMon-volgorde en beginstand', async (t) => {
  const { fake, client } = await setup();
  t.after(async () => (client.close(), await fake.close()));
  const snap = await client.start();

  const order = fake.received.map((m) => m.address).filter((a) => a !== '/ping' && a !== '/pong');
  assert.deepEqual(order, ['/Get/Aux/Tracks', '/YourHostIP', '/handshake', '/device_name', '/Set/AuxId', '/Get/Sends']);
  assert.deepEqual(fake.sent('/YourHostIP')[0]!.args, ['127.0.0.1']);
  assert.deepEqual(fake.sent('/Set/AuxId')[0]!.args, [8]);
  assert.deepEqual(fake.sent('/Get/Sends')[0]!.args, [8, 25, 0]);

  assert.equal(client.status, 'ready');
  assert.equal(snap.version, 'v.17.6.26.456');
  assert.deepEqual(snap.aux, { auxId: 8, index: 0, name: 'BASS' });
  assert.equal(snap.channels.length, 48);
  assert.equal(snap.channels[0]!.name, 'KICK');
});

test('beantwoordt /ping met /pong en pingt zelf', async (t) => {
  const { fake, client } = await setup();
  t.after(async () => (client.close(), await fake.close()));
  await client.start();
  await sleep(250);
  const pongs = fake.sent('/pong');
  assert.ok(pongs.length >= 1);
  assert.equal(pongs[0]!.types, 'hi');
  assert.equal(pongs[0]!.args[0], 123456789n);
  const pings = fake.sent('/ping');
  assert.ok(pings.length >= 3, `${pings.length} pings`);
  assert.equal(pings[1]!.args[1], (pings[0]!.args[1] as number) + 1);
});

test('fader-beweging: afgeremd tot ~25/s, eindwaarde komt aan en stand volgt', async (t) => {
  const { fake, client } = await setup();
  t.after(async () => (client.close(), await fake.close()));
  await client.start();
  const kick = { type: 0, index: 0 };
  const start = performance.now();
  for (let db = -40; performance.now() - start < 500; db += 0.05) {
    client.setSendGain(kick, db);
    await sleep(1);
  }
  client.setSendGain(kick, -6.04);
  await waitFor(client, 'change', (ch) => ch.some((c: any) => c.what === 'send' && c.channel.gain === -6));
  const sets = fake.sent('/Set/Aux/Send/Gain');
  assert.ok(sets.length >= 10 && sets.length <= 16, `${sets.length} berichten in ~0,5 s`);
  assert.deepEqual(sets.at(-1)!.args, [0, 0, 8, -6.04]);
  assert.equal(client.state.channels.get('0:0')!.gain, -6);
});

test('setters zonder verbinding geven false', () => {
  const c = new Lv1Client({ host: '127.0.0.1', port: 1, auxIndex: 0, discover: false });
  assert.equal(c.setSendGain({ type: 0, index: 0 }, 0), false);
  assert.equal(c.setMasterMute(true), false);
});

test('herverbindt na wegvallen en komt opnieuw in ready', async (t) => {
  const { fake, client } = await setup();
  t.after(async () => (client.close(), await fake.close()));
  await client.start();
  fake.dropAll();
  await waitFor(client, 'status', (s) => s === 'reconnecting');
  await waitFor(client, 'ready');
  assert.equal(fake.connections, 2);
  assert.equal(fake.sent('/handshake').length, 2);
  // Zelfde apparaat-ID bij beide verbindingen
  const ids = fake.sent('/device_name').map((m) => m.args[1]);
  assert.equal(ids[0], ids[1]);
});

test('herverbindt als de LV1 stil valt', async (t) => {
  const { fake, client } = await setup({ goSilentAfterSync: true });
  t.after(async () => (client.close(), await fake.close()));
  await client.start();
  await waitFor(client, 'status', (s) => s === 'reconnecting', 2000);
  await waitFor(client, 'ready', () => true, 2000);
  assert.equal(fake.connections, 2);
});

test('handshake die niet afkomt leidt tot nieuwe poging', async (t) => {
  const { fake, client } = await setup({ ignoreHandshake: true });
  t.after(async () => (client.close(), await fake.close()));
  void client.start().catch(() => {});
  await waitFor(client, 'status', (s) => s === 'reconnecting', 3000);
});

test('probe en scan vinden de nep-LV1 en negeren andere diensten', async (t) => {
  const fake = new FakeLv1();
  const lv1Port = await fake.listen();
  const otherSockets = new Set<net.Socket>();
  const other = net.createServer((s) => {
    otherSockets.add(s);
    s.on('error', () => {});
    s.end('HTTP/1.0 400 Bad Request\r\n\r\n');
  });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const otherPort = (other.address() as net.AddressInfo).port;
  t.after(async () => {
    await fake.close();
    for (const s of otherSockets) s.destroy();
    await new Promise((r) => other.close(r));
  });
  assert.equal(await probeLv1('127.0.0.1', lv1Port), true);
  assert.equal(await probeLv1('127.0.0.1', otherPort, { replyTimeoutMs: 300 }), false);
  const lo = Math.min(lv1Port, otherPort) - 5;
  const hi = Math.max(lv1Port, otherPort) + 5;
  // Andere testbestanden draaien tegelijk hun eigen nep-LV1, mogelijk binnen dit bereik:
  // eis dus een LV1 (niet de andere dienst), niet per se deze.
  const found = await findLv1Port('127.0.0.1', { from: lo, to: hi, replyTimeoutMs: 300 });
  assert.ok(found !== undefined && found !== otherPort);
  assert.equal(await probeLv1('127.0.0.1', found), true);
});

test('vindt de LV1 terug op een nieuwe poort', async (t) => {
  const fake1 = new FakeLv1();
  const p1 = await fake1.listen();
  const client = new Lv1Client({
    host: '127.0.0.1',
    port: p1,
    auxIndex: 0,
    ...FAST,
    discover: { from: p1 - 20, to: p1 + 400, replyTimeoutMs: 300 },
  });
  const fake2 = new FakeLv1();
  t.after(async () => {
    client.close();
    await fake2.close();
  });
  await client.start();

  // "Herstart" van de LV1: oude poort dicht, nieuwe poort in de buurt open.
  await fake1.close();
  let p2 = 0;
  for (let p = p1 + 1; p < p1 + 400 && !p2; p++) {
    try {
      p2 = await fake2.listen(p);
    } catch {
      /* bezet, volgende */
    }
  }
  assert.ok(p2 > 0, 'vrije poort gevonden');
  const port = await waitFor<number>(client, 'port', () => true, 10_000);
  assert.equal(port, p2);
  await waitFor(client, 'ready', () => true, 5000);
  assert.equal(client.currentPort, p2);
});

test('scan buiten het poortbereik geeft gewoon niets', async () => {
  assert.equal(await probeLv1('127.0.0.1', 70000), false);
  assert.equal(await findLv1Port('127.0.0.1', { from: 65530, to: 65600, connectTimeoutMs: 100, replyTimeoutMs: 100 }), undefined);
});
