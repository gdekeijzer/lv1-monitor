/**
 * LV1-berichten: bouwers voor wat de client stuurt en parsers voor wat de LV1 terugmeldt.
 * Zie CLAUDE.md voor de achtergrond. Aannames staan er expliciet bij.
 */
import { encodeOsc, type OscArg, type OscMessage } from './osc.ts';
import { encodeFrame } from './framing.ts';

/** Tracktype van een aux (voor master, mute en EQ). */
export const TRACK_TYPE_AUX = 25;
/** Tracktype van een FX-return. */
export const TRACK_TYPE_FX = 2;

export const GAIN_MIN_DB = -144; // −∞
export const GAIN_MAX_DB = 10;
export const PAN_MIN = -45;
export const PAN_MAX = 45;

/** Een kanaal (bron van een send) is uniek door type + index; type 0 = ingang, 2 = FX-return. */
export interface ChannelRef {
  type: number;
  index: number;
}

export function channelKey(ch: ChannelRef): string {
  return `${ch.type}:${ch.index}`;
}

export function clampGain(db: number): number {
  if (!Number.isFinite(db)) return db === Infinity ? GAIN_MAX_DB : GAIN_MIN_DB;
  return Math.min(GAIN_MAX_DB, Math.max(GAIN_MIN_DB, db));
}

export function clampPan(p: number): number {
  return Math.min(PAN_MAX, Math.max(PAN_MIN, p));
}

// ---------------------------------------------------------------------------
// Bouwers (client → LV1). Elk geeft een OscMessage; `frame()` maakt er bytes van.

function m(address: string, types = '', ...args: OscArg[]): OscMessage {
  return { address, types, args };
}

export function frame(msg: OscMessage): Buffer {
  return encodeFrame(encodeOsc(msg.address, msg.types, msg.args));
}

export const build = {
  getAuxTracks: () => m('/Get/Aux/Tracks'),
  yourHostIp: (lv1Ip: string) => m('/YourHostIP', 's', lv1Ip),
  handshake: () => m('/handshake', 'iii', 1, -1, 0),
  deviceName: (name: string, uuid: string) => m('/device_name', 'ss', name, uuid),
  setAuxId: (auxId: number) => m('/Set/AuxId', 'i', auxId),
  getSends: (auxId: number, auxIndex: number) => m('/Get/Sends', 'iii', auxId, TRACK_TYPE_AUX, auxIndex),
  ping: (stamp: bigint, n: number) => m('/ping', 'hi', stamp, n),
  pong: (stamp: bigint, n: number) => m('/pong', 'hi', stamp, n),

  setSendGain: (ch: ChannelRef, auxId: number, db: number) =>
    m('/Set/Aux/Send/Gain', 'iiid', ch.type, ch.index, auxId, clampGain(db)),
  setSendOn: (ch: ChannelRef, auxId: number, on: boolean) =>
    m('/Set/Aux/Send/On', `iii${on ? 'T' : 'F'}`, ch.type, ch.index, auxId, on),
  setSendPan: (ch: ChannelRef, auxId: number, pan: number) =>
    m('/Set/Aux/Send/Pan', 'iiid', ch.type, ch.index, auxId, clampPan(pan)),

  setMasterGain: (auxIndex: number, db: number) =>
    m('/Set/Track/Out/Gain', 'iid', TRACK_TYPE_AUX, auxIndex, clampGain(db)),
  setMasterMute: (auxIndex: number, muted: boolean) =>
    m('/Set/Track/Out/Mute', `ii${muted ? 'T' : 'F'}`, TRACK_TYPE_AUX, auxIndex, muted),

  setEqFreq: (auxIndex: number, band: number, hz: number) =>
    m('/Set/EQ/Band/Freq', 'iiid', TRACK_TYPE_AUX, auxIndex, band, hz),
  setEqGain: (auxIndex: number, band: number, db: number) =>
    m('/Set/EQ/Band/Gain', 'iiid', TRACK_TYPE_AUX, auxIndex, band, db),
};

// ---------------------------------------------------------------------------
// Parsers (LV1 → client)

export interface TrackInfo {
  index: number;
  type: number;
  name: string;
}

export interface AuxInfo {
  auxId: number;
  name: string;
  trackId: number;
  masterDb: number;
  type: number;
  index: number;
}

export interface ChannelInfo extends ChannelRef {
  name: string;
  sendDb: number;
  /** Betekenis onbekend; in captures meestal false, ook als de send aan staat. */
  flag: boolean;
  pan: number;
  /** Overige velden, nog niet ontcijferd. */
  extra: number[];
}

export interface SendValue<T> extends ChannelRef {
  value: T;
}

export interface SendPan extends ChannelRef {
  /** Onbekende bool vóór de pan (mogelijk "pan actief"). */
  flag: boolean;
  value: number;
}

