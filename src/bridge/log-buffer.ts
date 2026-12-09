/** Laatste logregels van de bridge, voor de admin (live log) en de desktop-app. */
import { EventEmitter } from 'node:events';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  /** Volgnummer, oplopend; handig om bij te houden wat al getoond is. */
  seq: number;
  time: number;
  level: LogLevel;
  line: string;
}

export class LogBuffer extends EventEmitter<{ entry: [LogEntry] }> {
  private readonly entries: LogEntry[] = [];
  private seq = 0;
  private readonly max: number;

  constructor(max = 1000) {
    super();
    this.max = max;
  }

  add(line: string, level: LogLevel = guessLevel(line)): LogEntry {
    const e: LogEntry = { seq: ++this.seq, time: Date.now(), level, line };
    this.entries.push(e);
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
    this.emit('entry', e);
    return e;
  }

  recent(n = 200): LogEntry[] {
    return this.entries.slice(-n);
  }
}

/** Grof niveau uit de tekst, zodat bestaande logregels niet allemaal aangepast hoeven. */
function guessLevel(line: string): LogLevel {
  if (/fout|error|mislukt|afgebroken|kapot/i.test(line)) return 'error';
  if (/let op|waarschuw|verkeerde|closed|disconnect|herverbind|reconnect|niet verbonden/i.test(line)) return 'warn';
  return 'info';
}

export function timestamp(t = Date.now()): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}
