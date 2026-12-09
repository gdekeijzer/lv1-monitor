/**
 * De bridge als één te starten en te stoppen geheel: LV1-verbindingen, HTTP/HTTPS/WebSocket,
 * opslag, mDNS-bekendmaking en een logbuffer. Gebruikt door de CLI (main.ts) en de desktop-app.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { AuxPool } from './aux-pool.ts';
import { BridgeServer } from './server.ts';
import { GroupStore } from './group-store.ts';
import { DeviceStore } from './device-store.ts';
import { ShowStore } from './show-store.ts';
import { ProfileStore } from './profile-store.ts';
import { LabelStore } from './label-store.ts';
import { LogBuffer, type LogEntry } from './log-buffer.ts';
import { ensureTls, localIdentity, type TlsMaterial } from './tls.ts';
import { MdnsAdvertiser } from './mdns.ts';
import { BRIDGE_VERSION, type BridgeStatus } from './api.ts';

export interface BridgeServiceOptions {
  /** IP-adres of naam van de LV1. */
  lv1: string;
  /** Vaste LV1-poort; zonder zoekt de bridge hem zelf. */
  lv1Port?: number;
  httpPort?: number;
  /** HTTPS-poort; `false` = geen HTTPS. */
  httpsPort?: number | false;
  tlsHosts?: string[];
  dataDir: string;
  engineerPin?: string;
  primaryAux?: number;
  rateHz?: number;
  /** Map met de gebouwde web-apps (web/dist). */
  webRoot?: string;
  /** Naam waaronder de bridge op het netwerk te vinden is; `false` = niet bekendmaken. */
  advertise?: string | false;
  host?: string;
}

export interface BridgeServiceStatus {
  running: boolean;
  name: string;
  version: string;
  startedAt?: number;
  httpPort?: number;
  httpsPort?: number;
  lv1: string;
  lv1Port?: number;
  pinRequired: boolean;
  /** Volledige status (LV1, mixen, verbindingen) zolang de bridge draait. */
  detail?: BridgeStatus;
}

export class BridgeService extends EventEmitter<{ log: [LogEntry]; stopped: [] }> {
  readonly logs = new LogBuffer();
  readonly opts: BridgeServiceOptions;
  private pool?: AuxPool;
  private server?: BridgeServer;
  private mdns?: MdnsAdvertiser;
  private startedAt?: number;
  private tls?: TlsMaterial;

  constructor(opts: BridgeServiceOptions) {
    super();
    this.opts = opts;
    this.logs.on('entry', (e) => this.emit('log', e));
  }

  get name(): string {
    return (this.opts.advertise || undefined) ?? `LV1 Monitor (${hostname().split('.')[0]})`;
  }

  log(line: string) {
    this.logs.add(line);
  }

  get running(): boolean {
    return !!this.server;
  }

  /** Start alles; gooit bij een bezette poort (code EADDRINUSE). */
  async start(): Promise<BridgeServiceStatus> {
    if (this.server) return this.status();
    const o = this.opts;
    const lv1 = o.lv1;

    if (o.httpsPort !== false && !this.tls) {
      try {
        this.tls = ensureTls(join(o.dataDir, 'tls'), localIdentity(o.tlsHosts ?? []), (l) => this.log(l));
      } catch (err) {
        this.log(`let op: HTTPS uit, certificaat maken mislukt (${(err as Error).message.split('\n')[0]})`);
      }
    }

    // Vaste apparaat-UUID per aux, afgeleid van de LV1-host, zodat de LV1 ons na een herstart herkent.
    const deviceIdFor = (aux: number) => {
      const h = createHash('sha1').update(`lv1-monitor-bridge|${lv1}|${aux}`).digest('hex').toUpperCase();
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
    };
    const pool = new AuxPool({
      client: { host: lv1, port: o.lv1Port, rateHz: o.rateHz ?? 25 },
      primaryAux: o.primaryAux ?? 0,
      deviceName: 'LV1 Monitor',
      deviceIdFor,
    });
    const d = o.dataDir;
    const server = new BridgeServer({
      pool,
      store: new GroupStore(join(d, 'groups.json')),
      devices: new DeviceStore(join(d, 'devices.json')),
      shows: new ShowStore(join(d, 'shows.json')),
      profiles: new ProfileStore(join(d, 'profiles.json')),
      labels: new LabelStore(join(d, 'labels.json')),
      logs: this.logs,
      bridgeName: this.name,
      lv1Host: lv1,
      host: o.host,
      port: o.httpPort ?? 8080,
      webRoot: o.webRoot && existsSync(o.webRoot) ? o.webRoot : undefined,
      engineerPin: o.engineerPin || undefined,
      tls: o.httpsPort === false ? undefined : this.tls,
      httpsPort: o.httpsPort === false ? undefined : (o.httpsPort ?? 8443),
      log: (l) => this.log(l),
    });
    pool.on('status', (aux, s, det) => this.log(`[aux ${aux}] ${s}${det ? ` (${det})` : ''}`));
    pool.on('ready', (aux, snap) =>
      this.log(`[aux ${aux}] klaar: ${snap.version} · "${snap.aux?.name}" · ${snap.channels.length} kanalen · scene "${snap.sceneName}"`),
    );

    const httpPort = await server.listen();
    this.pool = pool;
    this.server = server;
    this.startedAt = Date.now();
    this.log(
      `bridge luistert op :${httpPort} (app /, admin /admin${server.webRoot ? '' : ' — geen app gebouwd: npm run web:build'}) · LV1 ${lv1}${o.lv1Port ? `:${o.lv1Port}` : ' (poort zoeken)'}`,
    );
    if (server.httpsPort) {
      const ip = this.tls?.ips.find((x) => x !== '127.0.0.1') ?? 'localhost';
      this.log(`https op :${server.httpsPort} · telefoons instellen: http://${ip}:${httpPort}/setup`);
    }
    if (!o.engineerPin) this.log('let op: geen engineer-pincode; iedereen op het netwerk mag alles');
    pool.start();

    if (o.advertise !== false) {
      try {
        this.mdns = new MdnsAdvertiser({
          name: this.name,
          port: httpPort,
          txt: { v: BRIDGE_VERSION, https: String(server.httpsPort ?? ''), pin: o.engineerPin ? '1' : '0' },
        });
        await this.mdns.start();
        this.log(`op het netwerk bekend als "${this.name}"`);
      } catch (err) {
        this.log(`let op: bekendmaken op het netwerk mislukt (${(err as Error).message})`);
      }
    }
    return this.status();
  }

  async stop(): Promise<void> {
    const { pool, server, mdns } = this;
    if (!server) return;
    this.pool = this.server = this.mdns = undefined;
    await mdns?.stop();
    pool?.close();
    await server.close();
    this.log('bridge gestopt');
    this.emit('stopped');
  }

  status(): BridgeServiceStatus {
    return {
      running: this.running,
      name: this.name,
      version: BRIDGE_VERSION,
      startedAt: this.startedAt,
      httpPort: this.server ? (this.server.http.address() as { port: number } | null)?.port : undefined,
      httpsPort: this.server?.httpsPort,
      lv1: this.opts.lv1,
      lv1Port: this.pool?.get(this.pool.primaryAux)?.currentPort ?? this.opts.lv1Port,
      pinRequired: !!this.opts.engineerPin,
      detail: this.server?.bridgeStatus(),
    };
  }
}
