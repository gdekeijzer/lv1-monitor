/**
 * Gedeelde mixeronderdelen voor de monitor-app en de admin: kleuren, scribble strips,
 * kanaalstrips, master en EQ. De bridge-verbinding wordt meegegeven, zodat beide apps hun
 * eigen Bridge hebben.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { chKey, type AppState, type Bridge, type ChannelRef, type ChannelState, type GroupState } from './store.ts';
import { Fader, Meter, Slider, fmtDb, fmtHz, fmtPan } from './fader.tsx';

// ------------------------------------------------------------------- stand

export function useBridge(bridge: Bridge): AppState {
  const [s, set] = useState(bridge.get());
  useEffect(() => {
    const off = bridge.subscribe(set);
    set(bridge.get()); // wat binnenkwam vóór het aanmelden
    return off;
  }, [bridge]);
  return s;
}

// ------------------------------------------------------------------- kleuren

/** Kleuren zoals op een console-scribble strip. */
export const PALETTE: { name: string; color: string }[] = [
  { name: 'Rood', color: '#e5484d' },
  { name: 'Oranje', color: '#f76b15' },
  { name: 'Geel', color: '#ffc53d' },
  { name: 'Groen', color: '#46a758' },
  { name: 'Cyaan', color: '#00a2c7' },
  { name: 'Blauw', color: '#3e63dd' },
  { name: 'Paars', color: '#8e4ec6' },
  { name: 'Roze', color: '#d6409f' },
  { name: 'Wit', color: '#d9dde3' },
];

/** Standaard per kanaaltype: ingang, LV1-groepsbus, FX-return. */
const TYPE_COLOR: Record<number, string> = { 0: '#7d8796', 1: '#ffc53d', 2: '#8e4ec6' };
export const AUX_COLOR = '#3e63dd';
export const GROUP_COLOR = '#00a2c7';

export function channelColor(s: AppState, c: ChannelRef): string {
  return s.channelColors[chKey(c)] ?? TYPE_COLOR[c.type] ?? TYPE_COLOR[0]!;
}

export function auxColor(s: AppState, aux: number | undefined): string {
  return s.console?.auxes.find((a) => a.index === aux)?.color ?? AUX_COLOR;
}

/** Donkere of lichte tekst, afhankelijk van de achtergrond. */
export function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#101114' : '#ffffff';
}

