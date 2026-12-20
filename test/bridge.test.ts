import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { AuxPool } from '../src/bridge/aux-pool.ts';
import { BridgeServer, type BridgeServerOptions } from '../src/bridge/server.ts';
import { LabelStore } from '../src/bridge/label-store.ts';
import { LogBuffer } from '../src/bridge/log-buffer.ts';
import { GroupStore } from '../src/bridge/group-store.ts';
import { DeviceStore } from '../src/bridge/device-store.ts';
import { ShowStore } from '../src/bridge/show-store.ts';
import type { ServerMessage } from '../src/bridge/api.ts';
import { FakeLv1, sleep } from './fake-lv1.ts';

class Ws {
  readonly msgs: ServerMessage[] = [];
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  readonly ws: WebSocket;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMessage;
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    });
  }

  open() {
    return new Promise<void>((r, j) => (this.ws.once('open', () => r()), this.ws.once('error', j)));
  }

  send(m: object) {
    this.ws.send(JSON.stringify(m));
  }

  /** Wacht op een bericht dat aan pred voldoet (ook als het al binnen is, vanaf `from`). */
  next<T extends ServerMessage['type']>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true, ms = 3000, from = 0) {
    const p = (m: ServerMessage) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>);
    const have = this.msgs.slice(from).find(p);
    if (have) return Promise.resolve(have as Extract<ServerMessage, { type: T }>);
    return new Promise<Extract<ServerMessage, { type: T }>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout op ${type}`)), ms).unref();
      this.waiters.push({ pred: p, resolve: (m) => (clearTimeout(t), resolve(m as Extract<ServerMessage, { type: T }>)) });
    });
  }

  /** Stuur een verzoek en wacht op ack of error. */
  async request(m: { type: string; [k: string]: unknown }): Promise<ServerMessage> {
    const req = Math.random().toString(36).slice(2);
    this.send({ ...m, req });
    const isMine = (x: ServerMessage) => (x.type === 'ack' || x.type === 'error') && x.req === req;
    return Promise.race([this.next('ack', isMine), this.next('error', isMine)]);
  }

  close() {
    this.ws.close();
  }
}

async function setup(
  t: import('node:test').TestContext,
  storeFile?: string,
  engineerPin?: string,
  deviceFile?: string,
  showFile?: string,
  extra: Partial<BridgeServerOptions> = {},
) {
  const fake = new FakeLv1();
  const lv1Port = await fake.listen();
  const pool = new AuxPool({
    client: { host: '127.0.0.1', port: lv1Port, discover: false, reconnectMinMs: 50, pingIntervalMs: 100 },
    idleCloseMs: 100,
  });
  const devices = new DeviceStore(deviceFile);
  const server = new BridgeServer({ pool, store: new GroupStore(storeFile), devices, shows: new ShowStore(showFile), host: '127.0.0.1', port: 0, groupIdleMs: 100, engineerPin, ...extra });
  const port = await server.listen();
  pool.start();
  const clients: Ws[] = [];
  const connect = async () => {
    const c = new Ws(`ws://127.0.0.1:${port}/ws`);
    clients.push(c);
    await c.open();
    return c;
  };
  t.after(async () => {
    for (const c of clients) c.ws.terminate();
    pool.close();
    await server.close();
    await fake.close();
  });
  return { fake, pool, server, port, connect, devices };
}

const subscribed = async (c: Ws, aux: number) => {
  const from = c.msgs.length;
  c.send({ type: 'subscribe', aux });
  return c.next('state', (m) => m.aux === aux && m.status === 'ready', 3000, from);
};

test('hello en console met de auxlijst', async (t) => {
  const { connect } = await setup(t);
  const c = await connect();
  const hello = await c.next('hello');
  assert.equal(hello.protocol, 1);
  assert.equal(hello.role, 'engineer'); // zonder pincode is iedereen engineer
  assert.equal(hello.pinRequired, false);
  const cons = await c.next('console', (m) => m.console.status === 'ready');
  assert.equal(cons.console.version, 'v.17.6.26.456');
  assert.equal(cons.console.auxes.length, 16);
  assert.deepEqual(cons.console.auxes[1], { index: 1, name: 'VOX', consoleName: 'VOX' });
});

test('abonneren opent een eigen LV1-verbinding per aux', async (t) => {
  const { connect, fake } = await setup(t);
  const c = await connect();
  const st = await subscribed(c, 1);
  assert.deepEqual(st.snapshot!.aux, { auxId: 9, index: 1, name: 'VOX' });
  assert.equal(st.snapshot!.channels.length, 48);
  assert.deepEqual(st.groups, []);
  assert.deepEqual(fake.sent('/Set/AuxId').map((m) => m.args[0]).sort(), [8, 9]);
  assert.equal(fake.connections, 2);
});

