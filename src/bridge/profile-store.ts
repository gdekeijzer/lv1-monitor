/**
 * Profielen: de groepen én de mixstand van een muzikant, los van een aux. De engineer bewaart
 * een profiel vanaf een aux en zet het later op dezelfde of een andere aux; dat vervangt de
 * groepen van die aux en schrijft de niveaus, pan, master en EQ naar de console
 * (besloten 2026-12-08). Kanalen worden herkend aan (type, index), niet aan de naam.
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GroupDef } from './groups.ts';

export interface ProfileMix {
  sends: { type: number; index: number; name: string; gain: number; on: boolean; pan: number }[];
  master: { gain?: number; muted?: boolean };
  eq: { band: number; freq?: number; gain?: number }[];
}

export interface Profile {
  id: string;
  name: string;
  updated: number;
  /** Aux waarvan het profiel het laatst bewaard is (alleen ter informatie). */
  fromAux: number;
  groups: Omit<GroupDef, 'id'>[];
  mix: ProfileMix;
}

export class ProfileStore {
  private profiles: Profile[] = [];
  private readonly file?: string;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as Profile[];
      if (Array.isArray(d)) this.profiles = d;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  list(): Profile[] {
    return this.profiles;
  }

  get(id: string): Profile | undefined {
    return this.profiles.find((p) => p.id === id);
  }

  /** Nieuw (zonder id) of overschrijven. */
  save(def: { id?: string; name?: string; fromAux: number; groups: Profile['groups']; mix: ProfileMix }): Profile | undefined {
    const old = def.id ? this.get(def.id) : undefined;
    if (def.id && !old) return undefined;
    const p: Profile = {
      id: old?.id ?? randomUUID(),
      name: def.name ?? old?.name ?? 'Profiel',
      updated: Date.now(),
      fromAux: def.fromAux,
      groups: structuredClone(def.groups),
      mix: structuredClone(def.mix),
    };
    this.profiles = old ? this.profiles.map((x) => (x.id === p.id ? p : x)) : [...this.profiles, p];
    this.write();
    return p;
  }

  remove(id: string): boolean {
    const n = this.profiles.length;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (this.profiles.length === n) return false;
    this.write();
    return true;
  }

  private write(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.profiles, null, 2));
    renameSync(tmp, this.file);
  }
}
