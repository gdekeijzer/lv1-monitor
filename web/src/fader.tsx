/**
 * Touch-fader. Alleen voor de UI: de stand wordt via een fadercurve omgezet naar dB.
 * Slepen is relatief (geen sprong naar waar je de baan aanraakt), zodat een per ongeluk
 * aangeraakte fader niet ineens open gaat. Dubbeltik zet op 0 dB.
 */
import { useRef, useState } from 'preact/hooks';

/** Fadercurve (stand 0–1 → dB). 0,75 = 0 dB, bovenaan +10, onderaan −∞. */
const LAW: [number, number][] = [
  [0, -144],
  [0.05, -60],
  [0.25, -30],
  [0.5, -10],
  [0.75, 0],
  [1, 10],
];

export function posToDb(p: number): number {
  if (p <= 0) return -144;
  if (p >= 1) return 10;
  for (let i = 1; i < LAW.length; i++) {
    const [p1, d1] = LAW[i]!;
    const [p0, d0] = LAW[i - 1]!;
    if (p <= p1) return d0 + ((d1 - d0) * (p - p0)) / (p1 - p0);
  }
  return 10;
}

export function dbToPos(db: number): number {
  if (db <= -144) return 0;
  if (db >= 10) return 1;
  for (let i = 1; i < LAW.length; i++) {
    const [p1, d1] = LAW[i]!;
    const [p0, d0] = LAW[i - 1]!;
    if (db <= d1) return p0 + ((p1 - p0) * (db - d0)) / (d1 - d0);
  }
  return 1;
}