test('send zetten: naar de LV1, naar andere clients, niet terug naar de afzender', async (t) => {
  const { connect, fake } = await setup(t);
  const a = await connect();
  const b = await connect();
  await subscribed(a, 1);
  await subscribed(b, 1);
  assert.equal(fake.connections, 2, 'twee clients op dezelfde aux delen één verbinding');

  const res = await a.request({ type: 'setSend', aux: 1, ch: { type: 0, index: 3 }, gain: -6.04 });
  assert.equal(res.type, 'ack');
  const upd = await b.next('send', (m) => m.channel.index === 3);
  assert.equal(upd.channel.gain, -6);
  assert.equal(upd.channel.name, 'HH');
  await sleep(100);
  assert.deepEqual(fake.sent('/Set/Aux/Send/Gain').at(-1)!.args, [0, 3, 9, -6.04]);
  assert.ok(!a.msgs.some((m) => m.type === 'send'), 'afzender krijgt zijn eigen echo niet');

  await a.request({ type: 'setSend', aux: 1, ch: { type: 0, index: 3 }, on: false, pan: -20 });
  const on = await b.next('send', (m) => m.channel.index === 3 && !m.channel.on && m.channel.pan === -20);
  assert.equal(on.channel.on, false);
});

test('master, mute en EQ', async (t) => {
  const { connect, fake } = await setup(t);
  const a = await connect();
  const b = await connect();
  await subscribed(a, 0);
  await subscribed(b, 0);
  await a.request({ type: 'setMaster', aux: 0, gain: -3, muted: true });
  await b.next('master', (m) => m.gain === -3 && m.muted === true);
  assert.deepEqual(fake.sent('/Set/Track/Out/Mute').at(-1)!.args, [25, 0, true]);
  await a.request({ type: 'setEq', aux: 0, band: 2, gain: 3, freq: 400 });
  await b.next('eq', (m) => m.band === 2 && m.values.gain === 3 && m.values.freq === 400);
  const bad = await a.request({ type: 'setEq', aux: 0, band: 5, gain: 3 });
  assert.equal(bad.type, 'error');
});

test('virtuele groep: alle leden schuiven evenveel dB, met plafond', async (t) => {
  const { connect, fake } = await setup(t);
  const a = await connect();
  const b = await connect();
  const st = await subscribed(a, 0);
  await subscribed(b, 0);
  const gains = Object.fromEntries(st.snapshot!.channels.filter((c) => c.type === 0).map((c) => [c.index, c.gain]));
  // 01-handshake: KICK −0.2, SN T −0.2, SN B 0.1
  assert.deepEqual([gains[0], gains[1], gains[2]], [-0.2, -0.2, 0.1]);

  const members = [0, 1, 2].map((index) => ({ type: 0, index }));
  assert.equal((await a.request({ type: 'defineGroup', aux: 0, group: { id: 'drums', name: 'Drums', members } })).type, 'ack');
  const groups = await b.next('groups', (m) => m.groups.length === 1);
  assert.deepEqual(groups.groups[0], { id: 'drums', name: 'Drums', members, position: 0 });

  await a.request({ type: 'setGroup', aux: 0, id: 'drums', value: -5 });
  await b.next('group', (m) => m.position === -5);
  await b.next('send', (m) => m.channel.index === 2 && m.channel.gain === -4.9);
  // Ook de afzender ziet de leden meebewegen (alleen de groepsfader zelf zit onder zijn vinger).
  await a.next('send', (m) => m.channel.type === 0 && m.channel.index === 0 && m.channel.gain === -5.2);
  await sleep(80);
  const last = (i: number) => fake.sent('/Set/Aux/Send/Gain').filter((m) => m.args[1] === i).at(-1)!.args[3] as number;
  assert.ok(Math.abs(last(0) - -5.2) < 1e-9 && Math.abs(last(1) - -5.2) < 1e-9 && Math.abs(last(2) - -4.9) < 1e-9);

  // Plafond: SN B (hoogste) stopt op +10 → positie hoogstens 9.9 boven het begin van dit gebaar.
  await a.request({ type: 'setGroup', aux: 0, id: 'drums', value: 50 });
  const capped = await a.next('group', (m) => m.position > 0);
  assert.ok(Math.abs(capped.position - 9.9) < 1e-9, `positie ${capped.position}`);
  await a.request({ type: 'endGroup', aux: 0, id: 'drums' });
  await sleep(80);
  assert.ok(Math.abs(last(2) - 10) < 1e-9);
});

