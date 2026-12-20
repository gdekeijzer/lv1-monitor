/**
 * Telefoons van muzikanten en de aux waaraan ze vastzitten. Een telefoon meldt zich met een
 * eigen apparaat-ID (bewaard in de app); de eerste mix die hij kiest wordt de zijne. Daarna
 * kan alleen de engineer hem losmaken of aan een andere aux koppelen. Dit voorkomt vergissingen
 * op het podium; het is geen beveiliging tegen iemand die bewust een nieuw ID verzint.
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ChannelRef } from '../protocol/messages.ts';

export interface DeviceRecord {
  id: string;
  name: string;
  /** null = los, mag zelf een mix kiezen. */
  aux: number | null;
  lastSeen: number;
  /** Eigen kanaal ("IK") van de muzikant op deze telefoon. */
  pinned?: ChannelRef | null;
}

const MAX_DEVICES = 500;

export class DeviceStore {
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly file?: string;
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const list = JSON.parse(readFileSync(file, 'utf8')) as DeviceRecord[];
      for (const d of list) this.devices.set(d.id, d);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  get(id: string): DeviceRecord | undefined {
    return this.devices.get(id);
  }

  list(): DeviceRecord[] {
    return [...this.devices.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /** Aanmelden: bestaand apparaat bijwerken of een nieuw (los) apparaat aanmaken. */
  seen(id: string, name: string): DeviceRecord {
    let d = this.devices.get(id);
    if (!d) {
      if (this.devices.size >= MAX_DEVICES) this.evictOldest();
      d = { id, name, aux: null, lastSeen: Date.now() };
      this.devices.set(id, d);
      this.save();
    } else {
      d.lastSeen = Date.now();
      this.saveSoon(); // alleen lastSeen: niet bij elke verbinding meteen schrijven
    }
    return d;
  }

  update(id: string, patch: { name?: string; aux?: number | null; pinned?: ChannelRef | null }): DeviceRecord | undefined {
    const d = this.devices.get(id);
    if (!d) return undefined;
    if (patch.name !== undefined) d.name = patch.name;
    if (patch.aux !== undefined) d.aux = patch.aux;
    if (patch.pinned !== undefined) {
      if (patch.pinned === null) delete d.pinned;
      else d.pinned = patch.pinned;
    }
    this.save();
    return d;
  }

  remove(id: string): boolean {
    const ok = this.devices.delete(id);
    if (ok) this.save();
    return ok;
  }

  /** Koppelingen apparaat → aux (alleen gekoppelde apparaten), voor een show. */
  bindings(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of this.devices.values()) if (d.aux !== null) out[d.id] = d.aux;
    return out;
  }

  /**
   * Koppelingen uit een show zetten: apparaten in de show krijgen hun aux, alle andere worden
   * los (die kiezen dan zelf opnieuw). Geeft de gewijzigde apparaat-ID's terug.
   */
  applyBindings(bindings: Record<string, number>): string[] {
    const changed: string[] = [];
    for (const d of this.devices.values()) {
      const aux = bindings[d.id] ?? null;
      if (d.aux !== aux) {
        d.aux = aux;
        changed.push(d.id);
      }
    }
    if (changed.length) this.save();
    return changed;
  }

  /** Wachtende schrijfactie nu uitvoeren (bij afsluiten). */
  flush(): void {
    if (this.saveTimer) this.save();
  }

  private evictOldest() {
    const oldest = this.list().at(-1);
    if (oldest) this.devices.delete(oldest.id);
  }

  private saveSoon() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.save(), 5000);
    this.saveTimer.unref?.();
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2));
    renameSync(tmp, this.file);
  }
}
