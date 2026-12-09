/**
 * Groepsdefinities per aux, optioneel bewaard in een JSON-bestand zodat ze een herstart
 * van de bridge overleven. Later beheert de engineer ze via shows/profielen.
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GroupDef } from './groups.ts';

export class GroupStore {
  private readonly groups = new Map<number, GroupDef[]>();
  private readonly file?: string;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, GroupDef[]>;
      for (const [aux, list] of Object.entries(data)) this.groups.set(Number(aux), list);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  list(aux: number): GroupDef[] {
    return this.groups.get(aux) ?? [];
  }

  find(aux: number, id: string): GroupDef | undefined {
    return this.list(aux).find((g) => g.id === id);
  }

  /** Nieuw of bijgewerkt; zonder id krijgt de groep er een. */
  upsert(aux: number, def: Omit<GroupDef, 'id'> & { id?: string }): GroupDef {
    const g: GroupDef = {
      id: def.id ?? randomUUID(),
      name: def.name,
      members: def.members.map((m) => ({ type: m.type, index: m.index })),
      ...(def.color ? { color: def.color } : {}),
    };
    const list = this.list(aux).filter((x) => x.id !== g.id);
    const old = this.list(aux).findIndex((x) => x.id === g.id);
    if (old >= 0) list.splice(old, 0, g);
    else list.push(g);
    this.groups.set(aux, list);
    this.save();
    return g;
  }

  remove(aux: number, id: string): boolean {
    const list = this.list(aux);
    const next = list.filter((g) => g.id !== id);
    if (next.length === list.length) return false;
    this.groups.set(aux, next);
    this.save();
    return true;
  }

  /** Volgorde aanpassen; onbekende id's worden genegeerd, ontbrekende komen achteraan. */
  reorder(aux: number, ids: string[]): void {
    const list = this.list(aux);
    const pos = new Map(ids.map((id, i) => [id, i]));
    const sorted = [...list].sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity));
    this.groups.set(aux, sorted);
    this.save();
  }

  /** Groepen van één aux vervangen (profiel toepassen); elke groep krijgt een nieuw id. */
  setAux(aux: number, defs: Omit<GroupDef, 'id'>[]): GroupDef[] {
    const list = defs.map((d) => ({
      id: randomUUID(),
      name: d.name,
      members: d.members.map((m) => ({ type: m.type, index: m.index })),
      ...(d.color ? { color: d.color } : {}),
    }));
    if (list.length) this.groups.set(aux, list);
    else this.groups.delete(aux);
    this.save();
    return list;
  }

  /** Alle groepen per aux (kopie), voor een show. */
  snapshot(): Record<number, GroupDef[]> {
    const out: Record<number, GroupDef[]> = {};
    for (const [aux, list] of this.groups) if (list.length) out[aux] = structuredClone(list);
    return out;
  }

  /** Alles vervangen (show laden). Geeft de auxen terug waarvan de groepen veranderden. */
  replaceAll(data: Record<number, GroupDef[]>): number[] {
    const before = this.snapshot();
    const auxes = new Set([...Object.keys(before), ...Object.keys(data)].map(Number));
    this.groups.clear();
    for (const [aux, list] of Object.entries(data)) if (list.length) this.groups.set(Number(aux), structuredClone(list));
    this.save();
    return [...auxes].filter((a) => JSON.stringify(before[a] ?? []) !== JSON.stringify(this.list(a)));
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.groups), null, 2));
    renameSync(tmp, this.file);
  }
}