test('groep direct na een fader: gaat uit van het net verstuurde niveau, niet het oude', async (t) => {
  const { connect, fake } = await setup(t);
  const a = await connect();
  await subscribed(a, 0);
  const members = [0, 1].map((index) => ({ type: 0, index }));
  await a.request({ type: 'defineGroup', aux: 0, group: { id: 'drums', name: 'Drums', members } });
  // SN T snel omlaag (zoals slepen), en meteen daarna de groep omhoog, zonder op de LV1 te wachten.
  for (let v = -1; v >= -10; v--) a.send({ type: 'setSend', aux: 0, ch: { type: 0, index: 1 }, gain: v });
  await a.request({ type: 'setGroup', aux: 0, id: 'drums', value: 3 });
  await a.request({ type: 'endGroup', aux: 0, id: 'drums' });
  await sleep(150);
  const last = (i: number) => fake.sent('/Set/Aux/Send/Gain').filter((m) => m.args[1] === i).at(-1)!.args[3] as number;
  assert.ok(Math.abs(last(1) - -7) < 1e-9, `SN T ${last(1)}, verwacht −7`);
  assert.ok(Math.abs(last(0) - 2.8) < 1e-9, `KICK ${last(0)}, verwacht +2.8`);
});

test('fouten komen terug met req', async (t) => {
  const { connect } = await setup(t);
  const c = await connect();
  await c.next('hello');
  const e1 = await c.request({ type: 'setSend', aux: 2, ch: { type: 0, index: 0 }, gain: 0 });
  assert.deepEqual(e1.type === 'error' && e1.message, 'niet geabonneerd op aux 2');
  await subscribed(c, 0);
  const e2 = await c.request({ type: 'setSend', aux: 0, ch: { type: 0 }, gain: 0 });
  assert.equal(e2.type, 'error');
  const e3 = await c.request({ type: 'setGroup', aux: 0, id: 'bestaat-niet', value: 1 });
  assert.equal(e3.type === 'error' && e3.message, "onbekende groep 'bestaat-niet'");
  const e4 = await c.request({ type: 'kaas' });
  assert.equal(e4.type, 'error');
  c.ws.send('{kapot');
  const e5 = await c.next('error', (m) => m.message === 'ongeldige JSON');
  assert.equal(e5.req, undefined);
});

test('aux-verbinding sluit na laatste afmelding, primaire blijft', async (t) => {
  const { connect, pool } = await setup(t);
  const c = await connect();
  await subscribed(c, 3);
  assert.equal(pool.get(3)?.status, 'ready');
  c.send({ type: 'unsubscribe', aux: 3 });
  await sleep(250);
  assert.equal(pool.get(3), undefined);
  assert.equal(pool.get(0)?.status, 'ready');
});

test('/health', async (t) => {
  const { connect, port } = await setup(t);
  const c = await connect();
  await c.next('console', (m) => m.console.status === 'ready');
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean; clients: number; auxes: { aux: number; status: string; reconnects: number }[] };
  assert.equal(body.ok, true);
  assert.equal(body.clients, 1);
  assert.deepEqual(body.auxes.map((a) => [a.aux, a.status, a.reconnects]), [[0, 'ready', 0]]);
});

test('groepen blijven bewaard in het bestand', async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), 'lv1-groups-')), 'groups.json');
  const { connect } = await setup(t, file);
  const c = await connect();
  await subscribed(c, 0);
  await c.request({ type: 'defineGroup', aux: 0, group: { name: 'Vocals', members: [{ type: 0, index: 20 }, { type: 0, index: 20 }] } });
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved['0'][0].name, 'Vocals');
  assert.deepEqual(saved['0'][0].members, [{ type: 0, index: 20 }]); // dubbele eruit
  assert.equal(new GroupStore(file).list(0)[0]!.name, 'Vocals');
});

test('engineer-pincode: muzikant mag geen groepen beheren, engineer wel', async (t) => {
  const { connect } = await setup(t, undefined, '4711');
  const c = await connect();
  const hello = await c.next('hello');
  assert.deepEqual([hello.role, hello.pinRequired], ['musician', true]);
  c.send({ type: 'identify', device: 'test-device-1' });
  await subscribed(c, 0);
  const members = [{ type: 0, index: 0 }];

  const refused = await c.request({ type: 'defineGroup', aux: 0, group: { name: 'Drums', members } });
  assert.equal(refused.type === 'error' && refused.message, 'alleen de engineer mag dit');
  const wrong = await c.request({ type: 'login', pin: '0000' });
  assert.equal(wrong.type === 'error' && wrong.message, 'verkeerde pincode');

  assert.equal((await c.request({ type: 'login', pin: '4711' })).type, 'ack');
  await c.next('role', (m) => m.role === 'engineer');
  assert.equal((await c.request({ type: 'defineGroup', aux: 0, group: { name: 'Drums', members } })).type, 'ack');
  // Groepen bedienen mag iedereen
  const m2 = await connect();
  m2.send({ type: 'identify', device: 'test-device-2' });
  await subscribed(m2, 0);
  const groups = await m2.next('state');
  assert.equal(groups.groups.length, 1);
  assert.equal((await m2.request({ type: 'setGroup', aux: 0, id: groups.groups[0]!.id, value: -2 })).type, 'ack');
});

