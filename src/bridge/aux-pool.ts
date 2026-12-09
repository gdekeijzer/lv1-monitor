/**
 * Eén Lv1Client per aux, zoals elk MyMon-apparaat zijn eigen verbinding heeft.
 * De primaire aux blijft altijd verbonden (voor de auxlijst, status en poort). Andere auxen
 * worden geopend zodra iemand ze nodig heeft en gesloten na `idleCloseMs` zonder gebruikers.
 * Vindt één verbinding de LV1 op een nieuwe poort, dan gebruiken nieuwe verbindingen die ook.
 */
import { EventEmitter } from 'node:events';
import { Lv1Client, type Lv1ClientOptions, type Lv1Status } from '../protocol/lv1-client.ts';
import type { Lv1Event } from '../protocol/messages.ts';
import type { MixSnapshot, StateChange } from '../protocol/mix-state.ts';

export type ClientFactory = (opts: Lv1ClientOptions) => Lv1Client;

export interface AuxPoolOptions {
  client: Omit<Lv1ClientOptions, 'auxIndex' | 'deviceName' | 'deviceId'>;
  primaryAux?: number;
  idleCloseMs?: number;
  deviceName?: string;
  /** Vaste UUID per aux, zodat de LV1 ons na herstart van de bridge herkent. */
  deviceIdFor?: (auxIndex: number) => string;
}

export interface AuxHealth {
  aux: number;
  status: Lv1Status;
  port?: number;
  users: number;
  reconnects: number;
  openForSec: number;
}

export interface AuxPoolEvents {
  status: [aux: number, status: Lv1Status, detail?: string];
  ready: [aux: number, snapshot: MixSnapshot];
  change: [aux: number, changes: StateChange[], event: Lv1Event];
  log: [aux: number, line: string];
}

interface Entry {
  client: Lv1Client;
  users: number;
  idleTimer?: NodeJS.Timeout;
  reconnects: number;
  since: number;
}

export class AuxPool extends EventEmitter<AuxPoolEvents> {
  private readonly entries = new Map<number, Entry>();
  private readonly opts: AuxPoolOptions;
  private port?: number;
  readonly primaryAux: number;

  constructor(opts: AuxPoolOptions) {
    super();
    this.opts = opts;
    this.port = opts.client.port;
    this.primaryAux = opts.primaryAux ?? 0;
  }

  start(): void {
    this.open(this.primaryAux);
  }

  get(aux: number): Lv1Client | undefined {
    return this.entries.get(aux)?.client;
  }

  /** De primaire verbinding (auxlijst, consoleversie). */
  get primary(): Lv1Client {
    return this.open(this.primaryAux);
  }

  /** Neem een aux in gebruik; opent zo nodig een verbinding. */
  acquire(aux: number): Lv1Client {
    const e = this.entries.get(aux) ?? this.entries.get(this.openEntry(aux))!;
    e.users++;
    clearTimeout(e.idleTimer);
    return e.client;
  }

  release(aux: number): void {
    const e = this.entries.get(aux);
    if (!e) return;
    e.users = Math.max(0, e.users - 1);
    if (e.users === 0 && aux !== this.primaryAux) {
      clearTimeout(e.idleTimer);
      e.idleTimer = setTimeout(() => this.closeAux(aux), this.opts.idleCloseMs ?? 30_000);
    }
  }

  private open(aux: number): Lv1Client {
    return (this.entries.get(aux) ?? this.entries.get(this.openEntry(aux))!).client;
  }

  private openEntry(aux: number): number {
    const client = new Lv1Client({
      ...this.opts.client,
      port: this.port,
      auxIndex: aux,
      deviceName: `${this.opts.deviceName ?? 'LV1 Monitor'} ${aux + 1}`,
      ...(this.opts.deviceIdFor ? { deviceId: this.opts.deviceIdFor(aux) } : {}),
    });
    const entry: Entry = { client, users: 0, reconnects: 0, since: Date.now() };
    this.entries.set(aux, entry);
    client.on('status', (s, d) => {
      if (s === 'reconnecting') entry.reconnects++;
      this.emit('status', aux, s, d);
    });
    client.on('ready', (snap) => this.emit('ready', aux, snap));
    client.on('change', (ch, ev) => this.emit('change', aux, ch, ev));
    client.on('log', (l) => this.emit('log', aux, l));
    client.on('port', (p) => {
      this.port = p;
    });
    client.start().catch(() => {});
    return aux;
  }

  private closeAux(aux: number): void {
    const e = this.entries.get(aux);
    if (!e || e.users > 0) return;
    clearTimeout(e.idleTimer);
    this.entries.delete(aux);
    e.client.close();
  }

  /** Overzicht voor /health. */
  health(): AuxHealth[] {
    return [...this.entries].map(([aux, e]) => ({
      aux,
      status: e.client.status,
      port: e.client.currentPort,
      users: e.users,
      reconnects: e.reconnects,
      openForSec: Math.round((Date.now() - e.since) / 1000),
    }));
  }

  close(): void {
    for (const [aux, e] of this.entries) {
      clearTimeout(e.idleTimer);
      e.client.close();
      this.entries.delete(aux);
    }
  }
}