export type Lv1Event =
  | { kind: 'handshake'; ok: boolean }
  | { kind: 'ping'; stamp: bigint; n: number }
  | { kind: 'pong'; stamp: bigint; n: number }
  | { kind: 'serviceVersion'; version: string; build: number; major: number; minor: number }
  | { kind: 'sessionId'; id: string }
  | { kind: 'sceneName'; name: string }
  | { kind: 'locked'; locked: boolean }
  | { kind: 'auxTracks'; tracks: TrackInfo[] }
  | { kind: 'auxInfo'; info: AuxInfo }
  | { kind: 'auxChannels'; channels: ChannelInfo[]; trailer: number[] }
  /**
   * Bulkmeldingen na /Get/Sends. De kop is aux-ID plus een tweede getal (meestal 48 + aux-index,
   * maar niet altijd). Achteraan staan soms bronnen die geen kanaal zijn (type 8 of 25).
   */
  | { kind: 'sends'; param: 'gain' | 'pos' | 'width' | 'chainPos'; auxId: number; trackId: number; values: SendValue<number>[] }
  | { kind: 'sendsOn'; auxId: number; trackId: number; values: SendValue<boolean>[] }
  | { kind: 'sendsPan'; auxId: number; trackId: number; values: SendPan[] }
  | { kind: 'sendGain'; ch: ChannelRef; auxId: number; db: number }
  | { kind: 'sendOn'; ch: ChannelRef; auxId: number; on: boolean }
  | { kind: 'sendPan'; ch: ChannelRef; auxId: number; pan: number }
  | { kind: 'masterGain'; trackType: number; index: number; db: number }
  | { kind: 'masterMute'; trackType: number; index: number; muted: boolean }
  | { kind: 'eqBand'; param: 'freq' | 'gain' | 'q' | 'on'; trackType: number; index: number; band: number; value: number | boolean }
  | { kind: 'linkSettings'; blob: Uint8Array }
  | { kind: 'noise' }
  | { kind: 'unknown' };

const NOISE = new Set(['/Notify/TempoBlink', '/MT/Status', '/MT/AIO', '/Notify/GUILock', '/Notify/EQ/Graphs']);

export class ParseError extends Error {}

const num = (a: OscArg | undefined): number => {
  if (typeof a === 'number') return a;
  if (typeof a === 'bigint') return Number(a);
  throw new ParseError(`verwacht getal, kreeg ${String(a)}`);
};
/**
 * Doubles van de LV1 zijn vaak net niet rond (0.30000000000000004, 5.55e-17). De LV1 meldt
 * zelf op 0,1 dB nauwkeurig, dus afronden op 0,0001 verliest niets en houdt de stand leesbaar.
 */
const dbl = (a: OscArg | undefined): number => {
  const r = Math.round(num(a) * 10000) / 10000;
  return r === 0 ? 0 : r; // geen -0
};
const str = (a: OscArg | undefined): string => {
  if (typeof a === 'string') return a;
  throw new ParseError(`verwacht string, kreeg ${String(a)}`);
};
const bool = (a: OscArg | undefined): boolean => {
  if (typeof a === 'boolean') return a;
  if (typeof a === 'number') return a !== 0;
  throw new ParseError(`verwacht bool, kreeg ${String(a)}`);
};

/** Herhalende blokken van `size` argumenten na `start` argumenten kop. */
function chunks(args: OscArg[], start: number, size: number): OscArg[][] {
  const out: OscArg[][] = [];
  for (let i = start; i + size <= args.length; i += size) out.push(args.slice(i, i + size));
  return out;
}

const SENDS_PARAMS: Record<string, 'gain' | 'pos' | 'width' | 'chainPos'> = {
  '/Notify/Sends': 'gain',
  '/Notify/Sends/Pos': 'pos',
  '/Notify/Sends/Width': 'width',
  '/Notify/Sends/ChainPos': 'chainPos',
};

const EQ_PARAMS: Record<string, 'freq' | 'gain' | 'q' | 'on'> = {
  '/Notify/EQ/Band/Freq': 'freq',
  '/Notify/EQ/Band/Gain': 'gain',
  '/Notify/EQ/Band/Q': 'q',
  '/Notify/EQ/Band/On': 'on',
};