test('engineer-pincode: na vijf foute pogingen gaat de verbinding dicht', async (t) => {
  const { connect } = await setup(t, undefined, '4711');
  const c = await connect();
  await c.next('hello');
  const closed = new Promise<number>((r) => c.ws.once('close', (code) => r(code)));
  for (let i = 0; i < 5; i++) await c.request({ type: 'login', pin: String(i) });
  assert.equal(await closed, 4003);
});

test('muzikant vast aan één aux: eerste keuze telt, engineer wisselt', async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), 'lv1-dev-')), 'devices.json');
  const { connect } = await setup(t, undefined, '4711', file);

  const m = await connect();
  await m.next('hello');
  const anon = await m.request({ type: 'subscribe', aux: 0 });
  assert.equal(anon.type === 'error' && anon.message, 'meld dit apparaat eerst aan (identify)');

  m.send({ type: 'identify', device: 'phone-aaaa-1', name: '  iPhone   Jan ' });
  const d0 = await m.next('device');
  assert.deepEqual([d0.name, d0.aux, d0.locked], ['iPhone Jan', null, false]);
  await subscribed(m, 0);
  const d1 = await m.next('device', (x) => x.aux === 0);
  assert.equal(d1.locked, true);
  const other = await m.request({ type: 'subscribe', aux: 1 });
  assert.match(other.type === 'error' ? other.message : '', /hoort bij "BASS"/);

  // Engineer ziet het apparaat en zet het om naar aux 1.
  const e = await connect();
  await e.next('hello');
  await e.request({ type: 'login', pin: '4711' });
  e.send({ type: 'identify', device: 'engineer-ipad' });
  assert.equal((await e.request({ type: 'subscribe', aux: 1 })).type, 'ack'); // engineer zit nergens aan vast
  e.send({ type: 'listDevices' });
  const list = await e.next('devices', (x) => x.devices.some((d) => d.id === 'phone-aaaa-1'));
  const phone = list.devices.find((d) => d.id === 'phone-aaaa-1')!;
  assert.deepEqual([phone.aux, phone.online], [0, true]);
  assert.equal(list.devices.find((d) => d.id === 'engineer-ipad')!.aux, null);

  const from = m.msgs.length;
  assert.equal((await e.request({ type: 'setDevice', device: 'phone-aaaa-1', aux: 1, name: 'Jan (gitaar)' })).type, 'ack');
  const moved = await m.next('device', (x) => x.aux === 1, 3000, from);
  assert.deepEqual([moved.name, moved.locked], ['Jan (gitaar)', true]);
  // Het oude abonnement is vervallen: aux 0 bedienen mag niet meer.
  const stale = await m.request({ type: 'setMaster', aux: 0, gain: -3 });
  assert.equal(stale.type === 'error' && stale.message, 'niet geabonneerd op aux 0');
  await subscribed(m, 1);

  // Losmaken: dan mag hij zelf weer kiezen (en zit daarna aan de nieuwe vast).
  await e.request({ type: 'setDevice', device: 'phone-aaaa-1', aux: null });
  await m.next('device', (x) => x.aux === null);
  m.send({ type: 'unsubscribe', aux: 1 });
  await subscribed(m, 0);
  await m.next('device', (x) => x.aux === 0);

  // Muzikant mag de lijst niet zien of wijzigen.
  const denied = await m.request({ type: 'setDevice', device: 'phone-aaaa-1', aux: null });
  assert.equal(denied.type === 'error' && denied.message, 'alleen de engineer mag dit');

  // Koppeling blijft bewaard.
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { id: string; aux: number | null; name: string }[];
  assert.deepEqual(
    saved.filter((d) => d.id === 'phone-aaaa-1').map((d) => [d.name, d.aux]),
    [['Jan (gitaar)', 0]],
  );
});

