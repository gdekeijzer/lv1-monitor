import { useEffect, useMemo, useState } from 'preact/hooks';
import { Bridge, chKey, type AppState, type ChannelState, type GroupState } from './store.ts';
import { Fader, Meter, Slider, fmtDb, fmtHz, fmtPan } from './fader.tsx';

const bridge = new Bridge();

function useApp(): AppState {
  const [s, set] = useState(bridge.get());
  useEffect(() => {
    const off = bridge.subscribe(set);
    set(bridge.get()); // wat binnenkwam vóór het aanmelden
    return off;
  }, []);
  return s;
}

function useHash(): string {
  const [h, set] = useState(location.hash);
  useEffect(() => {
    const on = () => set(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return h;
}

const AUX_KEY = 'lv1monitor.aux';
function savedAux(): number | undefined {
  try {
    const v = localStorage.getItem(AUX_KEY);
    return v === null ? undefined : Number(v);
  } catch {
    return undefined;
  }
}
function saveAux(aux: number | undefined) {
  try {
    if (aux === undefined) localStorage.removeItem(AUX_KEY);
    else localStorage.setItem(AUX_KEY, String(aux));
  } catch {
    /* privémodus */
  }
}

export function App() {
  const s = useApp();
  const hash = useHash();
  const engineer = hash.startsWith('#/engineer');

  useEffect(() => {
    if (s.aux === undefined) {
      const a = savedAux();
      if (a !== undefined) bridge.selectAux(a);
    }
  }, []);

  const auxName = s.console?.auxes.find((a) => a.index === s.aux)?.name;
  const choose = (aux: number | undefined) => {
    saveAux(aux);
    bridge.selectAux(aux);
  };

  return (
    <div class="app">
      <header class="topbar">
        {s.aux !== undefined ? (
          <button class="aux-name" onClick={() => choose(undefined)} title="Andere mix kiezen">
            {auxName ?? `Aux ${s.aux + 1}`} <span class="chev">▾</span>
          </button>
        ) : (
          <span class="aux-name">LV1 Monitor</span>
        )}
        <span class="spacer" />
        <ConnDot s={s} />
        <a class="role" href={engineer ? '#/' : '#/engineer'}>
          {engineer ? 'Muzikant' : 'Engineer'}
        </a>
      </header>
      {s.error && <div class="toast">{s.error}</div>}
      {s.aux === undefined ? (
        <AuxPicker s={s} onPick={choose} />
      ) : s.auxStatus !== 'ready' && s.channels.length === 0 ? (
        <div class="empty">Verbinden met de mix…</div>
      ) : engineer && s.role !== 'engineer' ? (
        <PinForm />
      ) : engineer ? (
        <Engineer s={s} />
      ) : (
        <Musician s={s} />
      )}
    </div>
  );
}

function ConnDot({ s }: { s: AppState }) {
  const ok = s.conn === 'open' && s.console?.status === 'ready' && (s.aux === undefined || s.auxStatus === 'ready');
  const text =
    s.conn !== 'open' ? 'Geen verbinding met de bridge' : s.console?.status !== 'ready' ? 'Bridge zoekt de LV1' : ok ? 'Verbonden' : 'Mix laden';
  return <span class={`dot ${ok ? 'ok' : 'warn'}`} title={text} aria-label={text} />;
}

function AuxPicker({ s, onPick }: { s: AppState; onPick: (aux: number) => void }) {
  const auxes = s.console?.auxes ?? [];
  return (
    <main class="picker">
      <h1>Welke mix is van jou?</h1>
      {auxes.length === 0 && <div class="empty">{s.conn === 'open' ? 'Wachten op de LV1…' : 'Verbinden met de bridge…'}</div>}
      <div class="grid">
        {auxes.map((a) => (
          <button key={a.index} class="tile" onClick={() => onPick(a.index)}>
            <span class="tile-num">{a.index + 1}</span>
            {a.name}
          </button>
        ))}
      </div>
    </main>
  );
}

// ------------------------------------------------------------------- muzikant

type Sel = { kind: 'group'; id: string } | { kind: 'channels' } | { kind: 'master' } | { kind: 'eq' };

function Musician({ s }: { s: AppState }) {
  const [sel, setSel] = useState<Sel>(() => (s.groups[0] ? { kind: 'group', id: s.groups[0].id } : { kind: 'channels' }));
  const group = sel.kind === 'group' ? s.groups.find((g) => g.id === sel.id) : undefined;
  useEffect(() => {
    // Groep verwijderd, of groepen kwamen pas na het eerste beeld binnen.
    if (sel.kind === 'group' && !group) setSel(s.groups[0] ? { kind: 'group', id: s.groups[0].id } : { kind: 'channels' });
  }, [s.groups, sel, group]);

  return (
    <main class="musician">
      <nav class="groups">
        {s.groups.map((g) => (
          <button
            key={g.id}
            class={`tile${sel.kind === 'group' && sel.id === g.id ? ' selected' : ''}`}
            onClick={() => setSel({ kind: 'group', id: g.id })}
          >
            {g.name}
            <span class="tile-sub">{fmtDb(g.position)}</span>
          </button>
        ))}
        <button class={`tile alt${sel.kind === 'channels' ? ' selected' : ''}`} onClick={() => setSel({ kind: 'channels' })}>
          Kanalen
        </button>
        <button class={`tile alt${sel.kind === 'master' ? ' selected' : ''}${s.master.muted ? ' muted' : ''}`} onClick={() => setSel({ kind: 'master' })}>
          Master
          <span class="tile-sub">{s.master.muted ? 'MUTE' : fmtDb(s.master.gain)}</span>
        </button>
        <button class={`tile alt${sel.kind === 'eq' ? ' selected' : ''}`} onClick={() => setSel({ kind: 'eq' })}>
          EQ
        </button>
      </nav>
      <section class="detail">
        {group && <GroupView g={group} channels={s.channels} />}
        {sel.kind === 'channels' && <ChannelsView channels={s.channels} />}
        {sel.kind === 'master' && <MasterView s={s} />}
        {sel.kind === 'eq' && <EqView s={s} />}
      </section>
    </main>
  );
}

function GroupView({ g, channels }: { g: GroupState; channels: ChannelState[] }) {
  const byKey = useMemo(() => new Map(channels.map((c) => [chKey(c), c])), [channels]);
  const members = g.members.map((m) => byKey.get(chKey(m))).filter((c): c is ChannelState => !!c);
  return (
    <div class="group-view">
      <ul class="members">
        {members.map((c) => (
          <li key={chKey(c)} class={c.on ? '' : 'off'}>
            <span class="m-name">{c.name}</span>
            <Meter value={c.gain} />
            <span class="m-db">{fmtDb(c.gain)}</span>
          </li>
        ))}
        {members.length === 0 && <li class="empty">Deze groep heeft nog geen kanalen.</li>}
      </ul>
      <Fader size="large" value={g.position} label={g.name} onChange={(db, final) => bridge.setGroup(g.id, db, final)} />
    </div>
  );
}

function ChannelsView({ channels }: { channels: ChannelState[] }) {
  const [all, setAll] = useState(false);
  const [selKey, setSelKey] = useState<string>();
  const shown = channels.filter((c) => all || c.on);
  const sel = channels.find((c) => chKey(c) === selKey);
  return (
    <div class="channels-view">
      <div class="strip">
        {shown.map((c) => (
          <div key={chKey(c)} class={`strip-ch${c.on ? '' : ' off'}${chKey(c) === selKey ? ' picked' : ''}`}>
            <Fader value={c.gain} onChange={(db, final) => bridge.setGain(c, db, final)} />
            <button class="ch-name" onClick={() => setSelKey(chKey(c) === selKey ? undefined : chKey(c))} title="Pan instellen">
              {c.name}
              <span class="ch-pan">{fmtPan(c.pan)}</span>
            </button>
            <button class={`onoff${c.on ? ' on' : ''}`} onClick={() => bridge.setOn(c, !c.on)}>
              {c.on ? 'aan' : 'uit'}
            </button>
          </div>
        ))}
      </div>
      {sel && (
        <div class="pan-bar">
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
        </div>
      )}
      <label class="show-all">
        <input type="checkbox" checked={all} onChange={(e) => setAll((e.target as HTMLInputElement).checked)} /> ook kanalen die uit staan
      </label>
    </div>
  );
}

function MasterView({ s }: { s: AppState }) {
  return (
    <div class="master-view">
      <Fader size="large" value={s.master.gain ?? -144} label="Master" onChange={(db, final) => bridge.setMaster(db, final)} />
      <button class={`mute${s.master.muted ? ' on' : ''}`} onClick={() => bridge.setMute(!s.master.muted)}>
        {s.master.muted ? 'Gemute' : 'Mute'}
      </button>
    </div>
  );
}

function EqView({ s }: { s: AppState }) {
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

// ------------------------------------------------------------------- engineer

function PinForm() {
  const [pin, setPin] = useState('');
  return (
    <main class="engineer">
      <h2>Engineer</h2>
      <p class="hint">Groepen beheren kan alleen met de pincode van de bridge.</p>
      <form
        class="pin-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (pin) bridge.login(pin);
        }}
      >
        <input
          class="name-input"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          placeholder="Pincode"
          value={pin}
          onInput={(e) => setPin((e.target as HTMLInputElement).value)}
        />
        <button class="primary" type="submit" disabled={!pin}>
          Inloggen
        </button>
      </form>
    </main>
  );
}

const TYPE_NAMES: Record<number, string> = { 0: 'Ingangen', 1: 'Groepsbussen', 2: 'FX-returns' };

function Engineer({ s }: { s: AppState }) {
  const [editing, setEditing] = useState<{ id?: string; name: string; members: Set<string> } | null>(null);
  const byType = useMemo(() => {
    const m = new Map<number, ChannelState[]>();
    for (const c of s.channels) m.set(c.type, [...(m.get(c.type) ?? []), c]);
    return m;
  }, [s.channels]);

  const save = () => {
    if (!editing || !editing.name.trim()) return;
    const members = s.channels.filter((c) => editing.members.has(chKey(c))).map((c) => ({ type: c.type, index: c.index }));
    bridge.defineGroup({ id: editing.id, name: editing.name.trim(), members });
    setEditing(null);
  };

  if (editing)
    return (
      <main class="engineer">
        <h2>{editing.id ? 'Groep bewerken' : 'Nieuwe groep'}</h2>
        <input
          class="name-input"
          placeholder="Naam, bijv. Drums"
          value={editing.name}
          onInput={(e) => setEditing({ ...editing, name: (e.target as HTMLInputElement).value })}
        />
        {[...byType].map(([type, chs]) => (
          <fieldset key={type}>
            <legend>{TYPE_NAMES[type] ?? `Type ${type}`}</legend>
            <div class="checks">
              {chs.map((c) => {
                const k = chKey(c);
                const on = editing.members.has(k);
                return (
                  <label key={k} class={`check${on ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        const m = new Set(editing.members);
                        if (on) m.delete(k);
                        else m.add(k);
                        setEditing({ ...editing, members: m });
                      }}
                    />
                    {c.name}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
        <div class="actions">
          <button class="primary" disabled={!editing.name.trim()} onClick={save}>
            Bewaren
          </button>
          <button onClick={() => setEditing(null)}>Annuleren</button>
          {editing.id && (
            <button
              class="danger"
              onClick={() => {
                if (confirm(`Groep "${editing.name}" verwijderen?`)) {
                  bridge.deleteGroup(editing.id!);
                  setEditing(null);
                }
              }}
            >
              Verwijderen
            </button>
          )}
        </div>
      </main>
    );

  return (
    <main class="engineer">
      <h2>Groepen voor deze mix</h2>
      <ul class="group-list">
        {s.groups.map((g) => (
          <li key={g.id}>
            <button onClick={() => setEditing({ id: g.id, name: g.name, members: new Set(g.members.map(chKey)) })}>
              <strong>{g.name}</strong>
              <span>{g.members.length} kanalen</span>
            </button>
          </li>
        ))}
        {s.groups.length === 0 && <li class="empty">Nog geen groepen. Muzikanten zien dan alleen losse kanalen.</li>}
      </ul>
      <div class="actions">
        <button class="primary" onClick={() => setEditing({ name: '', members: new Set() })}>
          + Nieuwe groep
        </button>
        {s.pinRequired && <button onClick={() => bridge.logout()}>Uitloggen</button>}
      </div>
    </main>
  );
}
