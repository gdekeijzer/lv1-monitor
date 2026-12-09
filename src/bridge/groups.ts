/**
 * Virtuele groepen, VCA-stijl in dB: een groepsbeweging verschuift elk kanaal met hetzelfde
 * aantal dB, zodat de onderlinge balans exact blijft. De LV1 kent geen groepen; de bridge
 * maakt er per kanaal een /Set/Aux/Send/Gain van.
 *
 * Een groep heeft een positie (dB, begint op 0) die alleen voor de UI bestaat. Een beweging
 * ("gebaar") begint bij de eerste setGroup: dan worden de huidige kanaalstanden vastgelegd.
 * Tijdens het gebaar is kanaal = beginstand + (positie − beginpositie). Na `end()` of
 * `idleMs` zonder beweging is het gebaar klaar; een volgend gebaar legt de standen opnieuw
 * vast, zodat wijzigingen van de console of een andere client meegenomen worden.
 *
 * Grenzen (zie CLAUDE.md): de groep stopt zodra één kanaal +10 dB haalt, en zodra het laagste
 * kanaal −144 (−∞) haalt. Kanalen die al op −∞ staan blijven daar en tellen niet mee.
 */
import { GAIN_MAX_DB, GAIN_MIN_DB, channelKey, type ChannelRef } from '../protocol/messages.ts';

export interface GroupDef {
  id: string;
  name: string;
  members: ChannelRef[];
  /** Kleur in de app (#rrggbb), gekozen door de engineer. */
  color?: string;
}

/** Toegestaan bereik voor de verschuiving, gegeven de beginstanden. */
export function offsetLimits(bases: number[]): { min: number; max: number } {
  const live = bases.filter((b) => b > GAIN_MIN_DB);
  if (live.length === 0) return { min: 0, max: 0 };
  return { min: GAIN_MIN_DB - Math.min(...live), max: GAIN_MAX_DB - Math.max(...live) };
}

interface Gesture {
  startPos: number;
  bases: Map<string, { ch: ChannelRef; db: number }>;
  limits: { min: number; max: number };
  idle?: NodeJS.Timeout;
}

export interface GroupMoverDeps {
  getGain: (ch: ChannelRef) => number | undefined;
  setGain: (ch: ChannelRef, db: number) => void;
  idleMs?: number;
}

export class GroupMover {
  private readonly positions = new Map<string, number>();
  private readonly gestures = new Map<string, Gesture>();
  private readonly deps: GroupMoverDeps;
  private readonly idleMs: number;

  constructor(deps: GroupMoverDeps) {
    this.deps = deps;
    this.idleMs = deps.idleMs ?? 500;
  }

  position(groupId: string): number {
    return this.positions.get(groupId) ?? 0;
  }

  /**
   * Zet de groep op `value` (dB-positie). Geeft de werkelijk gezette positie terug; die kan
   * lager/hoger zijn dan gevraagd als een grens bereikt is.
   */
  move(group: GroupDef, value: number): number {
    if (!Number.isFinite(value)) throw new RangeError('groepspositie moet een eindig getal zijn');
    let g = this.gestures.get(group.id);
    if (!g) {
      const bases = new Map<string, { ch: ChannelRef; db: number }>();
      for (const ch of group.members) {
        const db = this.deps.getGain(ch);
        if (db !== undefined) bases.set(channelKey(ch), { ch, db });
      }
      g = { startPos: this.position(group.id), bases, limits: offsetLimits([...bases.values()].map((b) => b.db)) };
      this.gestures.set(group.id, g);
    }
    clearTimeout(g.idle);
    g.idle = setTimeout(() => this.end(group.id), this.idleMs);

    const offset = Math.min(g.limits.max, Math.max(g.limits.min, value - g.startPos));
    const pos = g.startPos + offset;
    if (pos !== this.position(group.id)) {
      for (const { ch, db } of g.bases.values()) {
        if (db <= GAIN_MIN_DB) continue; // −∞ blijft −∞
        this.deps.setGain(ch, Math.min(GAIN_MAX_DB, Math.max(GAIN_MIN_DB, db + offset)));
      }
    }
    this.positions.set(group.id, pos);
    return pos;
  }

  /** Einde van een gebaar (loslaten). */
  end(groupId: string): void {
    const g = this.gestures.get(groupId);
    if (!g) return;
    clearTimeout(g.idle);
    this.gestures.delete(groupId);
  }

  /** Groep verwijderd of gewijzigd: gebaar en positie vergeten. */
  forget(groupId: string): void {
    this.end(groupId);
    this.positions.delete(groupId);
  }

  dispose(): void {
    for (const id of [...this.gestures.keys()]) this.end(id);
  }
}