test('zonder pincode zit niemand vast', async (t) => {
  const { connect } = await setup(t);
  const c = await connect();
  await c.next('hello');
  c.send({ type: 'identify', device: 'phone-bbbb-2' });
  await subscribed(c, 0);
  await subscribed(c, 1);
  const d = await c.next('device');
  assert.deepEqual([d.aux, d.locked], [null, false]);
});

test('shows: groepen en koppelingen bewaren en terugzetten', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lv1-show-'));
  const { connect } = await setup(t, join(dir, 'groups.json'), '4711', join(dir, 'devices.json'), join(dir, 'shows.json'));
  const kick = { type: 0, index: 0 };
  const snare = { type: 0, index: 1 };

  // Muzikant op aux 0
  const m = await connect();
  await m.next('hello');
  m.send({ type: 'identify', device: 'phone-show-1' });
  await subscribed(m, 0);
  await m.next('device', (x) => x.aux === 0);

  const e = await connect();
  await e.next('hello');
  await e.request({ type: 'login', pin: '4711' });
  await subscribed(e, 0);
  assert.equal((await m.request({ type: 'listShows' })).type, 'error'); // alleen engineer
  e.send({ type: 'listShows' });
  assert.deepEqual(await e.next('shows'), { type: 'shows', shows: [], active: null, dirty: false });

  await e.request({ type: 'defineGroup', aux: 0, group: { name: 'Drums', members: [kick, snare] } });
  const unnamed = await e.request({ type: 'saveShow' });
  assert.equal(unnamed.type === 'error' && unnamed.message, 'een nieuwe show heeft een naam nodig');
  assert.equal((await e.request({ type: 'saveShow', name: 'Zaterdag' })).type, 'ack');
  const saved = await e.next('shows', (x) => x.shows.length === 1);
  const zat = saved.shows[0]!;
  assert.deepEqual([zat.name, zat.groups, zat.devices, saved.active, saved.dirty], ['Zaterdag', 1, 1, zat.id, false]);

  // Wijzigen → dirty; tweede show met andere groepen en de telefoon op aux 1.
  await e.request({ type: 'defineGroup', aux: 0, group: { name: 'Snare', members: [snare] } });
  await e.next('shows', (x) => x.dirty);
  await e.request({ type: 'setDevice', device: 'phone-show-1', aux: 1 });
  await m.next('device', (x) => x.aux === 1);
  await e.request({ type: 'saveShow', name: 'Zondag' });
  const two = await e.next('shows', (x) => x.shows.length === 2);
  assert.equal(two.dirty, false);

  // Zaterdag laden: groepen terug naar alleen Drums, telefoon terug naar aux 0.
  const from = m.msgs.length;
  const eFrom = e.msgs.length;
  assert.equal((await e.request({ type: 'loadShow', id: zat.id })).type, 'ack');
  const groups = await e.next('groups', (x) => x.aux === 0 && x.groups.length === 1, 3000, eFrom);
  assert.equal(groups.groups[0]!.name, 'Drums');
  const back = await m.next('device', (x) => x.aux === 0, 3000, from);
  assert.equal(back.locked, true);
  const loaded = await e.next('shows', (x) => x.active === zat.id && !x.dirty, 3000, eFrom);
  assert.equal(loaded.shows.length, 2);

  // Overschrijven met id houdt de naam; verwijderen van de actieve show maakt active leeg.
  await e.request({ type: 'saveShow', id: zat.id });
  const delFrom = e.msgs.length;
  await e.request({ type: 'deleteShow', id: zat.id });
  const after = await e.next('shows', (x) => x.shows.length === 1, 3000, delFrom);
  assert.deepEqual([after.active, after.shows[0]!.name], [null, 'Zondag']);
  const file = JSON.parse(readFileSync(join(dir, 'shows.json'), 'utf8')) as { shows: { name: string }[] };
  assert.deepEqual(file.shows.map((x) => x.name), ['Zondag']);
});

