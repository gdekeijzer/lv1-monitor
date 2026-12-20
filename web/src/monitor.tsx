/**
 * Monitor-app voor de artiest: eerst een groep kiezen, dan het volume (DP48/Aviom-stijl).
 * Geen beheer: dat zit in de admin (/admin).
 */
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Bridge, chKey, type AppState, type ChannelState, type GroupState } from './store.ts';
import { Slider, fmtDb, fmtPan } from './fader.tsx';
import { ConnLed, EqView, GROUP_COLOR, Scribble, Toasts, auxColor, channelColor, textOn, useBridge } from './mixer.tsx';
import { Strip } from './strip.tsx';
import './style.css';

// Oude engineer-link (#/engineer) wijst nu naar de admin.
if (location.hash.startsWith('#/engineer')) location.replace('/admin');

const bridge = new Bridge({ mode: 'monitor' });

/** Slot: faders vast tijdens het spelen. Bewaard op deze telefoon. */
function useLock(): [boolean, (v: boolean) => void] {
  const [v, set] = useState(() => localStorage.getItem('lv1.locked') === '1');
  return [v, (x) => {
    localStorage.setItem('lv1.locked', x ? '1' : '0');
    set(x);
  }];
}

function Monitor() {
  const s = useBridge(bridge);
  const [padLock, setPadLock] = useLock();
  const [asking, setAsking] = useState(false);
  const openRequest = s.requests.some((r) => !r.seen);
  const locked = !!s.device?.locked && s.role !== 'engineer';
  const aux = s.console?.auxes.find((a) => a.index === s.aux);
  const color = auxColor(s, s.aux);

  return (
    <div class="app monitor">
      <header class="topbar" style={{ '--mix': color }}>
        {s.aux !== undefined ? (
          <button
            class="mix-head"
            onClick={locked ? undefined : () => bridge.selectAux(undefined)}
            disabled={locked}
            title={locked ? 'Vastgezet op deze telefoon; de engineer kan wisselen' : 'Andere mix kiezen'}
          >
            <span class="mix-bar" style={{ background: color }} aria-hidden="true" />
            <span class="mix-meta">
              <span class="mix-sub">MIX {s.aux + 1}{locked ? ' · JOUW MIX' : ''}</span>
              <span class="mix-name">{aux?.name ?? `Aux ${s.aux + 1}`}</span>
            </span>
            {!locked && <span class="chev">▾</span>}
          </button>
        ) : (
          <span class="brand">LV1 Monitor</span>
        )}
        <span class="spacer" />
        {s.aux !== undefined && <WakeKey />}
        {s.aux !== undefined && s.device && (
          <button class={`icon-key${openRequest ? ' lit' : ''}`} onClick={() => setAsking(true)} aria-label="Verzoek aan de engineer" title="Verzoek aan de engineer">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 5h16v11H9l-5 4z" />
            </svg>
          </button>
        )}
        {s.aux !== undefined && (
          <button
            class="icon-key"
            onClick={() => bridge.undo()}
            disabled={padLock || s.undo.count === 0}
            aria-label={s.undo.label ? `Ongedaan maken: ${s.undo.label}` : 'Ongedaan maken'}
            title={s.undo.label ? `Ongedaan maken: ${s.undo.label}` : 'Niets om ongedaan te maken'}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
            </svg>
          </button>
        )}
        {location.protocol === 'http:' && s.httpsPort && (
          <a class="link-key" href="/setup" title="Als app op je beginscherm zetten">
            Installeren
          </a>
        )}
        <ConnLed s={s} />
      </header>
      <Toasts s={s} />
      {s.aux === undefined ? (
        <AuxPicker s={s} />
      ) : s.auxStatus !== 'ready' && s.channels.length === 0 ? (
        <div class="empty">Verbinden met de mix…</div>
      ) : (
        <Musician s={s} locked={padLock} setLocked={setPadLock} />
      )}
      {asking && <RequestSheet s={s} onClose={() => setAsking(false)} />}
    </div>
  );
}