export function Swatches({ value, onPick, allowReset }: { value?: string; onPick: (c: string | null) => void; allowReset?: boolean }) {
  return (
    <div class="swatches" role="radiogroup" aria-label="Kleur">
      {PALETTE.map((p) => (
        <button
          key={p.color}
          role="radio"
          aria-checked={value === p.color}
          aria-label={p.name}
          title={p.name}
          class={`swatch${value === p.color ? ' on' : ''}`}
          style={{ background: p.color }}
          onClick={() => onPick(p.color)}
        />
      ))}
      {allowReset && (
        <button class={`swatch reset${!value ? ' on' : ''}`} title="Standaardkleur" aria-label="Standaardkleur" onClick={() => onPick(null)}>
          ×
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- scribble strip

interface ScribbleProps {
  name: string;
  color: string;
  sub?: ComponentChildren;
  dim?: boolean;
  selected?: boolean;
  onClick?: () => void;
  title?: string;
  class?: string;
}

/** Gekleurd naamvlak, zoals het lcd-schermpje boven een consolekanaal. */
export function Scribble({ name, color, sub, dim, selected, onClick, title, class: cls = '' }: ScribbleProps) {
  const style = { '--scribble': color, '--scribble-text': textOn(color) };
  const inner = (
    <>
      <span class="scribble-name">{name}</span>
      {sub !== undefined && <span class="scribble-sub">{sub}</span>}
    </>
  );
  const c = `scribble ${cls}${dim ? ' dim' : ''}${selected ? ' selected' : ''}`;
  return onClick ? (
    <button class={c} style={style} onClick={onClick} title={title}>
      {inner}
    </button>
  ) : (
    <div class={c} style={style} title={title}>
      {inner}
    </div>
  );
}

export function ConnLed({ s }: { s: AppState }) {
  const ok = s.conn === 'open' && s.console?.status === 'ready' && (s.aux === undefined || s.auxStatus === 'ready');
  const text =
    s.conn !== 'open' ? 'Geen verbinding met de bridge' : s.console?.status !== 'ready' ? 'Bridge zoekt de LV1' : ok ? 'Verbonden' : 'Mix laden';
  return (
    <span class={`led ${ok ? 'ok' : 'warn'}`} title={text} role="status" aria-label={text}>
      <span class="led-text">{ok ? 'LV1' : s.conn !== 'open' ? 'BRIDGE' : 'LV1'}</span>
    </span>
  );
}

// ------------------------------------------------------------------- strips

const TYPE_NAMES: Record<number, string> = { 0: 'Ingangen', 1: 'Groepen', 2: 'FX' };
export const typeName = (t: number) => TYPE_NAMES[t] ?? `Type ${t}`;

/** Mini-panweergave: een streepje dat links/rechts staat. */
function PanDot({ pan }: { pan: number }) {
  return (
    <span class="pan-dot" aria-label={`pan ${fmtPan(pan)}`}>
      <span class="pan-dot-mark" style={{ left: `${((pan + 45) / 90) * 100}%` }} />
    </span>
  );
}

interface StripsProps {
  bridge: Bridge;
  s: AppState;
  /** Admin: kleur kiezen bij het gekozen kanaal. */
  editColors?: boolean;
  /** Groepeer per type met een kopje (admin). */
  sections?: boolean;
}

/** Rij kanaalstrips: AAN-knop, pan, fader, scribble strip. Tik op de naam voor pan (en kleur). */
export function ChannelStrips({ bridge, s, editColors, sections }: StripsProps) {
  const [all, setAll] = useState(!!sections);
  const [selKey, setSelKey] = useState<string>();
  const shown = s.channels.filter((c) => all || c.on);
  const sel = s.channels.find((c) => chKey(c) === selKey);
  const blocks = useMemo(() => {
    if (!sections) return [{ type: -1, chs: shown }];
    const out: { type: number; chs: ChannelState[] }[] = [];
    for (const c of shown) {
      const last = out[out.length - 1];
      if (last && last.type === c.type) last.chs.push(c);
      else out.push({ type: c.type, chs: [c] });
    }
    return out;
  }, [shown, sections]);

  return (
    <div class="channels-view">
      <div class="strips">
        {blocks.map((b) => (
          <div class="strip-block" key={b.type}>
            {sections && <div class="strip-block-head">{typeName(b.type)}</div>}
            <div class="strip-row">
              {b.chs.map((c) => {
                const color = channelColor(s, c);
                const k = chKey(c);
                return (
                  <div key={k} class={`strip${c.on ? '' : ' off'}${k === selKey ? ' picked' : ''}`}>
                    <button class={`key on-key${c.on ? ' lit' : ''}`} onClick={() => bridge.setOn(c, !c.on)} aria-pressed={c.on}>
                      ON
                    </button>
                    <button class="pan-key" onClick={() => setSelKey(k === selKey ? undefined : k)} title={`Pan ${fmtPan(c.pan)}`}>
                      <PanDot pan={c.pan} />
                    </button>
                    <Fader value={c.gain} color={color} onChange={(db, final) => bridge.setGain(c, db, final)} />
                    <Scribble
                      name={c.name}
                      color={color}
                      dim={!c.on}
                      selected={k === selKey}
                      onClick={() => setSelKey(k === selKey ? undefined : k)}
                      title={editColors ? 'Pan en kleur' : 'Pan instellen'}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        {shown.length === 0 && <div class="empty">Alle kanalen staan uit in deze mix.</div>}
      </div>
      {sel && (
        <div class="strip-panel">
          <Slider
            label={`${sel.name} pan`}
            value={sel.pan}
            min={-45}
            max={45}
            reset={0}
            centered
            format={fmtPan}
            onChange={(v, final) => bridge.setPan(sel, Math.round(v * 10) / 10, final)}
          />
          {editColors && (
            <div class="strip-panel-colors">
              <span class="slider-label">Kleur</span>
              <Swatches value={s.channelColors[chKey(sel)]} allowReset onPick={(c) => bridge.setChannelColor(sel, c)} />
            </div>
          )}
          <button class="close" onClick={() => setSelKey(undefined)} aria-label="Sluiten">
            ×
          </button>
        </div>
      )}
      <label class="show-all">
        <input type="checkbox" checked={all} onChange={(e) => setAll((e.target as HTMLInputElement).checked)} /> ook kanalen die uit staan
      </label>
    </div>
  );
}

/** Eén groep: grote fader in de groepskleur en de kanalen erin met hun stand. */
export function GroupView({ bridge, s, g }: { bridge: Bridge; s: AppState; g: GroupState }) {
  const byKey = useMemo(() => new Map(s.channels.map((c) => [chKey(c), c])), [s.channels]);
  const members = g.members.map((m) => byKey.get(chKey(m))).filter((c): c is ChannelState => !!c);
  const color = g.color ?? GROUP_COLOR;
  return (
    <div class="group-view">
      <div class="group-fader">
        <Fader size="large" value={g.position} color={color} onChange={(db, final) => bridge.setGroup(g.id, db, final)} />
        <Scribble name={g.name} color={color} class="wide" />
      </div>
      <ul class="members">
        {members.map((c) => (
          <li key={chKey(c)} class={c.on ? '' : 'off'}>
            <Scribble name={c.name} color={channelColor(s, c)} dim={!c.on} class="mini" />
            <Meter value={c.on ? c.gain : -144} color={channelColor(s, c)} />
            <span class="m-db">{c.on ? fmtDb(c.gain) : 'uit'}</span>
          </li>
        ))}
        {members.length === 0 && <li class="empty">Deze groep heeft nog geen kanalen.</li>}
      </ul>
    </div>
  );
}

/** Master van de mix met mute. */
export function MasterStrip({ bridge, s, size = 'large', label = 'Master' }: { bridge: Bridge; s: AppState; size?: 'large' | 'small'; label?: string }) {
  const color = auxColor(s, s.aux);
  return (
    <div class={`master-strip master-${size}`}>
      <button class={`key mute-key${s.master.muted ? ' lit' : ''}`} onClick={() => bridge.setMute(!s.master.muted)} aria-pressed={!!s.master.muted}>
        MUTE
      </button>
      <Fader size={size} value={s.master.gain ?? -144} color={color} onChange={(db, final) => bridge.setMaster(db, final)} />
      <Scribble name={label} color={color} class={size === 'large' ? 'wide' : ''} />
    </div>
  );
}

/** Aux-EQ: vier banden met gain en frequentie. */
export function EqView({ bridge, s }: { bridge: Bridge; s: AppState }) {
  return (
    <div class="eq-view">
      {[1, 2, 3, 4].map((band) => {
        const b = s.eq[band] ?? {};
        return (
          <div key={band} class={`eq-band${b.on === false ? ' off' : ''}`}>
            <div class="eq-title">
              Band {band}
              {b.on === false && <span class="eq-off"> · staat uit op de console</span>}
            </div>
            <Slider
              label="Gain"
              value={b.gain ?? 0}
              min={-15}
              max={15}
              reset={0}
              centered
              format={(v) => `${fmtDb(v)} dB`}
              onChange={(v, final) => bridge.setEq(band, 'gain', Math.round(v * 10) / 10, final)}
            />
            <Slider
              label="Freq"
              value={b.freq ?? 1000}
              min={20}
              max={20000}
              reset={b.freq ?? 1000}
              log
              format={fmtHz}
              onChange={(v, final) => bridge.setEq(band, 'freq', Math.round(v), final)}
            />
          </div>
        );
      })}
    </div>
  );
}

export function Toasts({ s }: { s: AppState }) {
  return s.error ? <div class="toast">{s.error}</div> : s.notice ? <div class="toast notice">{s.notice}</div> : null;
}

export function ago(t: number): string {
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return 'zojuist';
  if (min < 60) return `${min} min geleden`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} uur geleden` : `${Math.round(h / 24)} dagen geleden`;
}