test('profiel: groepen + mixstand van aux 0 op aux 1 zetten', async (t) => {
  const { connect } = await setup(t, undefined, '4711');
  const kick = { type: 0, index: 0 };
  const e = await connect();
  await e.next('hello');
  await e.request({ type: 'login', pin: '4711' });
  await subscribed(e, 0);
  await subscribed(e, 1);

  const m = await connect();
  await m.next('hello');
  m.send({ type: 'identify', device: 'phone-prof-1' });
  assert.equal((await m.request({ type: 'listProfiles' })).type, 'error'); // alleen engineer

  await e.request({ type: 'setSend', aux: 0, ch: kick, gain: -3.5, on: true, pan: -20 });
  await e.request({ type: 'setMaster', aux: 0, gain: -5 });
  await e.request({ type: 'setEq', aux: 0, band: 2, gain: 4 });
  await e.request({ type: 'defineGroup', aux: 0, group: { name: 'Drums', members: [kick] } });
  await sleep(300); // terugmeldingen van de nep-LV1

  e.send({ type: 'listProfiles' });
  await e.next('profiles');
  assert.equal((await e.request({ type: 'saveProfile', aux: 0, name: 'Jan' })).type, 'ack');
  const list = await e.next('profiles', (x) => x.profiles.length === 1);
  const jan = list.profiles[0]!;
  assert.deepEqual([jan.name, jan.fromAux, jan.groups], ['Jan', 0, 1]);

  const from = e.msgs.length;
  assert.equal((await e.request({ type: 'applyProfile', aux: 1, id: jan.id })).type, 'ack');
  const notice = await e.next('notice', () => true, 3000, from);
  const n = Number(/: (\d+) wijziging/.exec(notice.message)?.[1]);
  assert.ok(n >= 3, notice.message);
  const groups = await e.next('groups', (x) => x.aux === 1, 3000, from);
  assert.deepEqual(groups.groups.map((g) => g.name), ['Drums']);
  await sleep(600);

  // Aux 1 heeft nu dezelfde mix als aux 0.
  e.send({ type: 'unsubscribe', aux: 0 });
  e.send({ type: 'unsubscribe', aux: 1 });
  const s0 = (await subscribed(e, 0)).snapshot!;
  const s1 = (await subscribed(e, 1)).snapshot!;
  const mixOf = (snap: typeof s0) => snap.channels.map((c) => [c.type, c.index, c.gain, c.on, c.pan]);
  assert.deepEqual(mixOf(s1), mixOf(s0));
  assert.equal(s1.master.db, -5);
  assert.equal(s1.eq[2]!.gain, 4);

  // Nog eens toepassen: niets meer te doen.
  const again = e.msgs.length;
  await e.request({ type: 'applyProfile', aux: 1, id: jan.id });
  assert.match((await e.next('notice', () => true, 3000, again)).message, /: 0 wijzigingen/);

  await e.request({ type: 'deleteProfile', id: jan.id });
  await e.next('profiles', (x) => x.profiles.length === 0);
});

test('mixnaam en -kleur: alias in de apps, consolenaam blijft zichtbaar', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lv1-labels-'));
  const file = join(dir, 'labels.json');
  const { connect } = await setup(t, undefined, undefined, undefined, undefined, { labels: new LabelStore(file) });
  const eng = await connect();
  const other = await connect();
  await subscribed(other, 0); // console is klaar
  assert.equal((await eng.request({ type: 'setAuxLabel', aux: 1, name: '  Zang  Lead ', color: '#d6409f' })).type, 'ack');
  const c = await other.next('console', (m) => m.console.auxes[1]?.name === 'Zang Lead');
  assert.deepEqual(c.console.auxes[1], { index: 1, name: 'Zang Lead', consoleName: 'VOX', color: '#d6409f' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).auxes['1'], { name: 'Zang Lead', color: '#d6409f' });
  // null = terug naar de naam van de console; kleur blijft
  await eng.request({ type: 'setAuxLabel', aux: 1, name: null });
  const back = await other.next('console', (m) => m.console.auxes[1]?.name === 'VOX');
  assert.equal(back.console.auxes[1]!.color, '#d6409f');
  assert.equal((await eng.request({ type: 'setAuxLabel', aux: 1, color: 'rood' })).type, 'error');
});

test('kanaalkleur gaat naar iedereen en komt mee bij verbinden', async (t) => {
  const { connect } = await setup(t);
  const eng = await connect();
  await eng.next('labels');
  assert.equal((await eng.request({ type: 'setChannelColor', ch: { type: 0, index: 3 }, color: '#46a758' })).type, 'ack');
  const late = await connect();
  const l = await late.next('labels');
  assert.deepEqual(l.channels, { '0:3': { color: '#46a758' } });
  await eng.request({ type: 'setChannelColor', ch: { type: 0, index: 3 }, color: null });
  await late.next('labels', (m) => Object.keys(m.channels).length === 0);
});

test('kleuren en namen zetten vraagt engineer', async (t) => {
  const { connect } = await setup(t, undefined, '4321');
  const c = await connect();
  await c.next('hello');
  const r = await c.request({ type: 'setChannelColor', ch: { type: 0, index: 0 }, color: '#46a758' });
  assert.equal(r.type, 'error');
  assert.equal((await c.request({ type: 'setAuxLabel', aux: 0, name: 'x' })).type, 'error');
  assert.equal((await c.request({ type: 'watchBridge' })).type, 'error');
});

