/**
 * Eén TCP-verbinding met de LV1 voor één aux, zoals één MyMon-apparaat.
 * Doet de handshake, ping/pong, houdt de stand bij, remt setters af en herverbindt zelf
 * (ook als de LV1 na een herstart op een andere poort luistert).
 */
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { FrameDecoder } from './framing.ts';
import { decodeOsc, type OscMessage } from './osc.ts';
import {
  auxIdFor,
  build,
  channelKey,
  frame,
  parseLv1,
  type ChannelRef,
  type Lv1Event,
} from './messages.ts';
import { MixState, type MixSnapshot, type StateChange } from './mix-state.ts';
import { KeyedThrottle } from './throttle.ts';
import { findLv1Port, type ScanOptions } from './discover.ts';

export type Lv1Status = 'idle' | 'discovering' | 'connecting' | 'handshaking' | 'syncing' | 'ready' | 'reconnecting' | 'closed';

export interface Lv1ClientOptions {
  host: string;
  /** Bekende poort. Zonder poort (of als hij weigert) wordt gescand, tenzij discover false is. */
  port?: number;
  auxIndex: number;
  deviceName?: string;
  /** Vaste UUID, zodat de LV1 ons na herverbinden als hetzelfde apparaat ziet. */
  deviceId?: string;
  /** Interval van onze eigen /ping (MyMon: ~200 ms). */
  pingIntervalMs?: number;
  /** Zonder enig bericht van de LV1 na deze tijd: verbinding als dood beschouwen. */
  silenceTimeoutMs?: number;
  connectTimeoutMs?: number;
  /** Handshake + beginstand moet binnen deze tijd rond zijn. */
  syncTimeoutMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  discover?: boolean | Omit<ScanOptions, 'preferred' | 'signal'>;
  /** Maximaal aantal berichten per seconde per parameter. */
  rateHz?: number;
}

export interface Lv1ClientEvents {
  status: [status: Lv1Status, detail?: string];
  ready: [snapshot: MixSnapshot];
  change: [changes: StateChange[], event: Lv1Event];
  rx: [msg: OscMessage, event: Lv1Event];
  tx: [msg: OscMessage];
  port: [port: number];
  log: [line: string];
}

type SendKind = 'gain' | 'on' | 'pan' | 'master' | 'mute' | 'eqf' | 'eqg';

/** Zo lang geldt een zelf verstuurd niveau boven de (vertraagde) terugmelding van de LV1. */
const SENT_GAIN_TRUST_MS = 2000;

export class Lv1Client extends EventEmitter<Lv1ClientEvents> {
  readonly state = new MixState();
  private readonly opts: Required<Omit<Lv1ClientOptions, 'port' | 'discover'>> & Pick<Lv1ClientOptions, 'discover'>;
  private port?: number;
  private auxIndex: number;
  private sock?: net.Socket;
  private decoder = new FrameDecoder();
  private _status: Lv1Status = 'idle';
  private closed = false;
  private attempt = 0;
  /** De vorige poging kwam niet eens tot een TCP-verbinding: poort is waarschijnlijk veranderd. */
  private connectFailed = false;
  /** Aux al gekozen op de huidige verbinding. */
  private auxSent = false;
  private sync: { gain: boolean; on: boolean; mute: boolean; settle?: NodeJS.Timeout } = { gain: false, on: false, mute: false };
  private pingN = 0;
  private lastRx = 0;
  private timers = new Set<NodeJS.Timeout>();
  private pingTimer?: NodeJS.Timeout;
  private syncTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private scanAbort?: AbortController;
  private readonly throttle: KeyedThrottle<OscMessage>;
  /**
   * Laatst verstuurde send-niveaus. De LV1 meldt een nieuwe waarde pas later terug; wie
   * intussen verder rekent (een groepsbeweging) moet van deze waarde uitgaan, niet van de oude.
   */
  private readonly sentGain = new Map<string, { db: number; at: number }>();

  constructor(options: Lv1ClientOptions) {
    super();
    this.opts = {
      deviceName: 'LV1 Monitor Bridge',
      deviceId: randomUUID().toUpperCase(),
      pingIntervalMs: 200,
      silenceTimeoutMs: 3000,
      connectTimeoutMs: 3000,
      syncTimeoutMs: 5000,
      reconnectMinMs: 500,
      reconnectMaxMs: 5000,
      rateHz: 25,
      discover: true,
      ...options,
    };
    this.port = options.port;
    this.auxIndex = options.auxIndex;
    this.throttle = new KeyedThrottle(this.opts.rateHz, (_k, msg) => this.write(msg));
  }

  get status(): Lv1Status {
    return this._status;
  }

  get currentPort(): number | undefined {
    return this.port;
  }

  get auxId(): number | undefined {
    return this.state.auxId;
  }

  private setStatus(s: Lv1Status, detail?: string) {
    if (s === this._status && !detail) return;
    this._status = s;
    this.emit('status', s, detail);
  }

  private log(line: string) {
    this.emit('log', line);
  }

  // ------------------------------------------------------------------ verbinden

