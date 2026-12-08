/**
 * Verbinding met de bridge en de app-stand. Eén WebSocket, herverbindt zelf en abonneert
 * daarna opnieuw op de gekozen aux. Eigen wijzigingen worden direct lokaal toegepast
 * (de bridge stuurt ze ons niet terug), faderbewegingen worden samengevoegd tot ~30/s.
 */
import type { ConsoleInfo, GroupState, Role, ServerMessage } from '../../src/bridge/api.ts';
import type { ChannelRef } from '../../src/protocol/messages.ts';
import type { Lv1Status } from '../../src/protocol/lv1-client.ts';
import type { ChannelState, EqBandState } from '../../src/protocol/mix-state.ts';

export type { ChannelState, GroupState, ConsoleInfo, ChannelRef };

export const chKey = (c: ChannelRef) => `${c.type}:${c.index}`;

export interface AppState {
  conn: 'connecting' | 'open' | 'closed';
  console?: ConsoleInfo;
  aux?: number;
  auxStatus?: Lv1Status;
  /** Kanalen op LV1-volgorde. */
  channels: ChannelState[];
  master: { gain?: number; muted?: boolean };
  eq: Record<number, EqBandState>;
  groups: GroupState[];
  role: Role;
  pinRequired: boolean;
  error?: string;
}

const PIN_KEY = 'lv1monitor.pin';
const storage = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) ?? undefined;
    } catch {
      return undefined;
    }
  },
  set: (k: string, v: string | undefined) => {
    try {
      if (v === undefined) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* privémodus */
    }
  },
};

type Listener = (s: AppState) => void;

const SEND_INTERVAL_MS = 33;

export class Bridge {
  private ws?: WebSocket;
  private state: AppState = { conn: 'connecting', channels: [], master: {}, eq: {}, groups: [], role: 'musician', pinRequired: true };
  private listeners = new Set<Listener>();
  private retry = 0;
  private pending = new Map<string, { msg: object; timer?: ReturnType<typeof setTimeout>; last: number }>();
  private errorTimer?: ReturnType<typeof setTimeout>;
  private readonly url: string;

  constructor(url = defaultUrl()) {
    this.url = url;
    this.open();
  }

  get(): AppState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  // ---------------------------------------------------------------- verbinding