function AuxPicker({ s }: { s: AppState }) {
  const auxes = s.console?.auxes ?? [];
  return (
    <main class="picker">
      <h1>Welke mix is van jou?</h1>
      {s.pinRequired && s.role !== 'engineer' && (
        <p class="hint">Je keuze wordt op deze telefoon vastgezet. Daarna kan alleen de engineer wisselen.</p>
      )}
      {auxes.length === 0 && <div class="empty">{s.conn === 'open' ? 'Wachten op de LV1…' : 'Verbinden met de bridge…'}</div>}
      {location.protocol === 'http:' && s.httpsPort && (
        <p class="hint install">
          Als app op je beginscherm zetten? <a href="/setup">Zo werkt het</a> (eenmalig een certificaat installeren).
        </p>
      )}
      <div class="grid">
        {auxes.map((a) => (
          <Scribble
            key={a.index}
            class="tile"
            name={a.name}
            sub={`Mix ${a.index + 1}`}
            color={a.color ?? auxColor(s, a.index)}
            onClick={() => bridge.selectAux(a.index)}
          />
        ))}
      </div>
    </main>
  );
}

/** Schermen: groepen naast elkaar, één groep open, alle kanalen, EQ. */
type View = { tab: 'groups' } | { tab: 'group'; id: string } | { tab: 'channels' } | { tab: 'eq' };
type Tab = 'groups' | 'channels' | 'eq';

function Musician({ s, locked, setLocked }: { s: AppState; locked: boolean; setLocked: (v: boolean) => void }) {
  const [view, setView] = useState<View>({ tab: 'groups' });
  const group = view.tab === 'group' ? s.groups.find((g) => g.id === view.id) : undefined;
  useEffect(() => {
    // Groep verwijderd terwijl hij open stond.
    if (view.tab === 'group' && !group) setView({ tab: 'groups' });
  }, [view, group]);
  const tab: Tab = view.tab === 'group' ? 'groups' : view.tab;

  return (
    <main class="musician">
      <section class="detail">
        {locked && (
          <div class="lock-banner" role="status">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6 11h12v10H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
            </svg>
            <span>
              <b>Vergrendeld</b> · houd SLOT 1 s vast om te ontgrendelen
            </span>
          </div>
        )}
        {view.tab === 'groups' && <GroupsView s={s} locked={locked} open={(id) => setView({ tab: 'group', id })} />}
        {group && <GroupStrips s={s} g={group} locked={locked} onBack={() => setView({ tab: 'groups' })} />}
        {view.tab === 'channels' && <AllStrips s={s} locked={locked} />}
        {view.tab === 'eq' && (
          <div class={`eq-wrap${locked ? ' locked' : ''}`} aria-disabled={locked}>
            <EqView bridge={bridge} s={s} />
          </div>
        )}
      </section>
      <TabBar tab={tab} onTab={(t) => setView({ tab: t })} locked={locked} setLocked={setLocked} />
    </main>
  );
}

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'groups', label: 'Groepen', icon: 'M6 3v18M12 3v18M18 3v18M4 15h4M10 8h4M16 12h4' },
  { id: 'channels', label: 'Kanalen', icon: 'M4 6h16M4 12h16M4 18h16' },
  { id: 'eq', label: 'EQ', icon: 'M2 14c3 0 3-6 6-6s3 9 6 9 3-6 6-6 2 2 2 2' },
];

/** Tabbalk onderin; liggend staat hij als kolom aan de zijkant. */
const LOCK_ICON = 'M6 11h12v10H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3';
const UNLOCK_ICON = 'M6 11h12v10H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2';
const UNLOCK_HOLD_MS = 1000;

