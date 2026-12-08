/**
 * HTTP + WebSocket-server van de bridge. Vertaalt API-berichten (api.ts) naar de aux-pool en
 * stuurt veranderingen van de LV1 door naar wie op die aux geabonneerd is.
 */
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { TRACK_TYPE_AUX, channelKey, type ChannelRef } from '../protocol/messages.ts';
import type { Lv1Client } from '../protocol/lv1-client.ts';
import { AuxPool } from './aux-pool.ts';
import { GroupMover, type GroupDef } from './groups.ts';
import { GroupStore } from './group-store.ts';
import { PROTOCOL_VERSION, type ClientMessage, type ConsoleInfo, type GroupState, type Role, type ServerMessage } from './api.ts';

export interface BridgeServerOptions {
  pool: AuxPool;
  store: GroupStore;
  host?: string;
  port?: number;
  /** Na een eigen wijziging krijgt een client de terugmelding van dat kanaal zo lang niet. */
  echoHoldMs?: number;
  groupIdleMs?: number;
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
  subs: Set<number>;
  /** `${aux}|${param}|${kanaal}` → tijdstip van de laatste eigen wijziging. */
  recentSets: Map<string, number>;
}

const MAX_AUX = 64;
const MAX_BAD_LOGINS = 5;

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
  private readonly wss: WebSocketServer;
  private readonly sessions = new Set<Session>();
  private readonly movers = new Map<number, GroupMover>();
  private readonly opts: BridgeServerOptions;
  private readonly started = Date.now();
  private readonly pool: AuxPool;
  private readonly store: GroupStore;

  constructor(opts: BridgeServerOptions) {
    this.opts = opts;
    this.pool = opts.pool;
    this.store = opts.store;
    this.http = http.createServer((req, res) => this.onHttp(req, res));
    this.wss = new WebSocketServer({ server: this.http, path: '/ws', maxPayload: 64 * 1024 });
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

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(this.opts.port ?? 8080, this.opts.host ?? '0.0.0.0', () => {
        this.http.off('error', reject);
        resolve();
      });
    });
    return (this.http.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const m of this.movers.values()) m.dispose();
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    const closed = new Promise<void>((r) => this.http.close(() => r()));
    this.http.closeAllConnections();
    await closed;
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
          console: this.consoleInfo(),
          auxes,
        }),
      );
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
      file = extname(path) ? '' : join(base, 'index.html');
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
    const session: Session = { ws, role: pinRequired ? 'musician' : 'engineer', badLogins: 0, subs: new Set(), recentSets: new Map() };
    this.sessions.add(session);
    this.send(session, { type: 'hello', protocol: PROTOCOL_VERSION, console: this.consoleInfo(), role: session.role, pinRequired });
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
        return;
      }
      case 'subscribe': {
        const aux = auxIndex(m.aux);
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
        if (m.gain !== undefined) this.mark(s, aux, 'master', ''), this.must(client.setMasterGain(num(m.gain, 'gain')));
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
        const members = dedupe(g.members.map(channel));
        if (g.id) this.movers.get(aux)?.forget(g.id);
        this.store.upsert(aux, { id: g.id, name: g.name.trim(), members });
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
        return;
      }
      case 'deleteGroup': {
        this.requireEngineer(s);
        const aux = this.subscribed(s, m.aux);
        if (!this.store.remove(aux, String(m.id))) throw new BadRequest(`onbekende groep '${m.id}'`);
        this.movers.get(aux)?.forget(String(m.id));
        this.toSubscribers(aux, { type: 'groups', aux, groups: this.groupStates(aux) });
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
      default:
        throw new BadRequest(`onbekend berichttype '${(m as { type?: unknown }).type}'`);
    }
  }

  private requireEngineer(s: Session) {
    if (s.role !== 'engineer') throw new BadRequest('alleen de engineer mag groepen beheren');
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
        getGain: (ch) => this.pool.get(aux)?.state.channels.get(channelKey(ch))?.gain,
        setGain: (ch, db) => void this.pool.get(aux)?.setSendGain(ch, db),
        idleMs: this.opts.groupIdleMs,
      });
      this.movers.set(aux, m);
    }
    return m;
  }

  private groupStates(aux: number): GroupState[] {
    const mover = this.movers.get(aux);
    return this.store.list(aux).map((g) => ({ ...g, position: mover?.position(g.id) ?? 0 }));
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
    };
  }

  consoleInfo(): ConsoleInfo {
    const p = this.pool.get(this.pool.primaryAux);
    const st = p?.state;
    return {
      status: p?.status ?? 'idle',
      version: st?.version,
      scene: st?.sceneName,
      auxes: (st?.tracks ?? []).filter((t) => t.type === TRACK_TYPE_AUX).map((t) => ({ index: t.index, name: t.name })),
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

function dedupe(chs: ChannelRef[]): ChannelRef[] {
  const seen = new Set<string>();
  return chs.filter((c) => !seen.has(channelKey(c)) && (seen.add(channelKey(c)), true));
}
