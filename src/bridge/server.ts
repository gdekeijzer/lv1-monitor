/**
 * HTTP + WebSocket-server van de bridge. Vertaalt API-berichten (api.ts) naar de aux-pool en
 * stuurt veranderingen van de LV1 door naar wie op die aux geabonneerd is.
 */
import http from 'node:http';
import https from 'node:https';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { TRACK_TYPE_AUX, channelKey, type ChannelRef } from '../protocol/messages.ts';
import type { Lv1Client } from '../protocol/lv1-client.ts';
import { AuxPool } from './aux-pool.ts';
import { GroupMover, type GroupDef } from './groups.ts';
import { GroupStore } from './group-store.ts';
import { DeviceStore } from './device-store.ts';
import { ShowStore, type Show } from './show-store.ts';
import { ProfileStore, type ProfileMix } from './profile-store.ts';
import { mobileconfig, type TlsMaterial } from './tls.ts';
import { networkInterfaces } from 'node:os';
import { setupPage } from './setup-page.ts';
import { COLOR, LabelStore } from './label-store.ts';
import type { LogBuffer, LogEntry } from './log-buffer.ts';
import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type ConsoleInfo,
  type DeviceInfo,
  type EngineerRequest,
  type GroupState,
  type Role,
  type ShowInfo,
  type ProfileInfo,
  type BridgeStatus,
  BRIDGE_VERSION,
  type ServerMessage,
} from './api.ts';

export interface BridgeServerOptions {
  pool: AuxPool;
  store: GroupStore;
  /** Telefoons en hun vaste aux; zonder deze optie alleen in het geheugen. */
  devices?: DeviceStore;
  /** Bewaarde shows; zonder deze optie alleen in het geheugen. */
  shows?: ShowStore;
  /** Bewaarde profielen; zonder deze optie alleen in het geheugen. */
  profiles?: ProfileStore;
  host?: string;
  port?: number;
  /** Na een eigen wijziging krijgt een client de terugmelding van dat kanaal zo lang niet. */
  echoHoldMs?: number;
  groupIdleMs?: number;
  /** Weergavenamen en kleuren (admin); zonder deze optie alleen in het geheugen. */
  labels?: LabelStore;
  /** Logbuffer voor de live log in de admin. */
  logs?: LogBuffer;
  /** Naam van deze bridge (admin, mDNS). */
  bridgeName?: string;
  /** Adres van de LV1, voor de status. */
  lv1Host?: string;
  /** HTTPS + wss naast HTTP (zie tls.ts). Zonder deze optie alleen HTTP. */
  tls?: Pick<TlsMaterial, 'key' | 'cert' | 'caDer' | 'caPem' | 'caName'>;
  /** Poort voor HTTPS (standaard 8443; 0 = vrije poort). */
  httpsPort?: number;
  /** Map met de gebouwde PWA (web/dist); zonder deze optie alleen /ws en /health. */
  webRoot?: string;
  /** Pincode voor engineer-acties (groepen beheren). Zonder pincode is iedereen engineer. */
  engineerPin?: string;
  log?: (line: string) => void;
}

class BadRequest extends Error {}

interface Session {
  ws: WebSocket;
  role: Role;
  badLogins: number;
  /** Apparaat-ID na `identify`. */
  device?: string;
  /** Engineer die de apparatenlijst bekijkt en wijzigingen wil krijgen. */
  watchDevices: boolean;
  watchShows: boolean;
  watchProfiles: boolean;
  watchBridge: boolean;
  subs: Set<number>;
  /** `${aux}|${param}|${kanaal}` → tijdstip van de laatste eigen wijziging. */
  recentSets: Map<string, number>;
}

const MAX_AUX = 64;
const MAX_BAD_LOGINS = 5;
const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_NAME = 40;
/** DIM: zoveel dB zachter. */
const DIM_DB = 20;
const REQUEST_GAP_MS = 10_000;
const MAX_REQUEST_TEXT = 80;
const MAX_OPEN_REQUESTS = 50;

