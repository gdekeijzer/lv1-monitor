/**
 * Verbinding met de bridge en de app-stand. Eén WebSocket, herverbindt zelf en abonneert
 * daarna opnieuw op de gekozen aux. Eigen wijzigingen worden direct lokaal toegepast
 * (de bridge stuurt ze ons niet terug), faderbewegingen worden samengevoegd tot ~30/s.
 */
import type { BridgeStatus, ConsoleInfo, DeviceInfo, EngineerRequest, GroupState, ProfileInfo, Role, ServerMessage, ShowInfo } from '../../src/bridge/api.ts';
import type { LogEntry } from '../../src/bridge/log-buffer.ts';
import type { ChannelRef } from '../../src/protocol/messages.ts';
import type { Lv1Status } from '../../src/protocol/lv1-client.ts';
import type { ChannelState, EqBandState } from '../../src/protocol/mix-state.ts';

export type { ChannelState, GroupState, ConsoleInfo, ChannelRef, DeviceInfo, ShowInfo, ProfileInfo, BridgeStatus, LogEntry, EngineerRequest };

export const chKey = (c: ChannelRef) => `${c.type}:${c.index}`;

/**
 * Alleen echte bronnen tonen: ingangen (0), LV1-groepsbussen (1) en FX-returns (2). De LV1 meldt
 * bij aux N ook alle eerdere auxen als bron (type 25, aux-naar-aux); die horen niet in een
 * persoonlijke mix en zouden andermans mix kunnen inmengen.
 */
const isSource = (c: ChannelRef) => c.type <= 2;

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
  /** Bridge van vóór de pincode (hello zonder pinRequired): herstarten met nieuwe code nodig. */
  legacyBridge?: boolean;
  /** De bridge biedt ook HTTPS op deze poort (installatie-uitleg op /setup). */
  httpsPort?: number;
  /** Dit apparaat zoals de bridge het kent. `locked`: vast aan `aux`, alleen de engineer wisselt. */
  device?: { id: string; name: string; aux: number | null; locked: boolean; pinned: ChannelRef | null };
  /** DIM staat aan op de gekozen mix (master 20 dB zachter). */
  dim: boolean;
  /**
   * Verzoeken aan de engineer. Admin: open verzoeken van alle telefoons. Monitor: de eigen
   * verzoeken, `seen` zodra de engineer ze heeft afgevinkt.
   */
  requests: (EngineerRequest & { seen?: boolean })[];
  /** Apparatenlijst (alleen engineer, na watchDevices). */
  devices?: DeviceInfo[];
  /** Shows (alleen engineer, na watchEngineer). */
  shows?: { list: ShowInfo[]; active: string | null; dirty: boolean };
  /** Profielen (alleen engineer, na watchEngineer). */
  profiles?: ProfileInfo[];
  /** Kanaalkleuren van de engineer, "type:index" → kleur. */
  channelColors: { [key: string]: string };
  /** Bridge-status en log (alleen admin, na watchBridge). */
  bridgeStatus?: BridgeStatus;
  logs: LogEntry[];
  error?: string;
  /** Mededeling (geen fout), bijv. na het toepassen van een profiel. */
  notice?: string;
  /** Eigen wijzigingen die ongedaan gemaakt kunnen worden (nieuwste eerst: label). */
  undo: { count: number; label?: string };
}

/** Eén wijziging binnen een ongedaan-stap. */
type UndoChange =
  | { kind: 'gain' | 'pan'; ch: ChannelRef; before: number; after: number }
  | { kind: 'on'; ch: ChannelRef; before: boolean; after: boolean }
  | { kind: 'master'; before: number; after: number }
  | { kind: 'mute'; before: boolean; after: boolean }
  /** Groepsbeweging: kanalen terug naar hun stand van voor het gebaar (zonder controle). */
  | { kind: 'group'; before: { ch: ChannelRef; gain: number }[] };
interface UndoStep {
  label: string;
  changes: UndoChange[];
}
const MAX_UNDO = 20;