test('groepen: kleur, volgorde en kopiëren naar een andere aux', async (t) => {
  const { connect } = await setup(t);
  const c = await connect();
  await subscribed(c, 0);
  await subscribed(c, 2);
  const mk = (name: string, color?: string) =>
    c.request({ type: 'defineGroup', aux: 0, group: { name, members: [{ type: 0, index: 0 }], ...(color ? { color } : {}) } });
  await mk('Drums', '#e5484d');
  await mk('Keys');
  await mk('Vox');
  const g = await c.next('groups', (m) => m.aux === 0 && m.groups.length === 3);
  assert.equal(g.groups[0]!.color, '#e5484d');
  assert.equal(g.groups[1]!.color, undefined);
  const ids = g.groups.map((x) => x.id);
  await c.request({ type: 'reorderGroups', aux: 0, ids: [ids[2], ids[0], ids[1]] });
  const r = await c.next('groups', (m) => m.aux === 0 && m.groups[0]?.name === 'Vox');
  assert.deepEqual(r.groups.map((x) => x.name), ['Vox', 'Drums', 'Keys']);
  // kopiëren; nog een keer kopiëren vervangt (zelfde naam), geen dubbele
  await c.request({ type: 'copyGroup', aux: 0, id: ids[0], toAux: 2 });
  await c.request({ type: 'copyGroup', aux: 0, id: ids[0], toAux: 2 });
  const to = await c.next('groups', (m) => m.aux === 2 && m.groups.length === 1);
  assert.equal(to.groups[0]!.name, 'Drums');
  assert.equal(to.groups[0]!.color, '#e5484d');
  assert.notEqual(to.groups[0]!.id, ids[0]);
  assert.equal((await c.request({ type: 'defineGroup', aux: 0, group: { name: 'x', members: [], color: 'blauw' } })).type, 'error');
});

test('bridge-status en live log voor de admin', async (t) => {
  const logs = new LogBuffer();
  const { connect } = await setup(t, undefined, undefined, undefined, undefined, { logs, bridgeName: 'Testbridge', lv1Host: '127.0.0.1' });
  const c = await connect();
  await subscribed(c, 0);
  logs.add('eerste regel');
  c.send({ type: 'watchBridge' });
  const st = await c.next('bridgeStatus');
  assert.equal(st.status.name, 'Testbridge');
  assert.equal(st.status.lv1.status, 'ready');
  assert.equal(st.status.lv1.host, '127.0.0.1');
  assert.equal(st.status.clients, 1);
  assert.ok(st.status.auxes.some((a) => a.aux === 0 && a.status === 'ready'));
  const l = await c.next('logs');
  assert.deepEqual(l.entries.map((e) => e.line), ['eerste regel']);
  logs.add('let op: iets');
  const live = await c.next('log');
  assert.equal(live.entry.line, 'let op: iets');
  assert.equal(live.entry.level, 'warn');
});

test('/admin geeft de admin-app, / de monitor-app', async (t) => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const web = mkdtempSync(join(tmpdir(), 'lv1-web-'));
  mkdirSync(join(web, 'admin'));
  writeFileSync(join(web, 'index.html'), 'MONITOR');
  writeFileSync(join(web, 'admin', 'index.html'), 'ADMIN');
  const { port } = await setup(t, undefined, undefined, undefined, undefined, { webRoot: web });
  const get = async (p: string) => (await fetch(`http://127.0.0.1:${port}${p}`)).text();
  assert.equal(await get('/'), 'MONITOR');
  assert.equal(await get('/admin'), 'ADMIN');
  assert.equal(await get('/admin/'), 'ADMIN');
  assert.equal(await get('/iets'), 'MONITOR');
});

test('DIM: master 20 dB zachter, uit zet terug, schuiven aan de master beëindigt DIM', async (t) => {
  const { connect, fake } = await setup(t);
  const a = await connect();
  const b = await connect();
  const st = await subscribed(a, 1);
  await subscribed(b, 1);
  assert.equal(st.dim, false);
  const before = st.snapshot!.master.db!;
  assert.equal((await a.request({ type: 'setDim', aux: 1, on: true })).type, 'ack');
  await b.next('dim', (m) => m.aux === 1 && m.on);
  await sleep(100);
  const sent = fake.sent('/Set/Track/Out/Gain').at(-1)!;
  assert.equal(sent.args[2], Math.max(-144, before - 20));
  // Nieuwe client ziet DIM in de beginstand.
  const c = await connect();
  assert.equal((await subscribed(c, 1)).dim, true);
  // Uit: terug naar de stand van ervoor.
  await a.request({ type: 'setDim', aux: 1, on: false });
  await b.next('dim', (m) => !m.on);
  await sleep(100);
  assert.equal(fake.sent('/Set/Track/Out/Gain').at(-1)!.args[2], before);
  // Aan, dan aan de master schuiven: DIM vervalt.
  await a.request({ type: 'setDim', aux: 1, on: true });
  const from = b.msgs.length;
  await a.request({ type: 'setMaster', aux: 1, gain: -3 });
  await b.next('dim', (m) => !m.on, 3000, from);
});