  /** Start verbinden; herverbindt daarna zelf tot close(). Resolvet bij de eerste 'ready'. */
  start(): Promise<MixSnapshot> {
    if (this.closed) return Promise.reject(new Error('client is gesloten'));
    const ready = new Promise<MixSnapshot>((resolve, reject) => {
      const onReady = (s: MixSnapshot) => {
        this.off('status', onStatus);
        resolve(s);
      };
      const onStatus = (s: Lv1Status) => {
        if (s === 'closed') {
          this.off('ready', onReady);
          reject(new Error('gesloten voor de verbinding klaar was'));
        }
      };
      this.once('ready', onReady);
      this.on('status', onStatus);
    });
    if (this._status === 'idle') void this.connect();
    return ready;
  }

  close(): void {
    this.closed = true;
    this.scanAbort?.abort();
    this.teardown();
    clearTimeout(this.reconnectTimer);
    this.setStatus('closed');
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const discover = this.opts.discover;
    if (this.port === undefined || (this.connectFailed && discover)) {
      if (!discover) {
        if (this.port === undefined) throw new Error('geen poort en discover staat uit');
      } else {
        this.setStatus('discovering');
        this.scanAbort = new AbortController();
        const found = await findLv1Port(this.opts.host, {
          ...(typeof discover === 'object' ? discover : {}),
          preferred: this.port !== undefined ? [this.port] : [],
          signal: this.scanAbort.signal,
        });
        if (this.closed) return;
        if (found === undefined) {
          this.log(`geen LV1 gevonden op ${this.opts.host}`);
          return this.scheduleReconnect('geen LV1 gevonden');
        }
        if (found !== this.port) {
          this.log(`LV1 gevonden op poort ${found}`);
          this.port = found;
          this.emit('port', found);
        }
      }
    }
    this.openSocket(this.port!);
  }

  private openSocket(port: number) {
    this.setStatus('connecting', `${this.opts.host}:${port}`);
    this.decoder = new FrameDecoder();
    this.auxSent = false;
    let connected = false;
    const sock = net.connect({ host: this.opts.host, port, noDelay: true });
    this.sock = sock;
    sock.setKeepAlive(true, 1000);
    const connectTimer = this.timer(() => sock.destroy(new Error('verbinden duurt te lang')), this.opts.connectTimeoutMs);

    sock.once('connect', () => {
      clearTimeout(connectTimer);
      connected = true;
      this.connectFailed = false;
      this.lastRx = Date.now();
      this.setStatus('handshaking');
      this.write(build.getAuxTracks());
      this.write(build.yourHostIp(this.opts.host));
      this.write(build.handshake());
      this.pingTimer = setInterval(() => this.tick(), this.opts.pingIntervalMs);
      this.syncTimer = this.timer(() => {
        if (this._status !== 'ready') sock.destroy(new Error('handshake/beginstand niet op tijd'));
      }, this.opts.syncTimeoutMs);
    });
    sock.on('data', (chunk) => this.onData(chunk));
    sock.on('error', (err) => this.log(`socketfout: ${err.message}`));
    sock.once('close', () => {
      if (this.sock !== sock) return;
      if (!connected) this.connectFailed = true;
      this.teardown();
      if (!this.closed) this.scheduleReconnect('verbinding weg');
    });
  }