  private open() {
    this.set({ conn: 'connecting' });
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.set({ conn: 'open' });
      if (this.state.aux !== undefined) this.raw({ type: 'subscribe', aux: this.state.aux });
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(String(e.data)) as ServerMessage);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.set({ conn: 'closed' });
      const delay = Math.min(5000, 300 * 2 ** this.retry++);
      setTimeout(() => this.open(), delay);
    };
  }

  private raw(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Samengevoegd versturen per sleutel: eerste direct, daarna hoogstens elke 33 ms de laatste. */
  private coalesced(key: string, msg: object) {
    const now = performance.now();
    const p = this.pending.get(key);
    if (p?.timer) {
      p.msg = msg;
      return;
    }
    const wait = (p?.last ?? -Infinity) + SEND_INTERVAL_MS - now;
    if (wait <= 0) {
      this.raw(msg);
      this.pending.set(key, { msg, last: now });
      return;
    }
    const entry = { msg, last: p!.last, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      entry.last = performance.now();
      this.raw(entry.msg);
    }, wait);
    this.pending.set(key, entry);
  }

  /** Verstuur wat nog voor deze sleutel klaarstaat (bij loslaten). */
  private flush(key: string) {
    const p = this.pending.get(key);
    if (!p?.timer) return;
    clearTimeout(p.timer);
    p.timer = undefined;
    p.last = performance.now();
    this.raw(p.msg);
  }

  // ---------------------------------------------------------------- ontvangen

  private onMessage(m: ServerMessage) {
    switch (m.type) {
      case 'hello': {
        // Oudere bridge zonder pincode stuurt geen rol mee: dan is iedereen engineer.
        const pinRequired = m.pinRequired ?? false;
        this.set({ console: m.console, role: m.role ?? (pinRequired ? 'musician' : 'engineer'), pinRequired });
        // Engineer-apparaat: na herverbinden zelf weer inloggen met de bewaarde pincode.
        const pin = storage.get(PIN_KEY);
        if (pinRequired && pin) this.raw({ type: 'login', pin, req: 'autologin' });
        return;
      }
      case 'role':
        this.set({ role: m.role });
        return;
      case 'console':
        this.set({ console: m.console });
        return;
      case 'state':
        if (m.aux !== this.state.aux) return;
        this.set({
          auxStatus: m.status,
          groups: m.groups,
          ...(m.snapshot
            ? { channels: m.snapshot.channels, master: { gain: m.snapshot.master.db, muted: m.snapshot.master.muted }, eq: m.snapshot.eq }
            : {}),
        });
        return;
      case 'status':
        if (m.aux === this.state.aux) this.set({ auxStatus: m.status });
        return;
      case 'send':
        if (m.aux !== this.state.aux) return;
        this.set({ channels: this.state.channels.map((c) => (chKey(c) === chKey(m.channel) ? m.channel : c)) });
        return;
      case 'channels':
        if (m.aux === this.state.aux) this.set({ channels: m.channels });
        return;
      case 'master':
        if (m.aux === this.state.aux) this.set({ master: { gain: m.gain, muted: m.muted } });
        return;
      case 'eq':
        if (m.aux === this.state.aux) this.set({ eq: { ...this.state.eq, [m.band]: m.values } });
        return;
      case 'groups':
        if (m.aux === this.state.aux) this.set({ groups: m.groups });
        return;
      case 'group':
        if (m.aux === this.state.aux)
          this.set({ groups: this.state.groups.map((g) => (g.id === m.id ? { ...g, position: m.position } : g)) });
        return;
      case 'error':
        if (m.req === 'autologin') {
          storage.set(PIN_KEY, undefined); // pincode is veranderd
          return;
        }
        clearTimeout(this.errorTimer);
        this.set({ error: m.message });
        this.errorTimer = setTimeout(() => this.set({ error: undefined }), 4000);
        return;
      case 'ack':
        return;
    }
  }

  // ---------------------------------------------------------------- acties

  /** Engineer worden; de pincode wordt op dit apparaat bewaard bij succes. */
  login(pin: string) {
    const off = this.subscribe((s) => {
      if (s.role === 'engineer') {
        storage.set(PIN_KEY, pin);
        off();
      }
    });
    setTimeout(off, 5000);
    this.raw({ type: 'login', pin, req: 'login' });
  }

  logout() {
    storage.set(PIN_KEY, undefined);
    this.set({ role: this.state.pinRequired ? 'musician' : 'engineer' });
    // De bridge kent de rol per verbinding: opnieuw verbinden maakt ons weer muzikant.
    this.ws?.close();
  }

  selectAux(aux: number | undefined) {
    if (this.state.aux === aux) return;
    if (this.state.aux !== undefined) this.raw({ type: 'unsubscribe', aux: this.state.aux });
    this.set({ aux, auxStatus: undefined, channels: [], master: {}, eq: {}, groups: [] });
    if (aux !== undefined) this.raw({ type: 'subscribe', aux });
  }

  private patchChannel(ch: ChannelRef, patch: Partial<ChannelState>) {
    const k = chKey(ch);
    this.set({ channels: this.state.channels.map((c) => (chKey(c) === k ? { ...c, ...patch } : c)) });
  }

  setGain(ch: ChannelRef, gain: number, final = false) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    this.patchChannel(ch, { gain });
    const key = `gain:${chKey(ch)}`;
    this.coalesced(key, { type: 'setSend', aux, ch: { type: ch.type, index: ch.index }, gain });
    if (final) this.flush(key);
  }

  setOn(ch: ChannelRef, on: boolean) {
    if (this.state.aux === undefined) return;
    this.patchChannel(ch, { on });
    this.raw({ type: 'setSend', aux: this.state.aux, ch: { type: ch.type, index: ch.index }, on });
  }

  setPan(ch: ChannelRef, pan: number, final = false) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    this.patchChannel(ch, { pan });
    const key = `pan:${chKey(ch)}`;
    this.coalesced(key, { type: 'setSend', aux, ch: { type: ch.type, index: ch.index }, pan });
    if (final) this.flush(key);
  }

  setMaster(gain: number, final = false) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    this.set({ master: { ...this.state.master, gain } });
    this.coalesced('master', { type: 'setMaster', aux, gain });
    if (final) this.flush('master');
  }

  setMute(muted: boolean) {
    if (this.state.aux === undefined) return;
    this.set({ master: { ...this.state.master, muted } });
    this.raw({ type: 'setMaster', aux: this.state.aux, muted });
  }

  setEq(band: number, param: 'freq' | 'gain', value: number, final = false) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    this.set({ eq: { ...this.state.eq, [band]: { ...this.state.eq[band], [param]: value } } });
    const key = `eq:${band}:${param}`;
    this.coalesced(key, { type: 'setEq', aux, band, [param]: value });
    if (final) this.flush(key);
  }

  /** Groepspositie in dB; bij loslaten `final` zodat het gebaar afgesloten wordt. */
  setGroup(id: string, value: number, final = false) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    this.set({ groups: this.state.groups.map((g) => (g.id === id ? { ...g, position: value } : g)) });
    const key = `group:${id}`;
    this.coalesced(key, { type: 'setGroup', aux, id, value });
    if (final) {
      this.flush(key);
      this.raw({ type: 'endGroup', aux, id });
    }
  }

  defineGroup(group: { id?: string; name: string; members: ChannelRef[] }) {
    if (this.state.aux === undefined) return;
    this.raw({ type: 'defineGroup', aux: this.state.aux, group });
  }

  deleteGroup(id: string) {
    if (this.state.aux === undefined) return;
    this.raw({ type: 'deleteGroup', aux: this.state.aux, id });
  }
}

function defaultUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}