function TabBar({ tab, onTab, locked, setLocked }: { tab: Tab; onTab: (t: Tab) => void; locked: boolean; setLocked: (v: boolean) => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const cancel = () => {
    clearTimeout(timer.current);
    setHolding(false);
  };
  return (
    <nav class="tabbar" aria-label="Weergave">
      {TABS.map((t) => (
        <button key={t.id} class={`mtab${t.id === tab ? ' on' : ''}`} aria-current={t.id === tab ? 'page' : undefined} onClick={() => onTab(t.id)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d={t.icon} />
          </svg>
          <span>{t.label}</span>
        </button>
      ))}
      <button
        class={`mtab lock-tab${locked ? ' on locked' : ''}${holding ? ' holding' : ''}`}
        aria-pressed={locked}
        aria-label={locked ? 'Vergrendeld; houd 1 seconde vast om te ontgrendelen' : 'Vergrendelen'}
        onClick={() => !locked && setLocked(true)}
        onPointerDown={() => {
          if (!locked) return;
          setHolding(true);
          timer.current = setTimeout(() => {
            setHolding(false);
            setLocked(false);
          }, UNLOCK_HOLD_MS);
        }}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onKeyDown={(e) => {
          // Toetsenbord: Enter/spatie 1 s vasthouden kan niet goed; dubbel bevestigen.
          if (locked && (e.key === 'Enter' || e.key === ' ') && confirm('Ontgrendelen?')) setLocked(false);
        }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d={locked ? LOCK_ICON : UNLOCK_ICON} />
        </svg>
        <span>Slot</span>
      </button>
    </nav>
  );
}

/** Groepen naast elkaar als faders, de master vast rechts. */
function GroupsView({ s, open, locked }: { s: AppState; open: (id: string) => void; locked: boolean }) {
  const compact = useCompact();
  const [pick, setPick] = useState<string>();
  const me = s.device?.pinned ? s.channels.find((c) => chKey(c) === chKey(s.device!.pinned!)) : undefined;
  return (
    <div class="strip-view">
      {s.groups.length > 0 && <p class="view-hint">Tik op een groepsnaam voor de losse kanalen</p>}
      <div class="groups-row">
        <div class="strip-scroll">
          {me && (
            <>
              <ChannelStrip s={s} c={me} compact={compact} locked={locked} me picked={pick === chKey(me)} onPick={() => setPick(pick === chKey(me) ? undefined : chKey(me))} />
              <span class="strip-divider" aria-hidden="true" />
            </>
          )}
          {s.groups.map((g) => (
            <Strip
              key={g.id}
              kind="group"
              tag={g.members.length === 1 ? '1 KANAAL' : `${g.members.length} KANALEN`}
              name={g.name}
              color={g.color ?? GROUP_COLOR}
              value={g.position}
              off={g.off}
              compact={compact}
              disabled={locked}
              onName={() => open(g.id)}
              nameTitle="kanalen tonen"
              onChange={(db, final) => bridge.setGroup(g.id, db, final)}
              button={groupOnKey(g)}
              button2={{ label: '', tone: 'open', title: `Kanalen van ${g.name}`, onPress: () => open(g.id) }}
            />
          ))}
          {s.groups.length === 0 && (
            <div class="empty">
              Deze mix heeft nog geen groepen. De engineer maakt ze; tot die tijd regel je per kanaal onder <b>Kanalen</b>.
            </div>
          )}
        </div>
        <span class="strip-divider" aria-hidden="true" />
        <div class="master-fixed">
          <MasterStrip s={s} locked={locked} />
        </div>
      </div>
      <FineSheet s={s} k={pick} onClose={() => setPick(undefined)} />
    </div>
  );
}

/** ON-toets van een groep: alles uit, en weer aan wat eerst aan stond (de bridge onthoudt dat). */
function groupOnKey(g: GroupState) {
  return {
    label: 'ON',
    tone: 'on' as const,
    lit: !g.off,
    title: g.off ? `${g.name} weer aan` : `Hele groep ${g.name} uit`,
    onPress: () => bridge.setGroupOn(g.id, !!g.off),
  };
}
/** Lage schermen (telefoon liggend): kortere faders. */
function useCompact(): boolean {
  const q = '(max-height: 560px)';
  const [c, set] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => set(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return c;
}

/** Kleur van de (eerste) groep waar een kanaal in zit. */
function homeColor(s: AppState, c: ChannelState): string | undefined {
  const g = s.groups.find((x) => x.members.some((m) => chKey(m) === chKey(c)));
  return g ? (g.color ?? GROUP_COLOR) : undefined;
}

const chTag = (c: ChannelState) => (c.type === 1 ? `GRP ${c.index + 1}` : c.type === 2 ? `FX ${c.index + 1}` : `CH ${c.index + 1}`);

function ChannelStrip({ s, c, compact, picked, onPick, locked, me }: { s: AppState; c: ChannelState; compact: boolean; picked: boolean; onPick: () => void; locked: boolean; me?: boolean }) {
  const color = channelColor(s, c);
  return (
    <Strip
      kind={me ? 'me' : 'channel'}
      tag={me ? `IK · ${chTag(c)}` : chTag(c)}
      name={c.name}
      color={color}
      stripe={homeColor(s, c)}
      value={c.gain}
      off={!c.on}
      selected={picked}
      compact={compact}
      disabled={locked}
      onName={locked ? undefined : onPick}
      nameTitle="fijn regelen en pan"
      onChange={(db, final) => bridge.setGain(c, db, final)}
      button={{ label: 'ON', tone: 'on', lit: c.on, title: c.on ? 'Kanaal uit' : 'Kanaal aan', onPress: () => bridge.setOn(c, !c.on) }}
    />
  );
}

/** Fijn regelen: tik op een kanaalnaam. Stappen in dB, pan, ON en terug naar de stand van toen je opende. */
function FineSheet({ s, k, onClose }: { s: AppState; k: string | undefined; onClose: () => void }) {
  const c = s.channels.find((x) => chKey(x) === k);
  const opened = useRef<{ k?: string; gain?: number }>({});
  if (c && opened.current.k !== k) opened.current = { k, gain: c.gain };
  useEffect(() => {
    if (!c) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [!!c]);
  if (!c) return null;
  const color = channelColor(s, c);
  const home = s.groups.find((g) => g.members.some((m) => chKey(m) === chKey(c)));
  const auxName = s.console?.auxes.find((a) => a.index === s.aux)?.name ?? '';
  const step = (d: number) => {
    const base = c.gain <= -144 ? -60 : c.gain;
    bridge.setGain(c, Math.max(-144, Math.min(10, Math.round((base + d) * 10) / 10)), true);
  };
  const before = opened.current.gain;
  const isMe = !!s.device?.pinned && chKey(s.device.pinned) === chKey(c);
  return (
    <div class="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section class="sheet" role="dialog" aria-label={`${c.name} fijn regelen`}>
        <span class="sheet-grip" aria-hidden="true" />
        <div class="sheet-head">
          <span class="scribble sheet-chip" style={{ '--scribble': color, '--scribble-text': textOn(color) }}>
            <span class="ustrip-tag">{c.type === 1 ? `GRP ${c.index + 1}` : c.type === 2 ? `FX ${c.index + 1}` : `CH ${c.index + 1}`}</span>
            <span class="ustrip-name">{c.name}</span>
          </span>
          <span class="sheet-title">
            <b>{c.name}</b>
            <span>{home ? `in ${home.name} · ` : ''}mix {auxName}</span>
          </span>
          <button class="sheet-close" onClick={onClose} aria-label="Sluiten">
            ×
          </button>
        </div>
        <div class="sheet-row">
          <div class="sheet-lcd" aria-live="polite">
            {c.on ? fmtDb(c.gain) : 'uit'}
            {c.on && <small>dB</small>}
          </div>
          <button class={`key on-key sheet-on${c.on ? ' lit' : ''}`} aria-pressed={c.on} onClick={() => bridge.setOn(c, !c.on)}>
            ON
          </button>
        </div>
        <div class="sheet-steps">
          {[-1, -0.5, 0.5, 1].map((d) => (
            <button key={d} class="key sheet-step" onClick={() => step(d)} aria-label={`${d > 0 ? 'plus' : 'min'} ${Math.abs(d)} dB`}>
              {d > 0 ? '+' : '−'}
              {String(Math.abs(d)).replace('.', ',')}
            </button>
          ))}
        </div>
        <Slider label="Pan" value={c.pan} min={-45} max={45} reset={0} centered format={fmtPan} onChange={(v, final) => bridge.setPan(c, Math.round(v * 10) / 10, final)} />
        {s.device && (
          <button class={`key sheet-me${isMe ? ' lit' : ''}`} aria-pressed={isMe} onClick={() => bridge.pinChannel(isMe ? null : c)}>
            {isMe ? 'Dit is mijn kanaal (IK) · loslaten' : 'Dit is mijn kanaal (IK)'}
          </button>
        )}
        <div class="sheet-actions">
          <button class="key sheet-act" disabled={before === undefined || Math.abs(before - c.gain) < 0.05} onClick={() => before !== undefined && bridge.setGain(c, before, true)}>
            Terug naar {before === undefined ? '–' : fmtDb(before)}
          </button>
          <button class="key sheet-act" disabled={Math.abs(c.gain) < 0.05} onClick={() => bridge.setGain(c, 0, true)}>
            Zet op 0 dB
          </button>
        </div>
      </section>
    </div>
  );
}

/** Groep open: de groepsfader en ernaast de losse kanalen van die groep. */
function GroupStrips({ s, g, onBack, locked }: { s: AppState; g: GroupState; onBack: () => void; locked: boolean }) {
  const compact = useCompact();
  const [pick, setPick] = useState<string>();
  const byKey = useMemo(() => new Map(s.channels.map((c) => [chKey(c), c])), [s.channels]);
  const members = g.members.map((m) => byKey.get(chKey(m))).filter((c): c is ChannelState => !!c);
  const color = g.color ?? GROUP_COLOR;
  return (
    <div class="strip-view">
      <div class="view-head">
        <button class="back" onClick={onBack}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
            <path d="M15 5 8 12l7 7" />
          </svg>
          Groepen
        </button>
        <span class="view-title">
          <span class="view-swatch" style={{ background: color }} />
          {g.name}
        </span>
        <span class="view-sub">{members.length === 1 ? '1 kanaal' : `${members.length} kanalen`}</span>
      </div>
      <div class="strip-scroll">
        <Strip kind="group" tag="GROEP" name={g.name} color={color} value={g.position} off={g.off} compact={compact} selected disabled={locked} onChange={(db, final) => bridge.setGroup(g.id, db, final)} button={groupOnKey(g)} />
        <span class="strip-divider" aria-hidden="true" />
        {members.map((c) => (
          <ChannelStrip key={chKey(c)} s={s} c={c} compact={compact} locked={locked} picked={pick === chKey(c)} onPick={() => setPick(pick === chKey(c) ? undefined : chKey(c))} />
        ))}
        {members.length === 0 && <div class="empty">Deze groep heeft nog geen kanalen.</div>}
      </div>
      <FineSheet s={s} k={pick} onClose={() => setPick(undefined)} />
    </div>
  );
}

/** Alleen kanalen die aan staan (standaard aan; bewaard op deze telefoon). */
function useOnlyOn(): [boolean, (v: boolean) => void] {
  const [v, set] = useState(() => localStorage.getItem('lv1.onlyOn') !== '0');
  return [v, (x) => {
    localStorage.setItem('lv1.onlyOn', x ? '1' : '0');
    set(x);
  }];
}

/** Alle kanalen, met Alleen ON en een filter per groep. */
function AllStrips({ s, locked }: { s: AppState; locked: boolean }) {
  const compact = useCompact();
  const [onlyOn, setOnlyOn] = useOnlyOn();
  const [filter, setFilter] = useState<string>('all'); // 'all' | 'loose' | groep-id
  const [pick, setPick] = useState<string>();
  const grouped = useMemo(() => new Set(s.groups.flatMap((g) => g.members.map(chKey))), [s.groups]);
  const g = s.groups.find((x) => x.id === filter);
  const inFilter = (c: ChannelState) =>
    filter === 'all' ? true : filter === 'loose' ? !grouped.has(chKey(c)) : !!g?.members.some((m) => chKey(m) === chKey(c));
  const base = s.channels.filter(inFilter);
  const shown = base.filter((c) => !onlyOn || c.on);
  const hidden = base.length - shown.length;
  return (
    <div class="strip-view">
      <div class="view-head">
        <span class="view-title">
          Kanalen <span class="view-sub">{shown.length} van {s.channels.length}</span>
        </span>
        <button class={`toggle-chip${onlyOn ? ' on' : ''}`} aria-pressed={onlyOn} onClick={() => setOnlyOn(!onlyOn)} title="Kanalen die uit staan verbergen">
          <span class="chip-led" aria-hidden="true" />
          Alleen ON
        </button>
      </div>
      {s.groups.length > 0 && (
        <div class="chips" role="group" aria-label="Filter op groep">
          {[{ id: 'all', name: 'Alle', color: '#e7e9ee' }, ...s.groups.map((x) => ({ id: x.id, name: x.name, color: x.color ?? GROUP_COLOR })), { id: 'loose', name: 'Los', color: '#6b6e74' }].map((c) => (
            <button key={c.id} class={`chip${filter === c.id ? ' on' : ''}`} aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
              <span class="chip-dot" style={{ background: c.color }} />
              {c.name}
            </button>
          ))}
        </div>
      )}
      <div class="strip-scroll">
        {shown.map((c) => (
          <ChannelStrip key={chKey(c)} s={s} c={c} compact={compact} locked={locked} picked={pick === chKey(c)} onPick={() => setPick(pick === chKey(c) ? undefined : chKey(c))} />
        ))}
        {shown.length === 0 && (
          <div class="empty">
            {base.length === 0 ? 'Geen kanalen in deze keuze.' : hidden === 1 ? 'Dit kanaal staat uit.' : `Alle ${hidden} kanalen hier staan uit.`}
            {hidden > 0 && (
              <button class="link" onClick={() => setOnlyOn(false)}>
                Toon ze
              </button>
            )}
          </div>
        )}
      </div>
      <FineSheet s={s} k={pick} onClose={() => setPick(undefined)} />
      {onlyOn && hidden > 0 && <p class="view-hint bottom">{hidden === 1 ? '1 kanaal staat uit en is verborgen' : `${hidden} kanalen staan uit en zijn verborgen`}</p>}
    </div>
  );
}

function MasterStrip({ s, locked }: { s: AppState; locked: boolean }) {
  const compact = useCompact();
  const color = auxColor(s, s.aux);
  const name = s.console?.auxes.find((a) => a.index === s.aux)?.name ?? 'Master';
  return (
    <Strip
      kind="master"
      tag="MIX"
      name={name}
      color={color}
      value={s.master.gain ?? -144}
      compact={compact}
      disabled={locked}
      onChange={(db, final) => bridge.setMaster(db, final)}
      button={{ label: 'MUTE', tone: 'mute', lit: !!s.master.muted, onPress: () => bridge.setMute(!s.master.muted) }}
      button2={{ label: 'DIM', tone: 'dim', lit: s.dim, title: s.dim ? 'DIM uit: terug naar het oude niveau' : 'DIM: 20 dB zachter', onPress: () => bridge.setDim(!s.dim) }}
    />
  );
}

const REQUEST_PRESETS = ['Meer mij', 'Minder mij', 'Graag even langskomen', 'Het rondzingt', 'Alles te hard', 'Ik hoor niets'];

/** Verzoek aan de engineer: snelle keuzes of een eigen tekst. De engineer ziet het in de admin. */
function RequestSheet({ s, onClose }: { s: AppState; onClose: () => void }) {
  const [text, setText] = useState('');
  const mine = s.requests.at(-1);
  const send = (t: string) => {
    const v = t.trim();
    if (!v) return;
    bridge.requestEngineer(v);
    setText('');
  };
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, []);
  return (
    <div class="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section class="sheet" role="dialog" aria-label="Verzoek aan de engineer">
        <span class="sheet-grip" aria-hidden="true" />
        <div class="sheet-head">
          <span class="sheet-title">
            <b>Verzoek aan de engineer</b>
            <span>Komt binnen in de admin, met je naam en mix</span>
          </span>
          <button class="sheet-close" onClick={onClose} aria-label="Sluiten">
            ×
          </button>
        </div>
        {mine && (
          <p class={`request-status${mine.seen ? ' seen' : ''}`} role="status">
            {mine.seen ? 'Gezien door de engineer: ' : 'Verstuurd, nog niet gezien: '}
            <b>{mine.text}</b>
          </p>
        )}
        <div class="request-presets">
          {REQUEST_PRESETS.map((t) => (
            <button key={t} class="key sheet-act" onClick={() => send(t)}>
              {t}
            </button>
          ))}
        </div>
        <form
          class="request-form"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <input
            type="text"
            maxLength={80}
            placeholder="Eigen tekst, bijv. meer gitaar"
            value={text}
            onInput={(e) => setText((e.target as HTMLInputElement).value)}
            aria-label="Eigen verzoek"
          />
          <button class="key sheet-act" type="submit" disabled={!text.trim()}>
            Stuur
          </button>
        </form>
      </section>
    </div>
  );
}

/**
 * Scherm aan (Wake Lock). Werkt alleen via HTTPS; de browser laat de vergrendeling los als de
 * app naar de achtergrond gaat, dus bij terugkomen vragen we hem opnieuw.
 */
function WakeKey() {
  const supported = 'wakeLock' in navigator;
  const [want, setWant] = useState(() => localStorage.getItem('lv1.wake') === '1');
  const [held, setHeld] = useState(false);
  const [msg, setMsg] = useState<string>();
  useEffect(() => {
    if (!want || !supported || !isSecureContext) return;
    let lock: WakeLockSentinel | undefined;
    let gone = false;
    const take = async () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (gone) return void lock.release();
        setHeld(true);
        lock.addEventListener('release', () => setHeld(false));
      } catch {
        setHeld(false);
      }
    };
    void take();
    document.addEventListener('visibilitychange', take);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release();
      setHeld(false);
    };
  }, [want]);
  const toggle = () => {
    if (!isSecureContext || !supported) {
      setMsg(isSecureContext ? 'Deze browser kan het scherm niet aan houden.' : 'Scherm aan werkt alleen via de beveiligde verbinding (https). Zie /setup.');
      setTimeout(() => setMsg(undefined), 5000);
      return;
    }
    localStorage.setItem('lv1.wake', want ? '0' : '1');
    setWant(!want);
  };
  return (
    <>
      <button class={`icon-key${want && held ? ' lit' : ''}`} onClick={toggle} aria-pressed={want} aria-label="Scherm aan houden" title={want ? 'Scherm blijft aan (tik om uit te zetten)' : 'Scherm aan houden tijdens de show'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      </button>
      {msg && (
        <div class="toast-float" role="status">
          {msg} {!isSecureContext && <a href="/setup">Uitleg</a>}
        </div>
      )}
    </>
  );
}

render(<Monitor />, document.getElementById('root')!);

// Service worker alleen in de gebouwde app (niet in de Vite-devserver).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