export function fmtDb(db: number | undefined): string {
  if (db === undefined) return '–';
  if (db <= -144) return '−∞';
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(1)}`;
}

interface FaderProps {
  value: number;
  onChange: (db: number, final: boolean) => void;
  label?: string;
  size?: 'large' | 'small';
  disabled?: boolean;
  /** Afgeronde dB-waarde om op te tonen (bijv. groepspositie zonder −∞). */
  format?: (db: number) => string;
  /** Kleur van de knoplijn (kanaal- of groepskleur). */
  color?: string;
  /** Waardevenster boven (standaard) of onder de fader. */
  readout?: 'top' | 'bottom';
  /** Donkere knop (master). */
  dark?: boolean;
}

/** Schaalstreepjes; de kleine fader toont minder getallen. */
const SCALE_LARGE = [10, 5, 0, -5, -10, -20, -30, -40, -60, -144];
const SCALE_SMALL = [10, 0, -10, -30, -144];
const scaleLabel = (db: number) => (db <= -144 ? '∞' : db > 0 ? `+${db}` : String(db));

/** Bij 0 dB blijft de fader even hangen: binnen ±0,4 dB wordt het precies 0. */
const SNAP_DB = 0.4;

/** Fijn regelen: even stil vasthouden voor je schuift, dan gaat de fader 4× zo langzaam. */
const FINE_HOLD_MS = 350;
const FINE_FACTOR = 0.25;

export function Fader({ value, onChange, label, size = 'small', disabled, format = fmtDb, color, readout = 'top', dark }: FaderProps) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startY: number; startPos: number; id: number; moved: boolean; fine: boolean; snapped?: boolean; timer?: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  const lastTap = useRef(0);
  const [active, setActive] = useState(false);
  const [fine, setFine] = useState(false);
  const pos = dbToPos(value);
  const scale = size === 'large' ? SCALE_LARGE : SCALE_SMALL;

  const move = (e: PointerEvent, final: boolean) => {
    const d = drag.current;
    const el = track.current;
    if (!d || !el || e.pointerId !== d.id) return;
    const dy = d.startY - e.clientY;
    if (!d.moved && Math.abs(dy) < 3 && !final) return;
    if (!d.moved) {
      d.moved = true;
      clearTimeout(d.timer);
    }
    const h = el.getBoundingClientRect().height;
    const factor = d.fine || e.altKey || e.shiftKey ? FINE_FACTOR : 1;
    const p = Math.min(1, Math.max(0, d.startPos + (dy * factor) / h));
    let db = posToDb(p);
    const snap = Math.abs(db) < SNAP_DB;
    if (snap) {
      db = 0;
      // Korte tik bij binnenkomen (Android; iOS kent geen trillen vanuit een webapp).
      if (!d.snapped) navigator.vibrate?.(8);
    }
    d.snapped = snap;
    if (d.moved) onChange(db, final);
  };
  const end = (e: PointerEvent) => {
    move(e, true);
    clearTimeout(drag.current?.timer);
    drag.current = null;
    setActive(false);
    setFine(false);
  };

  return (
    <div
      class={`fader fader-${size}${active ? ' active' : ''}${fine ? ' fine' : ''}${disabled ? ' disabled' : ''}${readout === 'bottom' ? ' readout-bottom' : ''}${dark ? ' dark' : ''}`}
      style={color ? { '--cap-line': color } : undefined}
    >
      <div class="fader-readout">{format(value)}</div>
      <div
        class="fader-body"
        ref={track}
        onPointerDown={(e) => {
          if (disabled) return;
          const now = performance.now();
          if (now - lastTap.current < 300) {
            onChange(0, true);
            lastTap.current = 0;
            return;
          }
          lastTap.current = now;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const d = { startY: e.clientY, startPos: pos, id: e.pointerId, moved: false, fine: false } as NonNullable<typeof drag.current>;
          d.timer = setTimeout(() => {
            if (drag.current === d && !d.moved) {
              d.fine = true;
              setFine(true);
            }
          }, FINE_HOLD_MS);
          drag.current = d;
          setActive(true);
        }}
        onPointerMove={(e) => move(e, false)}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <div class="fader-scale" aria-hidden="true">
          {scale.map((db) => (
            <span key={db} class={`tick${db === 0 ? ' unity' : ''}`} style={{ bottom: `${dbToPos(db) * 100}%` }}>
              {scaleLabel(db)}
            </span>
          ))}
        </div>
        <div class="fader-slot" />
        <div class="fader-cap" style={{ bottom: `${pos * 100}%` }}>
          <span class="cap-line" />
        </div>
      </div>
      {label !== undefined && <div class="fader-label">{label}</div>}
    </div>
  );
}

interface SliderProps {
  value: number;
  min: number;
  max: number;
  /** Waarde bij dubbeltik. */
  reset: number;
  /** Logaritmische schaal (frequentie). */
  log?: boolean;
  /** Vulling vanaf het midden (pan, EQ-gain) in plaats van vanaf links. */
  centered?: boolean;
  format: (v: number) => string;
  label?: string;
  onChange: (v: number, final: boolean) => void;
}

/** Horizontale schuif voor pan en EQ; slepen is relatief, dubbeltik zet terug. */
export function Slider({ value, min, max, reset, log, centered, format, label, onChange }: SliderProps) {
  const toPos = (v: number) =>
    log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
  const fromPos = (p: number) => (log ? min * (max / min) ** p : min + p * (max - min));
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startX: number; startPos: number; id: number } | null>(null);
  const lastTap = useRef(0);
  const pos = Math.min(1, Math.max(0, toPos(value)));
  const center = centered ? toPos(reset) : 0;

  const move = (e: PointerEvent, final: boolean) => {
    const d = drag.current;
    const el = track.current;
    if (!d || !el || e.pointerId !== d.id) return;
    const p = Math.min(1, Math.max(0, d.startPos + (e.clientX - d.startX) / el.getBoundingClientRect().width));
    onChange(fromPos(p), final);
  };
  const stop = (e: PointerEvent) => {
    move(e, true);
    drag.current = null;
  };

  return (
    <div class="slider">
      {label && <span class="slider-label">{label}</span>}
      <div
        class="slider-track"
        ref={track}
        onPointerDown={(e) => {
          const now = performance.now();
          if (now - lastTap.current < 300) {
            onChange(reset, true);
            lastTap.current = 0;
            return;
          }
          lastTap.current = now;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          drag.current = { startX: e.clientX, startPos: pos, id: e.pointerId };
        }}
        onPointerMove={(e) => move(e, false)}
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        <div
          class="slider-fill"
          style={{ left: `${Math.min(center, pos) * 100}%`, width: `${Math.abs(pos - center) * 100}%` }}
        />
        <div class="slider-thumb" style={{ left: `${pos * 100}%` }} />
      </div>
      <span class="slider-value">{format(value)}</span>
    </div>
  );
}

export const fmtPan = (p: number) => {
  const r = Math.round(p);
  return r === 0 ? 'C' : r < 0 ? `L${-r}` : `R${r}`;
};

export const fmtHz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`);

/** Kleine niveaubalk (alleen lezen): de send-stand van een kanaal in een groep. */
export function Meter({ value, color }: { value: number; color?: string }) {
  return (
    <div class="meter" style={color ? { '--meter': color } : undefined}>
      <div class="meter-fill" style={{ width: `${dbToPos(value) * 100}%` }} />
      <div class="meter-unity" style={{ left: `${dbToPos(0) * 100}%` }} />
    </div>
  );
}
