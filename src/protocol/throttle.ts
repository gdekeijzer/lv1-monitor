/**
 * Afremmen per parameter: hoogstens `rateHz` berichten per seconde per sleutel.
 * De eerste waarde gaat direct; tussentijdse waarden worden samengevoegd tot de laatste,
 * en die laatste (de eindwaarde bij loslaten) wordt altijd verstuurd.
 */
export class KeyedThrottle<T> {
  private readonly intervalMs: number;
  private readonly lastSent = new Map<string, number>();
  private readonly pending = new Map<string, { value: T; timer: NodeJS.Timeout }>();
  private readonly send: (key: string, value: T) => void;
  private readonly now: () => number;

  constructor(rateHz: number, send: (key: string, value: T) => void, now: () => number = () => performance.now()) {
    if (!(rateHz > 0)) throw new RangeError('rateHz moet > 0 zijn');
    this.send = send;
    this.now = now;
    this.intervalMs = 1000 / rateHz;
  }

  push(key: string, value: T): void {
    const p = this.pending.get(key);
    if (p) {
      p.value = value; // wordt verstuurd zodra de timer afgaat
      return;
    }
    const wait = (this.lastSent.get(key) ?? -Infinity) + this.intervalMs - this.now();
    if (wait <= 0) {
      this.fire(key, value);
      return;
    }
    const entry = {
      value,
      timer: setTimeout(() => {
        this.pending.delete(key);
        this.fire(key, entry.value);
      }, wait),
    };
    this.pending.set(key, entry);
  }

  private fire(key: string, value: T): void {
    this.lastSent.set(key, this.now());
    this.send(key, value);
  }

  /** Verstuur alles wat nog wacht meteen. */
  flush(): void {
    for (const [key, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(key);
      this.fire(key, p.value);
    }
  }

  /** Gooi alles weg wat nog wacht (bijv. bij verbreken). */
  clear(): void {
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
    this.lastSent.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
