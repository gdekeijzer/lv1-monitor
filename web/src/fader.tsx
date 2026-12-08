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
}

export function Fader({ value, onChange, label, size = 'small', disabled, format = fmtDb }: FaderProps) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startY: number; startPos: number; id: number } | null>(null);
  const lastTap = useRef(0);
  const [active, setActive] = useState(false);
  const pos = dbToPos(value);

  const move = (e: PointerEvent, final: boolean) => {
    const d = drag.current;
    const el = track.current;
    if (!d || !el || e.pointerId !== d.id) return;
    const h = el.getBoundingClientRect().height;
    const p = Math.min(1, Math.max(0, d.startPos + (d.startY - e.clientY) / h));
    onChange(posToDb(p), final);
  };

  return (
    <div class={`fader fader-${size}${active ? ' active' : ''}${disabled ? ' disabled' : ''}`}>
      <div class="fader-value">{format(value)}</div>
      <div
        class="fader-track"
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
          drag.current = { startY: e.clientY, startPos: pos, id: e.pointerId };
          setActive(true);
        }}
        onPointerMove={(e) => move(e, false)}
        onPointerUp={(e) => {
          move(e, true);
          drag.current = null;
          setActive(false);
        }}
        onPointerCancel={(e) => {
          move(e, true);
          drag.current = null;
          setActive(false);
        }}
      >
        <div class="fader-unity" style={{ bottom: `${dbToPos(0) * 100}%` }} />
        <div class="fader-fill" style={{ height: `${pos * 100}%` }} />
        <div class="fader-cap" style={{ bottom: `${pos * 100}%` }} />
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

/** Kleine niveaubalk (alleen lezen), voor kanalen in een groep. */
export function Meter({ value }: { value: number }) {
  return (
    <div class="meter">
      <div class="meter-fill" style={{ width: `${dbToPos(value) * 100}%` }} />
    </div>
  );
}