test('groep-ON: uit zet de kanalen uit, aan alleen de kanalen die aan stonden', async (t) => {
  const { connect, fake } = await setup(t);
  const a = await connect();
  await subscribed(a, 0);
  const members = [{ type: 0, index: 0 }, { type: 0, index: 1 }, { type: 0, index: 2 }];
  // Kanaal 2 staat vooraf uit.
  await a.request({ type: 'setSend', aux: 0, ch: members[2], on: false });
  await a.request({ type: 'setSend', aux: 0, ch: members[0], on: true });
  await a.request({ type: 'setSend', aux: 0, ch: members[1], on: true });
  await sleep(150);
  a.send({ type: 'defineGroup', aux: 0, group: { name: 'Drums', members } });
  const id = (await a.next('groups', (m) => m.groups.length === 1)).groups[0]!.id;
  const n = fake.sent('/Set/Aux/Send/On').length;
  await a.request({ type: 'setGroupOn', aux: 0, id, on: false });
  const off = await a.next('groups', (m) => m.groups[0]?.off === true);
  assert.equal(off.groups[0]!.off, true);
  await sleep(150);
  const offSent = fake.sent('/Set/Aux/Send/On').slice(n);
  assert.deepEqual(offSent.map((m) => [m.args[1], m.args[3]]), [[0, false], [1, false]]);
  const n2 = fake.sent('/Set/Aux/Send/On').length;
  await a.request({ type: 'setGroupOn', aux: 0, id, on: true });
  await a.next('groups', (m) => m.groups.length === 1 && !m.groups[0]!.off);
  await sleep(150);
  const onSent = fake.sent('/Set/Aux/Send/On').slice(n2);
  assert.deepEqual(onSent.map((m) => [m.args[1], m.args[3]]), [[0, true], [1, true]], 'kanaal 2 blijft uit');
});

test('IK-kanaal wordt bij het apparaat bewaard', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lv1-pin-'));
  const file = join(dir, 'devices.json');
  const { connect } = await setup(t, undefined, undefined, file);
  const a = await connect();
  a.send({ type: 'identify', device: 'phone-0001', name: 'iPhone' });
  assert.equal((await a.next('device')).pinned, null);
  await a.request({ type: 'pinChannel', ch: { type: 0, index: 5 } });
  assert.deepEqual((await a.next('device', (m) => !!m.pinned)).pinned, { type: 0, index: 5 });
  await sleep(50);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { id: string; pinned?: unknown }[];
  assert.deepEqual(saved.find((d) => d.id === 'phone-0001')?.pinned, { type: 0, index: 5 });
  await a.request({ type: 'pinChannel', ch: null });
  await a.next('device', (m) => m.pinned === null, 3000, 2);
});

test('verzoek aan de engineer: alleen als die meekijkt, één per 10 s, gezien gaat terug', async (t) => {
  const { connect } = await setup(t, undefined, '1234');
  const phone = await connect();
  phone.send({ type: 'identify', device: 'phone-0002', name: 'Android' });
  await phone.next('device');
  await subscribed(phone, 1);
  const none = await phone.request({ type: 'requestEngineer', text: 'meer gitaar' });
  assert.equal(none.type, 'error');
  assert.match((none as { message: string }).message, /niet online/);

  const eng = await connect();
  await eng.request({ type: 'login', pin: '1234' });
  await eng.request({ type: 'listDevices' });
  assert.equal((await phone.request({ type: 'requestEngineer', text: '  meer   gitaar, graag ' })).type, 'ack');
  const r = await eng.next('request');
  assert.equal(r.request.text, 'meer gitaar, graag');
  assert.equal(r.request.deviceName, 'Android');
  assert.equal(r.request.aux, 1);
  assert.equal(r.request.auxName, 'VOX');
  await phone.next('request');
  const again = await phone.request({ type: 'requestEngineer', text: 'nog meer' });
  assert.equal(again.type, 'error');
  // Muzikant mag niet afvinken, engineer wel.
  assert.equal((await phone.request({ type: 'ackRequest', id: r.request.id })).type, 'error');
  await eng.request({ type: 'ackRequest', id: r.request.id });
  assert.equal((await phone.next('requestAck')).id, r.request.id);
});