const PIN_KEY = 'lv1monitor.pin';
const AUX_KEY = 'lv1monitor.aux';
const ADMIN_AUX_KEY = 'lv1monitor.admin.aux';
const DEVICE_KEY = 'lv1monitor.device';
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

/** Blijvend ID van dit apparaat. Geen crypto.randomUUID: dat bestaat alleen via HTTPS. */
function deviceId(): string {
  let id = storage.get(DEVICE_KEY);
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    id = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    storage.set(DEVICE_KEY, id);
  }
  return id;
}

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Apparaat';
}

function storedAux(key = AUX_KEY): number | undefined {
  const v = storage.get(key);
  const n = v === undefined ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

type Listener = (s: AppState) => void;

const SEND_INTERVAL_MS = 33;
/** Admin: zoveel eerder gekozen mixen blijven geabonneerd, zodat terugschakelen direct is. */
const WARM_AUXES = 4;
const MAX_LOGS = 1000;

export interface BridgeOptions {
  /** monitor: telefoon van een muzikant (meldt zich aan, kan vastzitten aan één mix).
   *  admin: engineer; meldt zich niet als telefoon aan en houdt meerdere mixen warm. */
  mode: 'monitor' | 'admin';
  url?: string;
}

export class Bridge {
  private ws?: WebSocket;
  private state: AppState = {
    conn: 'connecting',
    aux: storedAux(),
    channels: [],
    master: {},
    eq: {},
    groups: [],
    role: 'musician',
    pinRequired: true,
    channelColors: {},
    logs: [],
    undo: { count: 0 },
    dim: false,
    requests: [],
  };
  readonly mode: 'monitor' | 'admin';
  /** Admin: mixen waarop we (nog) geabonneerd zijn, laatst gebruikte achteraan. */
  private warm: number[] = [];
  private watchingBridge = false;
  /** Op deze verbinding al geabonneerd (pas na aanmelden, zodat de bridge weet wie we zijn). */
  private subscribedHere = false;
  private watching = false;
  private listeners = new Set<Listener>();
  private retry = 0;
  private pending = new Map<string, { msg: object; timer?: ReturnType<typeof setTimeout>; last: number }>();
  private errorTimer?: ReturnType<typeof setTimeout>;
  private noticeTimer?: ReturnType<typeof setTimeout>;
  private readonly url: string;
  /** Ongedaan maken: afgesloten stappen en gebaren die nog bezig zijn (sleutel → stand vooraf). */
  private undoSteps: UndoStep[] = [];
  private gesture = new Map<string, { before: number | { ch: ChannelRef; gain: number }[] }>();

  constructor(opts: BridgeOptions) {
    this.mode = opts.mode;
    this.url = opts.url ?? defaultUrl();
    if (this.mode === 'admin') this.state.aux = storedAux(ADMIN_AUX_KEY);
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
    if (patch.aux !== undefined || 'aux' in patch) storage.set(this.mode === 'admin' ? ADMIN_AUX_KEY : AUX_KEY, this.state.aux === undefined ? undefined : String(this.state.aux));
    for (const l of this.listeners) l(this.state);
  }

  // ---------------------------------------------------------------- verbinding

  private open() {
    this.set({ conn: 'connecting' });
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.subscribedHere = false;
      this.warm = [];
      this.set({ conn: 'open' });
      // Abonneren gebeurt na hello → (login) → identify → device; zie onMessage.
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
        this.set({
          console: m.console,
          role: m.role ?? (pinRequired ? 'musician' : 'engineer'),
          pinRequired,
          legacyBridge: m.pinRequired === undefined,
          httpsPort: m.httpsPort,
        });
        // Engineer-apparaat: na herverbinden zelf weer inloggen met de bewaarde pincode.
        const pin = storage.get(PIN_KEY);
        if (pinRequired && pin) this.raw({ type: 'login', pin, req: 'autologin' });
        if (this.mode === 'monitor') {
          // Daarna aanmelden; de bridge verwerkt in volgorde, dus de rol is dan al bekend.
          this.raw({ type: 'identify', device: deviceId(), name: deviceName(), req: 'identify' });
        } else if (this.state.role === 'engineer') this.engineerReady();
        if (this.watching && this.state.role === 'engineer') this.requestEngineerLists();
        return;
      }
      case 'role':
        this.set({ role: m.role });
        if (m.role === 'engineer' && this.mode === 'admin') this.engineerReady();
        if (m.role === 'engineer' && this.watching) this.requestEngineerLists();
        return;
      case 'labels': {
        const channelColors: { [key: string]: string } = {};
        for (const [k, v] of Object.entries(m.channels)) if (v.color) channelColors[k] = v.color;
        this.set({ channelColors });
        return;
      }
      case 'bridgeStatus':
        this.set({ bridgeStatus: m.status });
        return;
      case 'logs':
        this.set({ logs: m.entries });
        return;
      case 'log':
        this.set({ logs: [...this.state.logs.slice(-(MAX_LOGS - 1)), m.entry] });
        return;
      case 'device': {
        const device = { id: m.id, name: m.name, aux: m.aux, locked: m.locked, pinned: m.pinned ?? null };
        this.set({ device });
        if (device.locked && device.aux !== null && device.aux !== this.state.aux) {
          this.selectAux(device.aux); // de engineer heeft ons (aan een andere mix) gekoppeld
          this.subscribedHere = true;
        } else this.subscribeHere();
        return;
      }
      case 'devices':
        this.set({ devices: m.devices });
        return;
      case 'shows':
        this.set({ shows: { list: m.shows, active: m.active, dirty: m.dirty } });
        return;
      case 'profiles':
        this.set({ profiles: m.profiles });
        return;
      case 'notice':
        clearTimeout(this.noticeTimer);
        this.set({ notice: m.message });
        this.noticeTimer = setTimeout(() => this.set({ notice: undefined }), 5000);
        return;
      case 'console':
        this.set({ console: m.console });
        return;
      case 'state':
        if (m.aux !== this.state.aux) return;
        this.set({
          auxStatus: m.status,
          groups: m.groups,
          dim: m.dim ?? false,
          ...(m.snapshot
            ? { channels: m.snapshot.channels.filter(isSource), master: { gain: m.snapshot.master.db, muted: m.snapshot.master.muted }, eq: m.snapshot.eq }
            : {}),
        });
        return;
      case 'status':
        if (m.aux === this.state.aux) this.set({ auxStatus: m.status });
        return;
      case 'dim':
        if (m.aux === this.state.aux) this.set({ dim: m.on });
        return;
      case 'request':
        if (this.state.requests.some((r) => r.id === m.request.id)) return;
        this.set({ requests: [...this.state.requests.slice(-19), m.request] });
        return;
      case 'requestAck':
        this.set({
          requests:
            this.mode === 'admin'
              ? this.state.requests.filter((r) => r.id !== m.id)
              : this.state.requests.map((r) => (r.id === m.id ? { ...r, seen: true } : r)),
        });
        return;
      case 'send':
        if (m.aux !== this.state.aux) return;
        this.set({ channels: this.state.channels.map((c) => (chKey(c) === chKey(m.channel) ? m.channel : c)) });
        return;
      case 'channels':
        if (m.aux === this.state.aux) this.set({ channels: m.channels.filter(isSource) });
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
        if (m.req === 'identify') {
          this.subscribeHere(); // oudere bridge zonder apparaten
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

  private subscribeHere() {
    if (this.subscribedHere) return;
    this.subscribedHere = true;
    if (this.state.aux !== undefined) this.raw({ type: 'subscribe', aux: this.state.aux });
  }

  /** Admin: ingelogd (of geen pincode): abonneren en de bridge volgen. */
  private engineerReady() {
    this.subscribeHere();
    if (this.watchingBridge) this.raw({ type: 'watchBridge' });
  }

  /** Mix kiezen (undefined = terug naar de keuzelijst). Wordt op dit apparaat onthouden. */
  selectAux(aux: number | undefined) {
    if (this.state.aux === aux) return;
    const prev = this.state.aux;
    if (prev !== undefined) {
      if (this.mode === 'admin') {
        // Warm houden: de LV1-verbinding van die mix blijft open, terugschakelen is direct.
        this.warm = [...this.warm.filter((a) => a !== prev), prev];
        while (this.warm.length > WARM_AUXES) this.raw({ type: 'unsubscribe', aux: this.warm.shift() });
      } else this.raw({ type: 'unsubscribe', aux: prev });
    }
    this.warm = this.warm.filter((a) => a !== aux);
    this.undoSteps = [];
    this.gesture.clear();
    this.set({ aux, auxStatus: undefined, channels: [], master: {}, eq: {}, groups: [], undo: { count: 0 }, dim: false });
    if (aux !== undefined && this.subscribedHere) this.raw({ type: 'subscribe', aux });
  }

  // ---------------------------------------------------------------- admin

  /** Bridge-status en live log volgen (admin). */
  watchBridge() {
    this.watchingBridge = true;
    if (this.state.role === 'engineer') this.raw({ type: 'watchBridge' });
  }

  setAuxLabel(aux: number, patch: { name?: string | null; color?: string | null }) {
    this.raw({ type: 'setAuxLabel', aux, ...patch });
  }

  setChannelColor(ch: ChannelRef, color: string | null) {
    const channelColors = { ...this.state.channelColors };
    if (color) channelColors[chKey(ch)] = color;
    else delete channelColors[chKey(ch)];
    this.set({ channelColors });
    this.raw({ type: 'setChannelColor', ch: { type: ch.type, index: ch.index }, color });
  }

  reorderGroups(ids: string[]) {
    if (this.state.aux === undefined) return;
    const pos = new Map(ids.map((id, i) => [id, i]));
    this.set({ groups: [...this.state.groups].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)) });
    this.raw({ type: 'reorderGroups', aux: this.state.aux, ids });
  }

  copyGroup(id: string, toAux: number) {
    if (this.state.aux === undefined) return;
    this.raw({ type: 'copyGroup', aux: this.state.aux, id, toAux });
  }

  // ---------------------------------------------------------------- apparaten (engineer)

  /** Apparaten en shows bijhouden zolang het engineerscherm open is. */
  watchEngineer(on: boolean) {
    this.watching = on;
    if (on) this.requestEngineerLists();
  }

  private requestEngineerLists() {
    this.raw({ type: 'listDevices' });
    this.raw({ type: 'listShows' });
    this.raw({ type: 'listProfiles' });
  }

  /** Groepen + mix van de huidige aux als nieuw profiel bewaren. */
  saveProfile(name: string) {
    if (this.state.aux === undefined) return;
    this.raw({ type: 'saveProfile', aux: this.state.aux, name });
  }

  /** Profiel op de huidige aux zetten (schrijft naar de console). */
  applyProfile(id: string) {
    if (this.state.aux === undefined) return;
    this.raw({ type: 'applyProfile', aux: this.state.aux, id });
  }

  deleteProfile(id: string) {
    this.raw({ type: 'deleteProfile', id });
  }

  /** Nieuwe show (met naam) of de show met dit id overschrijven. */
  saveShow(opts: { id?: string; name?: string }) {
    this.raw({ type: 'saveShow', ...opts });
  }

  loadShow(id: string) {
    this.raw({ type: 'loadShow', id });
  }

  deleteShow(id: string) {
    this.raw({ type: 'deleteShow', id });
  }

  setDevice(device: string, patch: { name?: string; aux?: number | null }) {
    this.raw({ type: 'setDevice', device, ...patch });
  }

  forgetDevice(device: string) {
    this.raw({ type: 'forgetDevice', device });
  }

  private patchChannel(ch: ChannelRef, patch: Partial<ChannelState>) {
    const k = chKey(ch);
    this.set({ channels: this.state.channels.map((c) => (chKey(c) === k ? { ...c, ...patch } : c)) });
  }

  setGain(ch: ChannelRef, gain: number, final = false, record = true) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    if (record) this.track(`gain:${chKey(ch)}`, this.channel(ch)?.gain, final, (before) => ({ label: this.channel(ch)?.name ?? 'kanaal', changes: [{ kind: 'gain', ch, before, after: gain }] }));
    this.patchChannel(ch, { gain });
    const key = `gain:${chKey(ch)}`;
    this.coalesced(key, { type: 'setSend', aux, ch: { type: ch.type, index: ch.index }, gain });
    if (final) this.flush(key);
  }

  setOn(ch: ChannelRef, on: boolean, record = true) {
    if (this.state.aux === undefined) return;
    const was = this.channel(ch)?.on;
    if (record && was !== undefined && was !== on)
      this.pushUndo({ label: `${this.channel(ch)?.name ?? 'kanaal'} ${on ? 'aan' : 'uit'}`, changes: [{ kind: 'on', ch, before: was, after: on }] });
    this.patchChannel(ch, { on });
    this.raw({ type: 'setSend', aux: this.state.aux, ch: { type: ch.type, index: ch.index }, on });
  }

  setPan(ch: ChannelRef, pan: number, final = false, record = true) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    if (record) this.track(`pan:${chKey(ch)}`, this.channel(ch)?.pan, final, (before) => ({ label: `pan ${this.channel(ch)?.name ?? ''}`, changes: [{ kind: 'pan', ch, before, after: pan }] }));
    this.patchChannel(ch, { pan });
    const key = `pan:${chKey(ch)}`;
    this.coalesced(key, { type: 'setSend', aux, ch: { type: ch.type, index: ch.index }, pan });
    if (final) this.flush(key);
  }

  setMaster(gain: number, final = false, record = true) {
    const aux = this.state.aux;
    if (aux === undefined) return;
    if (record) this.track('master', this.state.master.gain, final, (before) => ({ label: 'master', changes: [{ kind: 'master', before, after: gain }] }));
    this.set({ master: { ...this.state.master, gain }, ...(record && this.state.dim ? { dim: false } : {}) });
    this.coalesced('master', { type: 'setMaster', aux, gain });
    if (final) this.flush('master');
  }

  setMute(muted: boolean, record = true) {
    if (this.state.aux === undefined) return;
    const was = !!this.state.master.muted;
    if (record && was !== muted) this.pushUndo({ label: muted ? 'mute' : 'mute uit', changes: [{ kind: 'mute', before: was, after: muted }] });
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
    const g = this.state.groups.find((x) => x.id === id);
    const gk = `group:${id}`;
    if (!this.gesture.has(gk) && g) {
      const before = g.members.flatMap((m) => {
        const c = this.channel(m);
        return c ? [{ ch: { type: c.type, index: c.index }, gain: c.gain }] : [];
      });
      this.gesture.set(gk, { before });
    }
    if (final) {
      const b = this.gesture.get(gk)?.before;
      this.gesture.delete(gk);
      if (Array.isArray(b) && g) this.pushUndo({ label: `groep ${g.name}`, changes: [{ kind: 'group', before: b }] });
    }
    this.set({ groups: this.state.groups.map((g) => (g.id === id ? { ...g, position: value } : g)) });
    const key = `group:${id}`;
    this.coalesced(key, { type: 'setGroup', aux, id, value });
    if (final) {
      this.flush(key);
      this.raw({ type: 'endGroup', aux, id });
    }
  }

  // ---------------------------------------------------------------- ongedaan maken

  private channel(ch: ChannelRef): ChannelState | undefined {
    const k = chKey(ch);
    return this.state.channels.find((c) => chKey(c) === k);
  }

  /** Begin van een gebaar onthouden; bij `final` wordt het één ongedaan-stap. */
  private track(key: string, current: number | undefined, final: boolean, make: (before: number) => UndoStep) {
    if (!this.gesture.has(key) && current !== undefined) this.gesture.set(key, { before: current });
    if (!final) return;
    const b = this.gesture.get(key)?.before;
    this.gesture.delete(key);
    if (typeof b === 'number') {
      const step = make(b);
      const c = step.changes[0];
      if (c && 'after' in c && typeof c.after === 'number' && Math.abs(c.after - b) < 0.05) return; // niets veranderd
      this.pushUndo(step);
    }
  }

  private pushUndo(step: UndoStep) {
    this.undoSteps = [...this.undoSteps.slice(-(MAX_UNDO - 1)), step];
    this.set({ undo: { count: this.undoSteps.length, label: step.label } });
  }

  /**
   * Laatste eigen stap terugzetten. Alleen als de waarde nog is wat deze telefoon zette: heeft de
   * engineer of iemand anders hem intussen veranderd, dan slaan we die stap over.
   */
  undo() {
    const step = this.undoSteps.pop();
    if (!step) return;
    let skipped = 0;
    for (const c of step.changes) {
      switch (c.kind) {
        case 'gain': {
          const now = this.channel(c.ch)?.gain;
          if (now === undefined || Math.abs(now - c.after) > 0.15) skipped++;
          else this.setGain(c.ch, c.before, true, false);
          break;
        }
        case 'pan': {
          const now = this.channel(c.ch)?.pan;
          if (now === undefined || Math.abs(now - c.after) > 0.6) skipped++;
          else this.setPan(c.ch, c.before, true, false);
          break;
        }
        case 'on':
          if (this.channel(c.ch)?.on !== c.after) skipped++;
          else this.setOn(c.ch, c.before, false);
          break;
        case 'master': {
          const now = this.state.master.gain;
          if (now === undefined || Math.abs(now - c.after) > 0.15) skipped++;
          else this.setMaster(c.before, true, false);
          break;
        }
        case 'mute':
          if (!!this.state.master.muted !== c.after) skipped++;
          else this.setMute(c.before, false);
          break;
        case 'group':
          for (const m of c.before) this.setGain(m.ch, m.gain, true, false);
          break;
      }
    }
    const last = this.undoSteps[this.undoSteps.length - 1];
    this.set({ undo: { count: this.undoSteps.length, label: last?.label } });
    clearTimeout(this.noticeTimer);
    this.set({ notice: skipped ? `Niet teruggezet: ${step.label} is intussen door iemand anders veranderd` : `Ongedaan: ${step.label}` });
    this.noticeTimer = setTimeout(() => this.set({ notice: undefined }), 3000);
  }

  // ---------------------------------------------------------------- DIM, groep-ON, IK, verzoeken

  setDim(on: boolean) {
    if (this.state.aux === undefined) return;
    this.set({ dim: on });
    this.raw({ type: 'setDim', aux: this.state.aux, on });
  }

  setGroupOn(id: string, on: boolean) {
    if (this.state.aux === undefined) return;
    this.set({ groups: this.state.groups.map((g) => (g.id === id ? { ...g, off: !on } : g)) });
    this.raw({ type: 'setGroupOn', aux: this.state.aux, id, on });
  }

  /** Eigen kanaal ("IK") van deze telefoon; null = geen. */
  pinChannel(ch: ChannelRef | null) {
    const d = this.state.device;
    if (d) this.set({ device: { ...d, pinned: ch && { type: ch.type, index: ch.index } } });
    this.raw({ type: 'pinChannel', ch: ch && { type: ch.type, index: ch.index } });
  }

  requestEngineer(text: string) {
    this.raw({ type: 'requestEngineer', text });
  }

  ackRequest(id: string) {
    this.set({ requests: this.state.requests.filter((r) => r.id !== id) });
    this.raw({ type: 'ackRequest', id });
  }

  defineGroup(group: { id?: string; name: string; members: ChannelRef[]; color?: string }) {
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
