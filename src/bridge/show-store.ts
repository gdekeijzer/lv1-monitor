/**
 * Shows: de voorbereiding van de engineer onder een naam. Een show bewaart de groepen per aux
 * en welke telefoon bij welke aux hoort. Laden vervangt die; de console zelf (niveaus, pan,
 * EQ) blijft onaangeroerd, die komt uit de LV1-scene (besloten 2026-12-08).
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GroupDef } from './groups.ts';

export interface Show {
  id: string;
  name: string;
  updated: number;
  /** aux-index → groepen. */
  groups: Record<number, GroupDef[]>;
  /** apparaat-ID → aux-index. */
  devices: Record<string, number>;
}

interface ShowFile {
  active?: string;
  shows: Show[];
}

export class ShowStore {
  private data: ShowFile = { shows: [] };
  private readonly file?: string;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as ShowFile;
      this.data = { active: d.active, shows: Array.isArray(d.shows) ? d.shows : [] };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  list(): Show[] {
    return this.data.shows;
  }

  get(id: string): Show | undefined {
    return this.data.shows.find((s) => s.id === id);
  }

  get active(): Show | undefined {
    return this.data.active ? this.get(this.data.active) : undefined;
  }

  /** Nieuw (zonder id) of overschrijven; de bewaarde show wordt de actieve. */
  save(def: { id?: string; name?: string; groups: Show['groups']; devices: Show['devices'] }): Show | undefined {
    const old = def.id ? this.get(def.id) : undefined;
    if (def.id && !old) return undefined;
    const show: Show = {
      id: old?.id ?? randomUUID(),
      name: def.name ?? old?.name ?? 'Show',
      updated: Date.now(),
      groups: structuredClone(def.groups),
      devices: { ...def.devices },
    };
    this.data.shows = old ? this.data.shows.map((s) => (s.id === show.id ? show : s)) : [...this.data.shows, show];
    this.data.active = show.id;
    this.write();
    return show;
  }

  setActive(id: string | undefined) {
    this.data.active = id;
    this.write();
  }

  remove(id: string): boolean {
    const n = this.data.shows.length;
    this.data.shows = this.data.shows.filter((s) => s.id !== id);
    if (this.data.shows.length === n) return false;
    if (this.data.active === id) this.data.active = undefined;
    this.write();
    return true;
  }

  private write(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}
