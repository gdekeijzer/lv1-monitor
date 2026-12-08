/**
 * De bekende stand van één aux, opgebouwd uit LV1-terugmeldingen.
 * Alleen meldingen voor de gekozen aux tellen mee; de rest wordt genegeerd.
 */
import {
  TRACK_TYPE_AUX,
  channelKey,
  type ChannelRef,
  type Lv1Event,
  type TrackInfo,
} from './messages.ts';

export interface ChannelState extends ChannelRef {
  name: string;
  gain: number;
  on: boolean;
  pan: number;
}

export interface EqBandState {
  freq?: number;
  gain?: number;
  q?: number;
  on?: boolean;
}

export type StateChange =
  | { what: 'console' }
  | { what: 'tracks' }
  | { what: 'aux' }
  | { what: 'channels' }
  | { what: 'send'; key: string; channel: ChannelState }
  | { what: 'master' }
  | { what: 'eq'; band: number };

export interface MixSnapshot {
  version?: string;
  sessionId?: string;
  sceneName?: string;
  tracks: TrackInfo[];
  aux?: { auxId: number; index: number; name: string };
  master: { db?: number; muted?: boolean };
  eq: Record<number, EqBandState>;
  channels: ChannelState[];
}

export class MixState {
  version?: string;
  sessionId?: string;
  sceneName?: string;
  tracks: TrackInfo[] = [];
  auxId?: number;
  auxIndex?: number;
  auxName?: string;
  master: { db?: number; muted?: boolean } = {};
  eq = new Map<number, EqBandState>();
  /** Op volgorde zoals /Aux/Channels ze geeft. */
  channels = new Map<string, ChannelState>();

  /** Begin opnieuw voor een andere aux (de console-info blijft staan). */
  selectAux(auxId: number, auxIndex: number): void {
    this.auxId = auxId;
    this.auxIndex = auxIndex;
    this.auxName = this.tracks.find((t) => t.type === TRACK_TYPE_AUX && t.index === auxIndex)?.name;
    this.master = {};
    this.eq.clear();
    this.channels.clear();
  }

  private isMyTrack(type: number, index: number): boolean {
    return type === TRACK_TYPE_AUX && index === this.auxIndex;
  }

  /** Kanaal uit een bulkmelding; bronnen die /Aux/Channels niet kent slaan we over. */
  private knownChannel(ch: ChannelRef): ChannelState | undefined {
    if (this.channels.size === 0) return ch.type <= 2 ? this.channel(ch) : undefined;
    return this.channels.get(channelKey(ch));
  }

  private channel(ch: ChannelRef): ChannelState {
    const key = channelKey(ch);
    let c = this.channels.get(key);
    if (!c) {
      c = { type: ch.type, index: ch.index, name: `${ch.type}:${ch.index}`, gain: -144, on: false, pan: 0 };
      this.channels.set(key, c);
    }
    return c;
  }

  /** Verwerkt één event; geeft terug wat er veranderd is (leeg = niets). */
  apply(ev: Lv1Event): StateChange[] {
    switch (ev.kind) {
      case 'serviceVersion':
        this.version = ev.version;
        return [{ what: 'console' }];
      case 'sessionId':
        this.sessionId = ev.id;
        return [{ what: 'console' }];
      case 'sceneName':
        this.sceneName = ev.name;
        return [{ what: 'console' }];
      case 'auxTracks':
        this.tracks = ev.tracks;
        if (this.auxIndex !== undefined)
          this.auxName = ev.tracks.find((t) => this.isMyTrack(t.type, t.index))?.name ?? this.auxName;
        return [{ what: 'tracks' }];
      case 'auxInfo': {
        const i = ev.info;
        if (i.auxId !== this.auxId && !this.isMyTrack(i.type, i.index)) return [];
        this.auxId = i.auxId;
        this.auxIndex = i.index;
        this.auxName = i.name;
        this.master.db = i.masterDb;
        return [{ what: 'aux' }, { what: 'master' }];
      }
      case 'auxChannels': {
        // Volledige lijst: vervangt de bestaande, behoud bekende on-stand.
        const old = this.channels;
        this.channels = new Map();
        for (const c of ev.channels) {
          const key = channelKey(c);
          this.channels.set(key, {
            type: c.type,
            index: c.index,
            name: c.name,
            gain: c.sendDb,
            pan: c.pan,
            on: old.get(key)?.on ?? false,
          });
        }
        return [{ what: 'channels' }];
      }
      case 'sends':
        if (ev.auxId !== this.auxId || ev.param !== 'gain') return [];
        for (const v of ev.values) {
          const c = this.knownChannel(v);
          if (c) c.gain = v.value;
        }
        return [{ what: 'channels' }];
      case 'sendsOn':
        if (ev.auxId !== this.auxId) return [];
        for (const v of ev.values) {
          const c = this.knownChannel(v);
          if (c) c.on = v.value;
        }
        return [{ what: 'channels' }];
      case 'sendsPan':
        if (ev.auxId !== this.auxId) return [];
        for (const v of ev.values) {
          const c = this.knownChannel(v);
          if (c) c.pan = v.value;
        }
        return [{ what: 'channels' }];
      case 'sendGain':
      case 'sendOn':
      case 'sendPan': {
        if (ev.auxId !== this.auxId) return [];
        const c = this.channel(ev.ch);
        if (ev.kind === 'sendGain') c.gain = ev.db;
        else if (ev.kind === 'sendOn') c.on = ev.on;
        else c.pan = ev.pan;
        return [{ what: 'send', key: channelKey(c), channel: c }];
      }
      case 'masterGain':
        if (!this.isMyTrack(ev.trackType, ev.index)) return [];
        this.master.db = ev.db;
        return [{ what: 'master' }];
      case 'masterMute':
        if (!this.isMyTrack(ev.trackType, ev.index)) return [];
        this.master.muted = ev.muted;
        return [{ what: 'master' }];
      case 'eqBand': {
        if (!this.isMyTrack(ev.trackType, ev.index)) return [];
        const b = this.eq.get(ev.band) ?? {};
        (b as Record<string, number | boolean>)[ev.param] = ev.value;
        this.eq.set(ev.band, b);
        return [{ what: 'eq', band: ev.band }];
      }
      default:
        return [];
    }
  }

  snapshot(): MixSnapshot {
    return {
      version: this.version,
      sessionId: this.sessionId,
      sceneName: this.sceneName,
      tracks: [...this.tracks],
      aux:
        this.auxId !== undefined && this.auxIndex !== undefined
          ? { auxId: this.auxId, index: this.auxIndex, name: this.auxName ?? '' }
          : undefined,
      master: { ...this.master },
      eq: Object.fromEntries([...this.eq].map(([k, v]) => [k, { ...v }])),
      channels: [...this.channels.values()].map((c) => ({ ...c })),
    };
  }
}