/** Zet een OSC-bericht van de LV1 om in een getypeerd event. Gooit ParseError bij een onverwachte opbouw. */
export function parseLv1(msg: OscMessage): Lv1Event {
  const a = msg.args;
  const addr = msg.address;
  if (NOISE.has(addr)) return { kind: 'noise' };

  switch (addr) {
    case '/handshake':
      return { kind: 'handshake', ok: num(a[0]) === 1 };
    case '/ping':
    case '/pong':
      return { kind: addr === '/ping' ? 'ping' : 'pong', stamp: BigInt(a[0] as bigint), n: num(a[1]) };
    case '/Notify/ServiceVersion':
      return { kind: 'serviceVersion', version: str(a[0]), build: num(a[1]), major: num(a[2]), minor: num(a[3]) };
    case '/Notify/CurrentSessionID':
      return { kind: 'sessionId', id: str(a[0]) };
    case '/Notify/Scene/Name':
      return { kind: 'sceneName', name: str(a[0]) };
    case '/Set/Locked':
      return { kind: 'locked', locked: num(a[0]) !== 0 };
    case '/Aux/Tracks': {
      const count = num(a[0]);
      const tracks = chunks(a, 1, 3).map(([i, t, n]) => ({ index: num(i), type: num(t), name: str(n) }));
      if (tracks.length !== count) throw new ParseError(`/Aux/Tracks: ${count} beloofd, ${tracks.length} gevonden`);
      return { kind: 'auxTracks', tracks };
    }
    case '/Aux/Info':
      return {
        kind: 'auxInfo',
        info: { auxId: num(a[0]), name: str(a[1]), trackId: num(a[2]), masterDb: dbl(a[3]), type: num(a[4]), index: num(a[5]) },
      };
    case '/Aux/Channels': {
      // Per kanaal 11 velden: naam, type, index, send-dB, vlag, pan, en 5 onbekende ints.
      const channels: ChannelInfo[] = [];
      let i = 0;
      while (i + 11 <= a.length && typeof a[i] === 'string') {
        const c = a.slice(i, i + 11);
        channels.push({
          name: str(c[0]),
          type: num(c[1]),
          index: num(c[2]),
          sendDb: dbl(c[3]),
          flag: bool(c[4]),
          pan: dbl(c[5]),
          extra: c.slice(6).map(num),
        });
        i += 11;
      }
      return { kind: 'auxChannels', channels, trailer: a.slice(i).map(num) };
    }
    case '/Notify/Sends/On': {
      const values = chunks(a, 2, 3).map(([t, i, v]) => ({ type: num(t), index: num(i), value: bool(v) }));
      return { kind: 'sendsOn', auxId: num(a[0]), trackId: num(a[1]), values };
    }
    case '/Notify/Sends/Pan': {
      const values = chunks(a, 2, 4).map(([t, i, f, v]) => ({ type: num(t), index: num(i), flag: bool(f), value: dbl(v) }));
      return { kind: 'sendsPan', auxId: num(a[0]), trackId: num(a[1]), values };
    }
    case '/Notify/Aux/Send/Gain':
      return { kind: 'sendGain', ch: { type: num(a[0]), index: num(a[1]) }, auxId: num(a[2]), db: dbl(a[3]) };
    case '/Notify/Aux/Send/On':
      return { kind: 'sendOn', ch: { type: num(a[0]), index: num(a[1]) }, auxId: num(a[2]), on: bool(a[3]) };
    case '/Notify/Aux/Send/Pan':
      return { kind: 'sendPan', ch: { type: num(a[0]), index: num(a[1]) }, auxId: num(a[2]), pan: dbl(a[3]) };
    case '/Notify/Track/Out/Gain':
      return { kind: 'masterGain', trackType: num(a[0]), index: num(a[1]), db: dbl(a[2]) };
    case '/Notify/Track/Out/Mute':
      // ,iiiT: type, index, mute als int (1 = gemute, bevestigd in 18-master-on), vlag.
      return { kind: 'masterMute', trackType: num(a[0]), index: num(a[1]), muted: bool(a[2]) };
    case '/Device/LinkSettings':
      return { kind: 'linkSettings', blob: a[0] as Uint8Array };
  }

  const sendsParam = SENDS_PARAMS[addr];
  if (sendsParam) {
    const values = chunks(a, 2, 3).map(([t, i, v]) => ({ type: num(t), index: num(i), value: dbl(v) }));
    return { kind: 'sends', param: sendsParam, auxId: num(a[0]), trackId: num(a[1]), values };
  }
  const eqParam = EQ_PARAMS[addr];
  if (eqParam) {
    const v = a[3];
    return {
      kind: 'eqBand',
      param: eqParam,
      trackType: num(a[0]),
      index: num(a[1]),
      band: num(a[2]),
      value: eqParam === 'on' ? bool(v) : dbl(v),
    };
  }
  return { kind: 'unknown' };
}

/**
 * aux-ID van een aux. Aanname: de positie in de /Aux/Tracks-lijst (8 FX-returns, dan de
 * auxen), wat neerkomt op 8 + aux-index. /Aux/Info na /Set/AuxId bevestigt het.
 */
export function auxIdFor(tracks: TrackInfo[], auxIndex: number): number | undefined {
  const pos = tracks.findIndex((t) => t.type === TRACK_TYPE_AUX && t.index === auxIndex);
  return pos < 0 ? undefined : pos;
}
