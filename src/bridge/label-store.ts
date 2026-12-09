/**
 * Eigen namen en kleuren die de engineer in de admin kiest: een weergavenaam per monitormix
 * (de console houdt haar eigen naam) en kleuren voor mixen en kanalen. Tot het onderzoek naar
 * het protocol (fase 3.0) laat zien of de console deze zelf levert, komen ze hier vandaan.
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Labels {
  /** aux-index → weergavenaam en kleur. */
  auxes: { [aux: number]: { name?: string; color?: string } };
  /** kanaal "type:index" → kleur. Geldt voor alle mixen (het is hetzelfde kanaal). */
  channels: { [key: string]: { color?: string } };
}

export const COLOR = /^#[0-9a-f]{6}$/i;

export class LabelStore {
  private data: Labels = { auxes: {}, channels: {} };
  private readonly file?: string;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<Labels>;
      this.data = { auxes: d.auxes ?? {}, channels: d.channels ?? {} };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  get(): Labels {
    return structuredClone(this.data);
  }

  aux(index: number): { name?: string; color?: string } {
    return this.data.auxes[index] ?? {};
  }

  /** `null` wist het veld (terug naar de naam/kleur van de console). */
  setAux(index: number, patch: { name?: string | null; color?: string | null }) {
    const cur = { ...this.data.auxes[index] };
    if (patch.name !== undefined) {
      if (patch.name === null) delete cur.name;
      else cur.name = patch.name;
    }
    if (patch.color !== undefined) {
      if (patch.color === null) delete cur.color;
      else cur.color = patch.color;
    }
    if (Object.keys(cur).length) this.data.auxes[index] = cur;
    else delete this.data.auxes[index];
    this.save();
  }

  setChannel(key: string, color: string | null) {
    if (color === null) delete this.data.channels[key];
    else this.data.channels[key] = { color };
    this.save();
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}