/** Vergelijking in constante tijd (via hashes, zodat de lengte niets verraadt). */
function samePin(a: string, b: string): boolean {
  const h = (x: string) => createHash('sha256').update(x).digest();
  return timingSafeEqual(h(a), h(b));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export class BridgeServer {
  readonly http: http.Server;
  readonly https?: https.Server;
  /** Poort waarop HTTPS luistert, na listen(). */
  httpsPort?: number;
  private readonly wss: WebSocketServer;
  private readonly sessions = new Set<Session>();
  private readonly movers = new Map<number, GroupMover>();
  private readonly opts: BridgeServerOptions;
  private readonly started = Date.now();
  private readonly pool: AuxPool;
  private readonly store: GroupStore;
  private readonly devices: DeviceStore;
  private readonly shows: ShowStore;
  private readonly profiles: ProfileStore;
  private readonly labels: LabelStore;
  private statusTimer?: ReturnType<typeof setInterval>;
  private readonly onLogEntry = (e: LogEntry) => {
    for (const s of this.sessions) if (s.watchBridge && s.role === 'engineer') this.send(s, { type: 'log', entry: e });
  };
  /** Lopende profieltoepassing per aux (gedoseerd versturen). */
  /** DIM aan: aux → masterniveau van ervoor. */
  private readonly dims = new Map<number, number>();
  /** Groep uit: "aux|groep" → kanalen die aan stonden. */
  private readonly groupOff = new Map<string, ChannelRef[]>();
  /** Open verzoeken aan de engineer (niet bewaard) en wanneer elk apparaat het laatst vroeg. */
  private readonly requests = new Map<string, EngineerRequest>();
  private readonly lastRequest = new Map<string, number>();
  private readonly applying = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(opts: BridgeServerOptions) {
    this.opts = opts;
    this.pool = opts.pool;
    this.store = opts.store;
    this.devices = opts.devices ?? new DeviceStore();
    this.shows = opts.shows ?? new ShowStore();
    this.profiles = opts.profiles ?? new ProfileStore();
    this.labels = opts.labels ?? new LabelStore();
    opts.logs?.on('entry', this.onLogEntry);
    this.http = http.createServer((req, res) => this.onHttp(req, res));
    if (opts.tls) this.https = https.createServer({ key: opts.tls.key, cert: opts.tls.cert }, (req, res) => this.onHttp(req, res));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    for (const srv of [this.http, this.https]) {
      srv?.on('upgrade', (req, socket, head) => {
        if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') {
          socket.destroy();
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
      });
      // Een kapotte TLS-handshake (telefoon zonder CA) is geen reden om te stoppen.
      srv?.on('tlsClientError', () => {});
    }
    this.wss.on('connection', (ws) => this.onConnection(ws));
    // Fouten van de onderliggende HTTP-server (bijv. poort bezet) komen via listen() terug.
    this.wss.on('error', () => {});

    this.pool.on('status', (aux, status, detail) => {
      this.toSubscribers(aux, { type: 'status', aux, status, detail });
      if (aux === this.pool.primaryAux) this.broadcast({ type: 'console', console: this.consoleInfo() });
    });
    this.pool.on('ready', (aux) => {
      for (const s of this.sessions) if (s.subs.has(aux)) this.send(s, this.stateMessage(aux));
      if (aux === this.pool.primaryAux) this.broadcast({ type: 'console', console: this.consoleInfo() });
    });
    this.pool.on('change', (aux, changes) => this.onChange(aux, changes));
    this.pool.on('log', (aux, line) => this.log(`[aux ${aux}] ${line}`));
  }

  private log(line: string) {
    this.opts.log?.(line);
  }

  /** Start HTTP (en HTTPS als tls gezet is). Geeft de HTTP-poort; de HTTPS-poort staat in httpsPort. */
  async listen(): Promise<number> {
    const start = (srv: http.Server | https.Server, port: number) =>
      new Promise<number>((resolve, reject) => {
        srv.once('error', reject);
        srv.listen(port, this.opts.host ?? '0.0.0.0', () => {
          srv.off('error', reject);
          resolve((srv.address() as AddressInfo).port);
        });
      });
    const port = await start(this.http, this.opts.port ?? 8080);
    if (this.https) {
      try {
        this.httpsPort = await start(this.https, this.opts.httpsPort ?? 8443);
      } catch (err) {
        this.http.close();
        throw err;
      }
    }
    return port;
  }

  async close(): Promise<void> {
    for (const m of this.movers.values()) m.dispose();
    for (const t of this.applying.values()) clearTimeout(t);
    clearInterval(this.statusTimer);
    this.opts.logs?.off('entry', this.onLogEntry);
    this.devices.flush();
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await Promise.all(
      [this.http, this.https].map((srv) => {
        if (!srv?.listening) return undefined;
        const closed = new Promise<void>((r) => srv.close(() => r()));
        srv.closeAllConnections();
        return closed;
      }),
    );
  }

  /** Map met de web-apps, als die bestaat. */
  get webRoot(): string | undefined {
    return this.opts.webRoot;
  }

  // ---------------------------------------------------------------- HTTP

  private onHttp(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method === 'GET' && req.url === '/health') {
      const auxes = this.pool.health();
      const ok = auxes.find((a) => a.aux === this.pool.primaryAux)?.status === 'ready';
      res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok,
          uptimeSec: Math.round((Date.now() - this.started) / 1000),
          clients: this.sessions.size,
      addresses: Object.values(networkInterfaces())
        .flat()
        .filter((x) => x && x.family === 'IPv4' && !x.internal)
        .map((x) => x!.address),
          console: this.consoleInfo(),
          auxes,
        }),
      );
      return;
    }
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/setup') {
      const tls = this.opts.tls;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(
        setupPage({
          host: req.headers.host ?? 'localhost',
          secure: !!(req.socket as { encrypted?: boolean }).encrypted,
          httpPort: (this.http.address() as AddressInfo | null)?.port ?? 8080,
          httpsPort: this.httpsPort,
          caName: tls?.caName,
        }),
      );
      return;
    }
    if (req.method === 'GET' && this.opts.tls && path === '/lv1-monitor-ca.mobileconfig') {
      res.writeHead(200, {
        'content-type': 'application/x-apple-aspen-config',
        'content-disposition': 'attachment; filename="lv1-monitor.mobileconfig"',
      });
      res.end(mobileconfig(this.opts.tls));
      return;
    }
    if (req.method === 'GET' && this.opts.tls && path === '/lv1-monitor-ca.crt') {
      res.writeHead(200, {
        'content-type': 'application/x-x509-ca-cert',
        'content-disposition': 'attachment; filename="lv1-monitor-ca.crt"',
      });
      res.end(this.opts.tls.caDer);
      return;
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && this.opts.webRoot) {
      void this.serveStatic(req, res, this.opts.webRoot);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('niet gevonden\n');
  }

  /** Statische bestanden van de PWA; onbekende paden krijgen index.html (app-routes). */
  private async serveStatic(req: http.IncomingMessage, res: http.ServerResponse, root: string) {
    const base = resolve(root);
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let file = normalize(join(base, path));
    if (file !== base && !file.startsWith(base + sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    } catch {
      // App-routes: /admin/… hoort bij de admin, de rest bij de monitor-app.
      file = extname(path) ? '' : path === '/admin' || path.startsWith('/admin/') ? join(base, 'admin', 'index.html') : join(base, 'index.html');
    }
    try {
      if (!file) throw new Error('niet gevonden');
      const body = await readFile(file);
      const type = MIME[extname(file)] ?? 'application/octet-stream';
      // index.html en de service worker nooit cachen, de gehashte assets wel.
      const cache = file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, { 'content-type': type, 'cache-control': cache });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('niet gevonden\n');
    }
  }

  // ---------------------------------------------------------------- WebSocket

  private onConnection(ws: WebSocket) {
    const pinRequired = !!this.opts.engineerPin;
    const session: Session = {
      ws,
      role: pinRequired ? 'musician' : 'engineer',
      badLogins: 0,
      watchDevices: false,
      watchShows: false,
      watchProfiles: false,
      watchBridge: false,
      subs: new Set(),
      recentSets: new Map(),
    };
    this.sessions.add(session);
    this.send(session, {
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      console: this.consoleInfo(),
      role: session.role,
      pinRequired,
      httpsPort: this.httpsPort,
    });
    this.send(session, { type: 'labels', channels: this.labels.get().channels });
    ws.on('message', (data, isBinary) => {
      let msg: ClientMessage | undefined;
      try {
        if (isBinary) throw new BadRequest('alleen tekstberichten (JSON)');
        msg = JSON.parse(data.toString()) as ClientMessage;
        if (typeof msg !== 'object' || msg === null) throw new BadRequest('bericht moet een JSON-object zijn');
        this.handle(session, msg);
        if (msg.req !== undefined) this.send(session, { type: 'ack', req: msg.req });
      } catch (err) {
        const message = err instanceof SyntaxError ? 'ongeldige JSON' : (err as Error).message;
        if (!(err instanceof BadRequest) && !(err instanceof SyntaxError)) this.log(`fout bij ${msg?.type}: ${message}`);
        this.send(session, { type: 'error', req: msg?.req, message });
      }
    });
    ws.on('close', () => {
      this.sessions.delete(session);
      for (const aux of session.subs) this.pool.release(aux);
      if (session.device) this.devicesChanged();
    });
    ws.on('error', () => {});
  }

  private handle(s: Session, m: ClientMessage) {
    switch (m.type) {
      case 'login': {
        const pin = this.opts.engineerPin;
        if (!pin) {
          this.send(s, { type: 'role', role: 'engineer' });
          return;
        }
        if (typeof m.pin !== 'string' || !samePin(m.pin, pin)) {
          s.badLogins++;
          this.log(`verkeerde engineer-pincode (${s.badLogins}×)`);
          // Na vijf pogingen de verbinding dicht: raden kost dan een herverbinding per vijf.
          if (s.badLogins >= MAX_BAD_LOGINS) setTimeout(() => s.ws.close(4003, 'te veel pogingen'), 50);
          throw new BadRequest('verkeerde pincode');
        }
        s.role = 'engineer';
        this.send(s, { type: 'role', role: 'engineer' });
        if (s.device) this.sendDevice(s);
        return;
      }
      case 'identify': {
        if (typeof m.device !== 'string' || !DEVICE_ID.test(m.device)) throw new BadRequest('device moet een ID van 8–64 tekens zijn');
        s.device = m.device;
        this.devices.seen(m.device, cleanName(m.name) ?? 'Apparaat');
        this.sendDevice(s);
        this.devicesChanged();
        return;
      }
      case 'subscribe': {
        const aux = auxIndex(m.aux);
        this.checkAuxAllowed(s, aux);
        if (!s.subs.has(aux)) {
          s.subs.add(aux);
          this.pool.acquire(aux);
        }
        this.send(s, this.stateMessage(aux));
        return;
      }
      case 'unsubscribe': {
        const aux = auxIndex(m.aux);
        if (s.subs.delete(aux)) this.pool.release(aux);
        return;
      }
      case 'setSend': {
        const { aux, client } = this.ready(s, m.aux);
        const ch = channel(m.ch);
        const key = channelKey(ch);
        if (m.gain !== undefined) this.mark(s, aux, 'gain', key), this.must(client.setSendGain(ch, num(m.gain, 'gain')));
        if (m.on !== undefined) this.mark(s, aux, 'on', key), this.must(client.setSendOn(ch, bool(m.on, 'on')));
        if (m.pan !== undefined) this.mark(s, aux, 'pan', key), this.must(client.setSendPan(ch, num(m.pan, 'pan')));
        return;
      }
      case 'setMaster': {
        const { aux, client } = this.ready(s, m.aux);
        if (m.gain !== undefined) {
          this.mark(s, aux, 'master', '');
          this.must(client.setMasterGain(num(m.gain, 'gain')));
          // Zelf aan de master schuiven tijdens DIM: DIM vervalt, het nieuwe niveau blijft.
          if (this.dims.delete(aux)) this.toSubscribers(aux, { type: 'dim', aux, on: false });
        }
        if (m.muted !== undefined) this.mark(s, aux, 'mute', ''), this.must(client.setMasterMute(bool(m.muted, 'muted')));
        return;
      }
      case 'setEq': {
        const { aux, client } = this.ready(s, m.aux);
        const band = num(m.band, 'band');
        if (!Number.isInteger(band) || band < 1 || band > 4) throw new BadRequest('band moet 1–4 zijn');
        if (m.freq !== undefined) this.mark(s, aux, 'eq', String(band)), this.must(client.setEqFreq(band, num(m.freq, 'freq')));
        if (m.gain !== undefined) this.mark(s, aux, 'eq', String(band)), this.must(client.setEqGain(band, num(m.gain, 'gain')));
        return;
      }
      case 'defineGroup': {
        this.requireEngineer(s);
        const aux = this.subscribed(s, m.aux);
        const g = m.group;
        if (typeof g !== 'object' || g === null) throw new BadRequest('group ontbreekt');
        if (typeof g.name !== 'string' || !g.name.trim()) throw new BadRequest('groep heeft een naam nodig');
        if (!Array.isArray(g.members)) throw new BadRequest('members moet een lijst zijn');
        if (g.id !== undefined && (typeof g.id !== 'string' || !g.id)) throw new BadRequest('id moet een tekst zijn');
        if (g.color !== undefined && (typeof g.color !== 'string' || !COLOR.test(g.color))) throw new BadRequest('kleur moet #rrggbb zijn');
        const members = dedupe(g.members.map(channel));
        if (g.id) this.movers.get(aux)?.forget(g.id);
        this.store.upsert(aux, { id: g.id, name: cleanName(g.name) ?? g.name.trim(), members, color: g.color });
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
        this.showsChanged();
        return;
      }
      case 'deleteGroup': {
        this.requireEngineer(s);
        const aux = this.subscribed(s, m.aux);
        if (!this.store.remove(aux, String(m.id))) throw new BadRequest(`onbekende groep '${m.id}'`);
        this.groupOff.delete(`${aux}|${String(m.id)}`);
        this.movers.get(aux)?.forget(String(m.id));
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
        this.showsChanged();
        return;
      }
      case 'listDevices': {
        this.requireEngineer(s);
        s.watchDevices = true;
        this.send(s, { type: 'devices', devices: this.deviceInfos() });
        for (const request of this.requests.values()) this.send(s, { type: 'request', request });
        return;
      }
      case 'setDevice': {
        this.requireEngineer(s);
        const id = String(m.device);
        const patch: { name?: string; aux?: number | null } = {};
        if (m.name !== undefined) {
          const name = cleanName(m.name);
          if (!name) throw new BadRequest('naam mag niet leeg zijn');
          patch.name = name;
        }
        if (m.aux !== undefined) patch.aux = m.aux === null ? null : auxIndex(m.aux);
        if (!this.devices.update(id, patch)) throw new BadRequest('onbekend apparaat');
        this.applyDeviceChange(id);
        return;
      }
      case 'forgetDevice': {
        this.requireEngineer(s);
        const id = String(m.device);
        if (!this.devices.remove(id)) throw new BadRequest('onbekend apparaat');
        // Nog verbonden? Dan meldt hij zich bij de volgende verbinding als nieuw (los) apparaat.
        for (const x of this.sessions) if (x.device === id) this.devices.seen(id, 'Apparaat');
        this.applyDeviceChange(id);
        return;
      }
      case 'listShows': {
        this.requireEngineer(s);
        s.watchShows = true;
        this.send(s, this.showsMessage());
        return;
      }
      case 'saveShow': {
        this.requireEngineer(s);
        const name = m.name === undefined ? undefined : cleanName(m.name);
        if (m.name !== undefined && !name) throw new BadRequest('naam mag niet leeg zijn');
        if (m.id === undefined && !name) throw new BadRequest('een nieuwe show heeft een naam nodig');
        const show = this.shows.save({
          id: m.id === undefined ? undefined : String(m.id),
          name,
          groups: this.store.snapshot(),
          devices: this.devices.bindings(),
        });
        if (!show) throw new BadRequest('onbekende show');
        this.log(`show "${show.name}" bewaard`);
        this.showsChanged();
        return;
      }
      case 'loadShow': {
        this.requireEngineer(s);
        const show = this.shows.get(String(m.id));
        if (!show) throw new BadRequest('onbekende show');
        this.loadShow(show);
        return;
      }
      case 'deleteShow': {
        this.requireEngineer(s);
        if (!this.shows.remove(String(m.id))) throw new BadRequest('onbekende show');
        this.showsChanged();
        return;
      }
      case 'reorderGroups': {
        this.requireEngineer(s);
        const aux = auxIndex(m.aux);
        if (!Array.isArray(m.ids)) throw new BadRequest('ids moet een lijst zijn');
        this.store.reorder(aux, m.ids.map(String));
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
        this.showsChanged();
        return;
      }
      case 'copyGroup': {
        this.requireEngineer(s);
        const aux = auxIndex(m.aux);
        const to = auxIndex(m.toAux);
        const g = this.group(aux, m.id);
        // Bestaat er op de doel-aux al een groep met die naam, dan vervangen we die.
        const same = this.store.list(to).find((x) => x.name.toLowerCase() === g.name.toLowerCase());
        this.store.upsert(to, { id: same?.id, name: g.name, members: g.members, color: g.color });
        this.toSubscribers(to, { type: 'groups', aux: to, groups: this.groupStates(to) });
        this.showsChanged();
        return;
      }
      case 'setAuxLabel': {
        this.requireEngineer(s);
        const aux = auxIndex(m.aux);
        const patch: { name?: string | null; color?: string | null } = {};
        if (m.name !== undefined) patch.name = m.name === null ? null : (cleanName(m.name) ?? null);
        if (m.color !== undefined) {
          if (m.color !== null && (typeof m.color !== 'string' || !COLOR.test(m.color))) throw new BadRequest('kleur moet #rrggbb zijn');
          patch.color = m.color;
        }
        this.labels.setAux(aux, patch);
        this.broadcast({ type: 'console', console: this.consoleInfo() });
        return;
      }
      case 'setChannelColor': {
        this.requireEngineer(s);
        const ch = channel(m.ch);
        if (m.color !== null && (typeof m.color !== 'string' || !COLOR.test(m.color))) throw new BadRequest('kleur moet #rrggbb zijn');
        this.labels.setChannel(channelKey(ch), m.color);
        this.broadcast({ type: 'labels', channels: this.labels.get().channels });
        return;
      }
      case 'watchBridge': {
        this.requireEngineer(s);
        s.watchBridge = true;
        this.send(s, { type: 'bridgeStatus', status: this.bridgeStatus() });
        this.send(s, { type: 'logs', entries: this.opts.logs?.recent(300) ?? [] });
        this.statusTimer ??= setInterval(() => this.pushBridgeStatus(), 2000);
        return;
      }
      case 'listProfiles': {
        this.requireEngineer(s);
        s.watchProfiles = true;
        this.send(s, this.profilesMessage());
        return;
      }
      case 'saveProfile': {
        this.requireEngineer(s);
        const { aux, client } = this.ready(s, m.aux);
        const name = m.name === undefined ? undefined : cleanName(m.name);
        if (m.name !== undefined && !name) throw new BadRequest('naam mag niet leeg zijn');
        if (m.id === undefined && !name) throw new BadRequest('een nieuw profiel heeft een naam nodig');
        const st = client.state;
        const mix: ProfileMix = {
          // Alleen echte bronnen; aux-naar-aux (type 25) hoort niet in een profiel.
          sends: [...st.channels.values()].filter((c) => c.type <= 2).map((c) => ({ type: c.type, index: c.index, name: c.name, gain: c.gain, on: c.on, pan: c.pan })),
          master: { gain: st.master.db, muted: st.master.muted },
          eq: [...st.eq].map(([band, b]) => ({ band, freq: b.freq, gain: b.gain })),
        };
        const groups = this.store.list(aux).map((g) => ({ name: g.name, members: g.members }));
        const p = this.profiles.save({ id: m.id === undefined ? undefined : String(m.id), name, fromAux: aux, groups, mix });
        if (!p) throw new BadRequest('onbekend profiel');
        this.log(`profiel "${p.name}" bewaard vanaf aux ${aux}`);
        this.profilesChanged();
        return;
      }
      case 'applyProfile': {
        this.requireEngineer(s);
        const { aux, client } = this.ready(s, m.aux);
        const p = this.profiles.get(String(m.id));
        if (!p) throw new BadRequest('onbekend profiel');
        // Groepen vervangen; een lopend gebaar op deze aux vervalt.
        this.store.setAux(aux, p.groups);
        this.forgetGroupOff(aux);
        this.movers.get(aux)?.dispose();
        this.movers.delete(aux);
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
        this.showsChanged();
        const ops = mixOps(client, p.mix);
        this.runPaced(aux, ops);
        const message = `Profiel "${p.name}" staat op ${this.auxName(aux)}: ${ops.length} ${ops.length === 1 ? 'wijziging' : 'wijzigingen'} naar de console`;
        this.log(message);
        this.send(s, { type: 'notice', message });
        return;
      }
      case 'deleteProfile': {
        this.requireEngineer(s);
        if (!this.profiles.remove(String(m.id))) throw new BadRequest('onbekend profiel');
        this.profilesChanged();
        return;
      }
      case 'setGroup': {
        const { aux } = this.ready(s, m.aux);
        const g = this.group(aux, m.id);
        // Geen echo-onderdrukking voor de leden: die zitten niet onder de vinger van de
        // afzender, en hij moet ze juist zien meebewegen.
        const position = this.mover(aux).move(g, num(m.value, 'value'));
        this.toSubscribers(aux, { type: 'group', aux, id: g.id, position });
        return;
      }
      case 'endGroup': {
        const aux = this.subscribed(s, m.aux);
        this.group(aux, m.id);
        this.movers.get(aux)?.end(m.id);
        this.pool.get(aux)?.flush();
        return;
      }
      case 'setDim': {
        const { aux, client } = this.ready(s, m.aux);
        const on = bool(m.on, 'on');
        if (on !== this.dims.has(aux)) {
          if (on) {
            const before = client.state.master.db;
            if (before === undefined) throw new BadRequest('het masterniveau is nog niet bekend');
            this.must(client.setMasterGain(Math.max(-144, before - DIM_DB)));
            this.dims.set(aux, before);
          } else {
            const before = this.dims.get(aux)!;
            this.dims.delete(aux);
            this.must(client.setMasterGain(before));
          }
          client.flush();
        }
        this.toSubscribers(aux, { type: 'dim', aux, on });
        return;
      }
      case 'setGroupOn': {
        const { aux, client } = this.ready(s, m.aux);
        const g = this.group(aux, m.id);
        const on = bool(m.on, 'on');
        const key = `${aux}|${g.id}`;
        if (!on && !this.groupOff.has(key)) {
          const wasOn = g.members.filter((ch) => client.state.channels.get(channelKey(ch))?.on);
          for (const ch of wasOn) this.must(client.setSendOn(ch, false));
          this.groupOff.set(key, wasOn);
        } else if (on && this.groupOff.has(key)) {
          const list = this.groupOff.get(key)!;
          this.groupOff.delete(key);
          for (const ch of list) this.must(client.setSendOn(ch, true));
        }
        client.flush();
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
        return;
      }
      case 'pinChannel': {
        if (!s.device) throw new BadRequest('meld dit apparaat eerst aan (identify)');
        const ch = m.ch === null ? null : channel(m.ch);
        if (!this.devices.update(s.device, { pinned: ch })) throw new BadRequest('onbekend apparaat');
        for (const x of this.sessions) if (x.device === s.device) this.sendDevice(x);
        return;
      }
      case 'requestEngineer': {
        if (!s.device) throw new BadRequest('meld dit apparaat eerst aan (identify)');
        if (typeof m.text !== 'string') throw new BadRequest('text moet een tekst zijn');
        const text = m.text.replace(/\s+/g, ' ').trim().slice(0, MAX_REQUEST_TEXT);
        if (!text) throw new BadRequest('het verzoek is leeg');
        const now = Date.now();
        const last = this.lastRequest.get(s.device);
        if (last !== undefined && now - last < REQUEST_GAP_MS) throw new BadRequest('even wachten: één verzoek per 10 seconden');
        const engineers = [...this.sessions].filter((x) => x.watchDevices && x.role === 'engineer');
        if (!engineers.length) throw new BadRequest('de engineer is nu niet online');
        this.lastRequest.set(s.device, now);
        const d = this.devices.get(s.device);
        const aux = d?.aux ?? [...s.subs][0] ?? null;
        const request: EngineerRequest = {
          id: randomBytes(6).toString('hex'),
          device: s.device,
          deviceName: d?.name ?? 'Apparaat',
          aux,
          ...(aux !== null ? { auxName: this.consoleInfo().auxes.find((a) => a.index === aux)?.name ?? `Aux ${aux + 1}` } : {}),
          text,
          at: now,
        };
        this.requests.set(request.id, request);
        while (this.requests.size > MAX_OPEN_REQUESTS) this.requests.delete(this.requests.keys().next().value!);
        this.log(`verzoek van "${request.deviceName}"${request.auxName ? ` (${request.auxName})` : ''}: ${text}`);
        this.toRequestParties(request.device, { type: 'request', request });
        return;
      }
      case 'ackRequest': {
        this.requireEngineer(s);
        const r = this.requests.get(String(m.id));
        if (!r) return; // al gezien door een andere engineer
        this.requests.delete(r.id);
        this.toRequestParties(r.device, { type: 'requestAck', id: r.id });
        return;
      }
      default:
        throw new BadRequest(`onbekend berichttype '${(m as { type?: unknown }).type}'`);
    }
  }

  /** Groepen van deze aux vervangen: "groep uit" van de oude groepen vervalt (kanalen blijven zoals ze zijn). */
  private forgetGroupOff(aux: number) {
    for (const k of [...this.groupOff.keys()]) if (k.startsWith(`${aux}|`)) this.groupOff.delete(k);
  }

  /** Engineers die meekijken plus de sessies van het apparaat dat het verzoek stuurde. */
  private toRequestParties(device: string, msg: ServerMessage) {
    for (const x of this.sessions) if ((x.watchDevices && x.role === 'engineer') || x.device === device) this.send(x, msg);
  }

  private requireEngineer(s: Session) {
    if (s.role !== 'engineer') throw new BadRequest('alleen de engineer mag dit');
  }

  // ---------------------------------------------------------------- apparaten

  /** Moet deze sessie zich aan de aux van zijn apparaat houden? Alleen muzikanten, en alleen met pincode. */
  private restricted(s: Session): boolean {
    return !!this.opts.engineerPin && s.role !== 'engineer';
  }

  /** Muzikant: alleen de eigen aux. Een los apparaat krijgt de eerste aux die het kiest. */
  private checkAuxAllowed(s: Session, aux: number) {
    if (!this.restricted(s)) return;
    if (!s.device) throw new BadRequest('meld dit apparaat eerst aan (identify)');
    const d = this.devices.get(s.device) ?? this.devices.seen(s.device, 'Apparaat');
    if (d.aux === null) {
      this.devices.update(d.id, { aux });
      this.log(`apparaat "${d.name}" vast aan aux ${aux}`);
      this.applyDeviceChange(d.id);
      return;
    }
    if (d.aux !== aux) throw new BadRequest(`deze telefoon hoort bij ${this.auxName(d.aux)}; vraag de engineer om te wisselen`);
  }

  /** Na een wijziging: verbonden sessies van dit apparaat bijwerken en de lijst doorsturen. */
  private applyDeviceChange(id: string) {
    const d = this.devices.get(id);
    for (const s of this.sessions) {
      if (s.device !== id) continue;
      // Aan een andere aux gekoppeld: oude abonnementen van een muzikant vervallen.
      if (d && d.aux !== null && this.restricted(s)) {
        for (const aux of s.subs) {
          if (aux === d.aux) continue;
          s.subs.delete(aux);
          this.pool.release(aux);
        }
      }
      this.sendDevice(s);
    }
    this.devicesChanged();
  }

  private sendDevice(s: Session) {
    const d = s.device ? this.devices.get(s.device) : undefined;
    if (!d) return;
    this.send(s, { type: 'device', id: d.id, name: d.name, aux: d.aux, locked: this.restricted(s) && d.aux !== null, pinned: d.pinned ?? null });
  }

  private deviceInfos(): DeviceInfo[] {
    const online = new Set([...this.sessions].map((s) => s.device));
    return this.devices.list().map((d) => ({ ...d, online: online.has(d.id) }));
  }

  private devicesChanged() {
    let list: DeviceInfo[] | undefined;
    for (const s of this.sessions) {
      if (!s.watchDevices || s.role !== 'engineer') continue;
      list ??= this.deviceInfos();
      this.send(s, { type: 'devices', devices: list });
    }
    this.showsChanged();
  }

  // ---------------------------------------------------------------- shows

  private loadShow(show: Show) {
    // Groepen vervangen; lopende gebaren op die auxen vervallen.
    for (const aux of this.store.replaceAll(show.groups)) {
      this.forgetGroupOff(aux);
      this.movers.get(aux)?.dispose();
      this.movers.delete(aux);
      this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
    }
    this.shows.setActive(show.id);
    for (const id of this.devices.applyBindings(show.devices)) this.applyDeviceChange(id);
    this.log(`show "${show.name}" geladen`);
    this.showsChanged();
  }

  // ---------------------------------------------------------------- profielen

  /**
   * Veel waarden tegelijk naar de LV1, in porties: 25 per 50 ms (≈ 500/s). Stopt als de
   * verbinding wegvalt; een nieuwe toepassing op dezelfde aux vervangt de lopende.
   */
  private runPaced(aux: number, ops: (() => boolean)[]) {
    clearTimeout(this.applying.get(aux));
    this.applying.delete(aux);
    let i = 0;
    const step = () => {
      const client = this.pool.get(aux);
      if (!client || client.status !== 'ready') {
        if (i < ops.length) this.log(`[aux ${aux}] profiel afgebroken: ${ops.length - i} waarden niet verstuurd (geen verbinding)`);
        this.applying.delete(aux);
        return;
      }
      for (const end = Math.min(ops.length, i + 25); i < end; i++) ops[i]!();
      if (i < ops.length) this.applying.set(aux, setTimeout(step, 50));
      else this.applying.delete(aux);
    };
    step();
  }

  // ---------------------------------------------------------------- bridge-status

  bridgeStatus(): BridgeStatus {
    const p = this.pool.get(this.pool.primaryAux);
    return {
      name: this.opts.bridgeName ?? 'LV1 Monitor',
      version: BRIDGE_VERSION,
      uptimeSec: Math.round((Date.now() - this.started) / 1000),
      httpPort: (this.http.address() as AddressInfo | null)?.port,
      httpsPort: this.httpsPort,
      pinRequired: !!this.opts.engineerPin,
      clients: this.sessions.size,
      addresses: Object.values(networkInterfaces())
        .flat()
        .filter((x) => x && x.family === 'IPv4' && !x.internal)
        .map((x) => x!.address),
      lv1: { host: this.opts.lv1Host ?? '', port: p?.currentPort, status: p?.status ?? 'idle', version: p?.state.version, scene: p?.state.sceneName },
      auxes: this.pool.health(),
    };
  }

  private pushBridgeStatus() {
    const watchers = [...this.sessions].filter((s) => s.watchBridge && s.role === 'engineer');
    if (!watchers.length) {
      clearInterval(this.statusTimer);
      this.statusTimer = undefined;
      return;
    }
    const status = this.bridgeStatus();
    for (const s of watchers) this.send(s, { type: 'bridgeStatus', status });
  }

  private profilesMessage(): ServerMessage {
    const profiles: ProfileInfo[] = this.profiles.list().map((p) => ({
      id: p.id,
      name: p.name,
      updated: p.updated,
      fromAux: p.fromAux,
      groups: p.groups.length,
      channelsOn: p.mix.sends.filter((x) => x.on && x.gain > -144).length,
    }));
    return { type: 'profiles', profiles };
  }

  private profilesChanged() {
    let msg: ServerMessage | undefined;
    for (const s of this.sessions) {
      if (!s.watchProfiles || s.role !== 'engineer') continue;
      msg ??= this.profilesMessage();
      this.send(s, msg);
    }
  }

  private showsMessage(): ServerMessage {
    const active = this.shows.active;
    const dirty =
      !!active &&
      (canonical(active.groups) !== canonical(this.store.snapshot()) || canonical(active.devices) !== canonical(this.devices.bindings()));
    const shows: ShowInfo[] = this.shows.list().map((x) => ({
      id: x.id,
      name: x.name,
      updated: x.updated,
      groups: Object.values(x.groups).reduce((n, l) => n + l.length, 0),
      devices: Object.keys(x.devices).length,
    }));
    return { type: 'shows', shows, active: active?.id ?? null, dirty };
  }

  private showsChanged() {
    let msg: ServerMessage | undefined;
    for (const s of this.sessions) {
      if (!s.watchShows || s.role !== 'engineer') continue;
      msg ??= this.showsMessage();
      this.send(s, msg);
    }
  }

  private auxName(aux: number): string {
    const name = this.consoleInfo().auxes.find((a) => a.index === aux)?.name;
    return name ? `"${name}"` : `aux ${aux + 1}`;
  }

  private subscribed(s: Session, raw: unknown): number {
    const aux = auxIndex(raw);
    if (!s.subs.has(aux)) throw new BadRequest(`niet geabonneerd op aux ${aux}`);
    return aux;
  }

  private ready(s: Session, raw: unknown): { aux: number; client: Lv1Client } {
    const aux = this.subscribed(s, raw);
    const client = this.pool.get(aux);
    if (!client || client.status !== 'ready') throw new BadRequest(`aux ${aux} is niet verbonden met de LV1`);
    return { aux, client };
  }

  private must(ok: boolean) {
    if (!ok) throw new BadRequest('niet verstuurd: geen verbinding met de LV1');
  }

  private group(aux: number, id: unknown): GroupDef {
    const g = this.store.find(aux, String(id));
    if (!g) throw new BadRequest(`onbekende groep '${String(id)}'`);
    return g;
  }

  private mover(aux: number): GroupMover {
    let m = this.movers.get(aux);
    if (!m) {
      m = new GroupMover({
        getGain: (ch) => this.pool.get(aux)?.sendGain(ch),
        setGain: (ch, db) => void this.pool.get(aux)?.setSendGain(ch, db),
        idleMs: this.opts.groupIdleMs,
      });
      this.movers.set(aux, m);
    }
    return m;
  }

  private groupStates(aux: number): GroupState[] {
    const mover = this.movers.get(aux);
    return this.store.list(aux).map((g) => ({
      ...g,
      position: mover?.position(g.id) ?? 0,
      ...(this.groupOff.has(`${aux}|${g.id}`) ? { off: true } : {}),
    }));
  }

  // ---------------------------------------------------------------- uitgaand

  private mark(s: Session, aux: number, param: string, key: string) {
    s.recentSets.set(`${aux}|${param}|${key}`, Date.now());
  }

  /** Was dit een eigen wijziging van deze client, kort geleden? Dan de terugmelding overslaan. */
  private isOwnEcho(s: Session, aux: number, param: string, key: string): boolean {
    const t = s.recentSets.get(`${aux}|${param}|${key}`);
    return t !== undefined && Date.now() - t < (this.opts.echoHoldMs ?? 500);
  }

  private onChange(aux: number, changes: import('../protocol/mix-state.ts').StateChange[]) {
    const client = this.pool.get(aux);
    if (!client) return;
    for (const c of changes) {
      if (c.what === 'console' || c.what === 'tracks') {
        if (aux === this.pool.primaryAux) this.broadcast({ type: 'console', console: this.consoleInfo() });
        continue;
      }
      // Tijdens de beginstand komt alles in één keer via 'ready' → 'state'.
      if (client.status !== 'ready') continue;
      for (const s of this.sessions) {
        if (!s.subs.has(aux)) continue;
        switch (c.what) {
          case 'send': {
            const key = c.key;
            if (['gain', 'on', 'pan'].some((p) => this.isOwnEcho(s, aux, p, key))) continue;
            this.send(s, { type: 'send', aux, channel: { ...c.channel } });
            break;
          }
          case 'channels':
            this.send(s, { type: 'channels', aux, channels: [...client.state.channels.values()].map((x) => ({ ...x })) });
            break;
          case 'master':
            if (this.isOwnEcho(s, aux, 'master', '') || this.isOwnEcho(s, aux, 'mute', '')) continue;
            this.send(s, { type: 'master', aux, gain: client.state.master.db, muted: client.state.master.muted });
            break;
          case 'eq':
            if (this.isOwnEcho(s, aux, 'eq', String(c.band))) continue;
            this.send(s, { type: 'eq', aux, band: c.band, values: { ...client.state.eq.get(c.band) } });
            break;
        }
      }
    }
  }

  private stateMessage(aux: number): ServerMessage {
    const client = this.pool.get(aux);
    const status = client?.status ?? 'idle';
    return {
      type: 'state',
      aux,
      status,
      snapshot: status === 'ready' ? client!.state.snapshot() : undefined,
      groups: this.groupStates(aux),
      dim: this.dims.has(aux),
    };
  }

  consoleInfo(): ConsoleInfo {
    const p = this.pool.get(this.pool.primaryAux);
    const st = p?.state;
    return {
      status: p?.status ?? 'idle',
      version: st?.version,
      scene: st?.sceneName,
      auxes: (st?.tracks ?? [])
        .filter((t) => t.type === TRACK_TYPE_AUX)
        .map((t) => {
          const l = this.labels.aux(t.index);
          return { index: t.index, name: l.name ?? t.name, consoleName: t.name, ...(l.color ? { color: l.color } : {}) };
        }),
    };
  }

  private send(s: Session, msg: ServerMessage) {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify(msg));
  }

  private toSubscribers(aux: number, msg: ServerMessage) {
    for (const s of this.sessions) if (s.subs.has(aux)) this.send(s, msg);
  }

  private broadcast(msg: ServerMessage) {
    for (const s of this.sessions) this.send(s, msg);
  }
}