  private timer(fn: () => void, ms: number): NodeJS.Timeout {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  private teardown() {
    clearInterval(this.pingTimer);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.throttle.clear();
    this.sentGain.clear();
    const s = this.sock;
    this.sock = undefined;
    s?.destroy();
  }

  private scheduleReconnect(reason: string) {
    const delay = Math.min(this.opts.reconnectMaxMs, this.opts.reconnectMinMs * 2 ** Math.min(this.attempt, 10));
    this.attempt++;
    this.setStatus('reconnecting', `${reason}; opnieuw over ${delay} ms`);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  private tick() {
    if (Date.now() - this.lastRx > this.opts.silenceTimeoutMs) {
      this.log(`${this.opts.silenceTimeoutMs} ms niets van de LV1 gehoord`);
      this.sock?.destroy();
      return;
    }
    this.write(build.ping(process.hrtime.bigint(), this.pingN++ & 0x7fffffff));
  }

  // ------------------------------------------------------------------ ontvangen

  private onData(chunk: Buffer) {
    this.lastRx = Date.now();
    for (const f of this.decoder.push(chunk)) {
      let msg: OscMessage;
      let ev: Lv1Event;
      try {
        msg = decodeOsc(f.osc);
        ev = parseLv1(msg);
      } catch (err) {
        this.log(`onleesbaar bericht: ${(err as Error).message}`);
        continue;
      }
      this.emit('rx', msg, ev);
      this.handle(ev);
    }
  }

  private handle(ev: Lv1Event) {
    switch (ev.kind) {
      case 'ping':
        this.write(build.pong(ev.stamp, ev.n));
        return;
      case 'handshake':
        if (!ev.ok) {
          this.log('LV1 weigerde de handshake');
          this.sock?.destroy();
          return;
        }
        this.write(build.deviceName(this.opts.deviceName, this.opts.deviceId));
        this.setStatus('syncing');
        if (this.state.tracks.length && !this.auxSent) this.sendAuxSelect();
        break;
      case 'auxTracks':
        this.state.apply(ev);
        // Eerste lijst na de handshake: nu kunnen we de aux kiezen.
        if (this._status === 'syncing' && !this.auxSent) this.sendAuxSelect();
        this.emit('change', [{ what: 'tracks' }], ev);
        return;
    }
    const changes = this.state.apply(ev);
    if (changes.length) this.emit('change', changes, ev);
    if (this._status === 'syncing') this.trackSync(ev);
  }

  /**
   * Beginstand compleet? Na /Set/AuxId stuurt de LV1 o.a. /Aux/Channels, /Notify/Sends,
   * /Notify/Sends/On en /Notify/Track/Out/Mute. Komt dat laatste niet, dan na 300 ms toch door.
   */
  private trackSync(ev: Lv1Event) {
    const mine = 'auxId' in ev && ev.auxId === this.state.auxId;
    if (ev.kind === 'sends' && ev.param === 'gain' && mine) this.sync.gain = true;
    else if (ev.kind === 'sendsOn' && mine) this.sync.on = true;
    else if (ev.kind === 'masterMute' && this.state.master.muted !== undefined) this.sync.mute = true;
    else return;
    if (!this.sync.gain || this.state.channels.size === 0) return;
    if (this.sync.on && this.sync.mute) return this.becomeReady();
    this.sync.settle ??= this.timer(() => this.becomeReady(), 300);
  }

  private becomeReady() {
    if (this._status !== 'syncing') return;
    clearTimeout(this.sync.settle);
    this.attempt = 0;
    this.setStatus('ready');
    this.emit('ready', this.state.snapshot());
  }

  private sendAuxSelect() {
    this.auxSent = true;
    clearTimeout(this.sync.settle);
    this.sync = { gain: false, on: false, mute: false };
    const auxId = auxIdFor(this.state.tracks, this.auxIndex) ?? 8 + this.auxIndex;
    this.state.selectAux(auxId, this.auxIndex);
    this.write(build.setAuxId(auxId));
    this.write(build.getSends(auxId, this.auxIndex));
  }

  /** Wissel van aux op een bestaande verbinding. */
  selectAux(auxIndex: number): void {
    this.auxIndex = auxIndex;
    this.throttle.clear();
    this.sentGain.clear();
    if (this._status === 'ready' || this._status === 'syncing') {
      this.setStatus('syncing', `aux ${auxIndex}`);
      this.sendAuxSelect();
    }
  }

  // ------------------------------------------------------------------ versturen

  private write(msg: OscMessage): boolean {
    const s = this.sock;
    if (!s || s.destroyed || !s.writable) return false;
    s.write(frame(msg));
    if (msg.address !== '/ping' && msg.address !== '/pong') this.emit('tx', msg);
    return true;
  }

  private queue(kind: SendKind, key: string, msg: OscMessage): boolean {
    this.throttle.push(`${kind}:${key}`, msg);
    return true;
  }

  /** Setters werken alleen als de verbinding klaar is; anders geven ze false. */
  private get canSend(): boolean {
    return this._status === 'ready' && this.state.auxId !== undefined;
  }

  /** Send-niveau in dB (−144 = −∞, max +10). Geeft false als er geen verbinding is. */
  setSendGain(ch: ChannelRef, db: number): boolean {
    if (!this.canSend) return false;
    this.sentGain.set(channelKey(ch), { db, at: Date.now() });
    return this.queue('gain', channelKey(ch), build.setSendGain(ch, this.state.auxId!, db));
  }

  /**
   * Huidig send-niveau zoals wij het zien: wat we zelf net verstuurd hebben (tot 2 s geleden),
   * anders wat de LV1 laatst meldde.
   */
  sendGain(ch: ChannelRef): number | undefined {
    const key = channelKey(ch);
    const sent = this.sentGain.get(key);
    if (sent && Date.now() - sent.at < SENT_GAIN_TRUST_MS) return sent.db;
    return this.state.channels.get(key)?.gain;
  }

  setSendOn(ch: ChannelRef, on: boolean): boolean {
    return this.canSend && this.queue('on', channelKey(ch), build.setSendOn(ch, this.state.auxId!, on));
  }

  setSendPan(ch: ChannelRef, pan: number): boolean {
    return this.canSend && this.queue('pan', channelKey(ch), build.setSendPan(ch, this.state.auxId!, pan));
  }

  setMasterGain(db: number): boolean {
    return this.canSend && this.queue('master', '', build.setMasterGain(this.auxIndex, db));
  }

  setMasterMute(muted: boolean): boolean {
    return this.canSend && this.queue('mute', '', build.setMasterMute(this.auxIndex, muted));
  }

  setEqFreq(band: number, hz: number): boolean {
    return this.canSend && this.queue('eqf', String(band), build.setEqFreq(this.auxIndex, band, hz));
  }

  setEqGain(band: number, db: number): boolean {
    return this.canSend && this.queue('eqg', String(band), build.setEqGain(this.auxIndex, band, db));
  }

  /** Stuur wat nog in de rem zit meteen weg. */
  flush(): void {
    this.throttle.flush();
  }
}