// ---------------------------------------------------------------- validatie

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new BadRequest(`${what} moet een getal zijn`);
  return v;
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new BadRequest(`${what} moet true of false zijn`);
  return v;
}

function auxIndex(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= MAX_AUX) throw new BadRequest('aux moet een index 0–63 zijn');
  return v;
}

function channel(v: unknown): ChannelRef {
  const c = v as ChannelRef | null;
  if (typeof c !== 'object' || c === null || !Number.isInteger(c.type) || !Number.isInteger(c.index) || c.type < 0 || c.index < 0)
    throw new BadRequest('kanaal moet { type, index } zijn met gehele getallen ≥ 0');
  return { type: c.type, index: c.index };
}

/** Wat er naar de console moet om de mix van een profiel te krijgen: alleen wat verschilt. */
function mixOps(client: Lv1Client, mix: ProfileMix): (() => boolean)[] {
  const st = client.state;
  const ops: (() => boolean)[] = [];
  const differs = (a: number | undefined, b: number | undefined, eps: number) => b !== undefined && (a === undefined || Math.abs(a - b) > eps);
  for (const x of mix.sends) {
    const ch = { type: x.type, index: x.index };
    const cur = st.channels.get(channelKey(ch));
    if (!cur) continue; // kanaal bestaat niet (meer) op deze console
    if (cur.on !== x.on) ops.push(() => client.setSendOn(ch, x.on));
    if (differs(cur.gain, x.gain, 0.05)) ops.push(() => client.setSendGain(ch, x.gain));
    if (differs(cur.pan, x.pan, 0.05)) ops.push(() => client.setSendPan(ch, x.pan));
  }
  for (const b of mix.eq) {
    const cur = st.eq.get(b.band);
    if (differs(cur?.freq, b.freq, 0.5)) ops.push(() => client.setEqFreq(b.band, b.freq!));
    if (differs(cur?.gain, b.gain, 0.05)) ops.push(() => client.setEqGain(b.band, b.gain!));
  }
  if (differs(st.master.db, mix.master.gain, 0.05)) ops.push(() => client.setMasterGain(mix.master.gain!));
  if (mix.master.muted !== undefined && st.master.muted !== mix.master.muted) ops.push(() => client.setMasterMute(mix.master.muted!));
  return ops;
}

/** JSON met gesorteerde sleutels, om inhoud te vergelijken los van volgorde. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );
}

function cleanName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  return t || undefined;
}

function dedupe(chs: ChannelRef[]): ChannelRef[] {
  const seen = new Set<string>();
  return chs.filter((c) => !seen.has(channelKey(c)) && (seen.add(channelKey(c)), true));
}
