/**
 * Admin voor de engineer: mixen als knoppen bovenin, per mix de strips, groepen bewerken,
 * shows, profielen, telefoons en de bridge-status met live log. Draait in de desktop-app en
 * in de browser op /admin, altijd achter de pincode van de bridge.
 */
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import { Bridge, chKey, type AppState, type ChannelState, type DeviceInfo, type GroupState, type LogEntry, type ProfileInfo, type ShowInfo } from './store.ts';
import { Fader, fmtDb } from './fader.tsx';
import {
  ChannelStrips,
  ConnLed,
  EqView,
  GROUP_COLOR,
  MasterStrip,
  Scribble,
  Swatches,
  Toasts,
  ago,
  auxColor,
  channelColor,
  textOn,
  typeName,
  useBridge,
} from './mixer.tsx';
import './style.css';

const bridge = new Bridge({ mode: 'admin' });
/** In de desktop-app (Electron) is er een weg terug naar het startscherm. */
const desktop = (window as { lv1desktop?: { isDesktop: true; home: () => void } }).lv1desktop;
/** Groep die het groepen-tabblad moet openen (tik op een groepsnaam in de mix). */
let openGroupId: string | undefined;

type Tab = 'mix' | 'groups' | 'shows' | 'profiles' | 'devices' | 'bridge';
const TABS: { id: Tab; label: string }[] = [
  { id: 'mix', label: 'Mix' },
  { id: 'groups', label: 'Groepen' },
  { id: 'shows', label: 'Shows' },
  { id: 'profiles', label: 'Profielen' },
  { id: 'devices', label: 'Telefoons' },
  { id: 'bridge', label: 'Bridge' },
];

function useTab(): [Tab, (t: Tab) => void] {
  const read = () => {
    const t = location.hash.replace(/^#\/?/, '') as Tab;
    return TABS.some((x) => x.id === t) ? t : 'mix';
  };
  const [t, set] = useState(read);
  useEffect(() => {
    const on = () => set(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return [t, (x: Tab) => (location.hash = `#/${x}`)];
}

function Admin() {
  const s = useBridge(bridge);
  const [tab, setTab] = useTab();
  useEffect(() => {
    bridge.watchEngineer(true);
    bridge.watchBridge();
  }, []);

  if (s.conn === 'open' && s.role !== 'engineer') return <PinForm s={s} />;

  const show = s.shows?.list.find((x) => x.id === s.shows?.active);
  const auxes = s.console?.auxes ?? [];
  // Eerste keer: eerste mix kiezen, zodat er meteen iets te zien is.
  if (s.aux === undefined && auxes[0] && s.role === 'engineer') queueMicrotask(() => bridge.selectAux(auxes[0]!.index));

  return (
    <div class="app admin">
      <header class="topbar">
        <span class="brand">
          LV1 Monitor <span class="brand-sub">Admin</span>
        </span>
        {s.bridgeStatus && <span class="topbar-info">{s.bridgeStatus.name}</span>}
        <button class="topbar-show" onClick={() => setTab('shows')} title="Shows">
          <span class="show-label">Show</span> {show ? show.name : '—'}
          {show && s.shows?.dirty && <span class="badge">gewijzigd</span>}
        </button>
        <span class="spacer" />
        {s.legacyBridge ? (
          <span class="warning-chip" title="Herstart de bridge met de nieuwe code">oude bridge</span>
        ) : (
          !s.pinRequired && (
            <span class="warning-chip" title="Iedereen op het netwerk kan beheren. Start de bridge met een pincode.">
              geen pincode
            </span>
          )
        )}
        <ConnLed s={s} />
        {desktop && (
          <button class="link-key" onClick={() => desktop.home()} title="Terug naar het startscherm van de app">
            Startscherm
          </button>
        )}
        {s.pinRequired && (
          <button class="link-key" onClick={() => bridge.logout()}>
            Uitloggen
          </button>
        )}
      </header>
      <MixBar s={s} />
      <nav class="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} class={`tab${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      <Toasts s={s} />
      <Requests s={s} />
      <div class="admin-body">
        {tab === 'mix' && <MixTab s={s} onEditGroup={(id) => ((openGroupId = id), setTab('groups'))} />}
        {tab === 'groups' && <GroupsTab s={s} />}
        {tab === 'shows' && <Shows s={s} />}
        {tab === 'profiles' && <Profiles s={s} />}
        {tab === 'devices' && <Devices s={s} />}
        {tab === 'bridge' && <BridgeTab s={s} />}
      </div>
    </div>
  );
}

/** Verzoeken van muzikanten ("meer gitaar, graag"). Afvinken laat de telefoon zien dat het gezien is. */
function Requests({ s }: { s: AppState }) {
  if (!s.requests.length) return null;
  return (
    <section class="requests" aria-label="Verzoeken van muzikanten" aria-live="polite">
      {s.requests.map((r) => (
        <div class="request" key={r.id}>
          <span class="request-from">
            <b>{r.deviceName}</b>
            {r.auxName ? ` · ${r.auxName}` : ''}
            <small>{new Date(r.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}</small>
          </span>
          <span class="request-text">{r.text}</span>
          {r.aux !== null && r.aux !== s.aux && (
            <button class="btn" onClick={() => bridge.selectAux(r.aux!)}>
              Naar mix
            </button>
          )}
          <button class="btn primary" onClick={() => bridge.ackRequest(r.id)}>
            Gezien
          </button>
        </div>
      ))}
    </section>
  );
}

function PinForm({ s }: { s: AppState }) {
  const [pin, setPin] = useState('');
  return (
    <div class="app admin">
      <header class="topbar">
        <span class="brand">
          LV1 Monitor <span class="brand-sub">Admin</span>
        </span>
        <span class="spacer" />
        <ConnLed s={s} />
      </header>
      <Toasts s={s} />
      <main class="pin-page">
        <h1>Engineer</h1>
        <p class="hint">Voer de pincode van de bridge in.</p>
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
            autoFocus
            value={pin}
            onInput={(e) => setPin((e.target as HTMLInputElement).value)}
          />
          <button class="primary" type="submit" disabled={!pin}>
            Inloggen
          </button>
        </form>
      </main>
    </div>
  );
}

// ------------------------------------------------------------------- mixbalk

function MixBar({ s }: { s: AppState }) {
  const [editing, setEditing] = useState<number>();
  const auxes = s.console?.auxes ?? [];
  const phones = useMemo(() => {
    const m = new Map<number, { total: number; online: number }>();
    for (const d of s.devices ?? []) {
      if (d.aux === null) continue;
      const e = m.get(d.aux) ?? { total: 0, online: 0 };
      e.total++;
      if (d.online) e.online++;
      m.set(d.aux, e);
    }
    return m;
  }, [s.devices]);

  return (
    <div class="mixbar-wrap">
      <nav class="mixbar" aria-label="Monitormixen">
        {auxes.map((a) => {
          const color = a.color ?? auxColor(s, a.index);
          const p = phones.get(a.index);
          const on = a.index === s.aux;
          return (
            <button
              key={a.index}
              class={`mix-key${on ? ' on' : ''}`}
              style={{ '--mix': color, '--mix-text': textOn(color) }}
              onClick={() => (on ? setEditing(editing === a.index ? undefined : a.index) : bridge.selectAux(a.index))}
              onDblClick={() => setEditing(a.index)}
              title={on ? 'Naam en kleur wijzigen' : `Naar ${a.name}`}
            >
              <span class="mix-key-num">{a.index + 1}</span>
              <span class="mix-key-name">{a.name}</span>
              {p && (
                <span class={`mix-key-phone${p.online ? ' online' : ''}`} title={`${p.online} van ${p.total} telefoons verbonden`}>
                  {p.online}/{p.total}
                </span>
              )}
            </button>
          );
        })}
        {auxes.length === 0 && <span class="empty">{s.conn === 'open' ? 'Wachten op de LV1…' : 'Verbinden met de bridge…'}</span>}
      </nav>
      {editing !== undefined && <MixSettings s={s} aux={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

function MixSettings({ s, aux, onClose }: { s: AppState; aux: number; onClose: () => void }) {
  const a = s.console?.auxes.find((x) => x.index === aux);
  const [name, setName] = useState(a?.name ?? '');
  useEffect(() => setName(a?.name ?? ''), [aux]);
  if (!a) return null;
  const save = () => {
    const n = name.trim();
    bridge.setAuxLabel(aux, { name: !n || n === a.consoleName ? null : n });
  };
  return (
    <div class="popover mix-settings">
      <div class="popover-head">
        <strong>Mix {aux + 1}</strong>
        <span class="hint">Op de console: {a.consoleName}</span>
        <button class="close" onClick={onClose} aria-label="Sluiten">
          ×
        </button>
      </div>
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          save();
          onClose();
        }}
      >
        <input class="name-input" value={name} placeholder={a.consoleName} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <button class="primary" type="submit">
          Bewaren
        </button>
        {a.name !== a.consoleName && (
          <button type="button" onClick={() => (bridge.setAuxLabel(aux, { name: null }), onClose())}>
            Naam van de console
          </button>
        )}
      </form>
      <Swatches value={a.color} allowReset onPick={(c) => bridge.setAuxLabel(aux, { color: c })} />
      <p class="hint">
        De naam geldt in de apps; de console houdt haar eigen naam. (Hernoemen op de console zelf wordt nog onderzocht.)
      </p>
    </div>
  );
}

// ------------------------------------------------------------------- mix

function MixTab({ s, onEditGroup }: { s: AppState; onEditGroup: (id: string) => void }) {
  const [eq, setEq] = useState(false);
  if (s.aux === undefined) return <div class="empty">Kies een mix.</div>;
  if (s.auxStatus !== 'ready' && s.channels.length === 0) return <div class="empty">Verbinden met de mix…</div>;
  return (
    <div class="console">
      <div class="console-channels">
        <ChannelStrips bridge={bridge} s={s} editColors sections />
      </div>
      <aside class="console-right">
        <div class="strip-block">
          <div class="strip-block-head">Groepen in de app</div>
          <div class="strip-row">
            {s.groups.map((g) => (
              <GroupStrip key={g.id} g={g} onEdit={() => onEditGroup(g.id)} />
            ))}
            {s.groups.length === 0 && <div class="empty small">Nog geen groepen</div>}
          </div>
        </div>
        <div class="strip-block">
          <div class="strip-block-head">Master</div>
          <div class="strip-row">
            <div class="strip master-col">
              <MasterStrip bridge={bridge} s={s} size="small" label={s.console?.auxes.find((a) => a.index === s.aux)?.name ?? 'Master'} />
              <button class={`key${eq ? ' lit' : ''}`} onClick={() => setEq(!eq)}>
                EQ
              </button>
            </div>
          </div>
        </div>
      </aside>
      {eq && (
        <div class="console-eq">
          <EqView bridge={bridge} s={s} />
        </div>
      )}
    </div>
  );
}

function GroupStrip({ g, onEdit }: { g: GroupState; onEdit: () => void }) {
  const color = g.color ?? GROUP_COLOR;
  return (
    <div class="strip group-strip">
      <span class="strip-count" title="Kanalen in deze groep">
        {g.members.length} kan.
      </span>
      <Fader value={g.position} color={color} onChange={(db, final) => bridge.setGroup(g.id, db, final)} />
      <Scribble name={g.name} color={color} onClick={onEdit} title="Groep bewerken" />
    </div>
  );
}

// ------------------------------------------------------------------- groepen

interface Draft {
  id?: string;
  name: string;
  color?: string;
  members: Set<string>;
}

const draftOf = (g: GroupState): Draft => ({ id: g.id, name: g.name, color: g.color, members: new Set(g.members.map(chKey)) });
const sameDraft = (a: Draft, b: Draft) =>
  a.name.trim() === b.name.trim() && (a.color ?? '') === (b.color ?? '') && a.members.size === b.members.size && [...a.members].every((k) => b.members.has(k));

function GroupsTab({ s }: { s: AppState }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [copyTo, setCopyTo] = useState('');
  const original = draft?.id ? s.groups.find((g) => g.id === draft.id) : undefined;
  const dirty = !!draft && (!original ? !!draft.name.trim() || draft.members.size > 0 : !sameDraft(draft, draftOf(original)));
  const byType = useMemo(() => {
    const m = new Map<number, ChannelState[]>();
    for (const c of s.channels) m.set(c.type, [...(m.get(c.type) ?? []), c]);
    return m;
  }, [s.channels]);
  // Groep weg (bijv. show geladen): editor sluiten.
  useEffect(() => {
    if (draft?.id && !original) setDraft(null);
  }, [original, draft?.id]);
  // Gevraagde groep (vanuit de mix) of de eerste alvast openen.
  useEffect(() => {
    const wanted = openGroupId && s.groups.find((g) => g.id === openGroupId);
    if (wanted) {
      openGroupId = undefined;
      setDraft(draftOf(wanted));
    } else if (!draft && s.groups[0]) setDraft(draftOf(s.groups[0]));
  }, [s.aux, s.groups.length]);

  if (s.aux === undefined) return <div class="empty">Kies een mix.</div>;
  const auxName = (i: number) => s.console?.auxes.find((a) => a.index === i)?.name ?? `Aux ${i + 1}`;

  const open = (d: Draft) => {
    if (dirty && !confirm('Wijzigingen aan deze groep weggooien?')) return;
    setDraft(d);
  };
  const save = () => {
    if (!draft || !draft.name.trim()) return;
    const members = s.channels.filter((c) => draft.members.has(chKey(c))).map((c) => ({ type: c.type, index: c.index }));
    bridge.defineGroup({ id: draft.id, name: draft.name.trim(), members, color: draft.color });
    if (!draft.id) setDraft(null); // nieuwe groep: komt terug in de lijst
  };
  const move = (i: number, d: -1 | 1) => {
    const ids = s.groups.map((g) => g.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    bridge.reorderGroups(ids);
  };
  const toggleType = (chs: ChannelState[]) => {
    if (!draft) return;
    const m = new Set(draft.members);
    const all = chs.every((c) => m.has(chKey(c)));
    for (const c of chs) all ? m.delete(chKey(c)) : m.add(chKey(c));
    setDraft({ ...draft, members: m });
  };

  return (
    <div class="groups-tab">
      <aside class="group-list">
        <h2>Groepen van {auxName(s.aux)}</h2>
        <ul>
          {s.groups.map((g, i) => (
            <li key={g.id} class={draft?.id === g.id ? 'on' : ''}>
              <Scribble name={g.name} sub={`${g.members.length} kanalen`} color={g.color ?? GROUP_COLOR} selected={draft?.id === g.id} onClick={() => open(draftOf(g))} />
              <span class="order">
                <button onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${g.name} omhoog`}>
                  ▲
                </button>
                <button onClick={() => move(i, 1)} disabled={i === s.groups.length - 1} aria-label={`${g.name} omlaag`}>
                  ▼
                </button>
              </span>
            </li>
          ))}
          {s.groups.length === 0 && <li class="empty">Nog geen groepen. Muzikanten zien dan alleen losse kanalen.</li>}
        </ul>
        <button class="primary" onClick={() => open({ name: '', members: new Set() })}>
          + Nieuwe groep
        </button>
      </aside>
      {draft ? (
        <section class="group-editor">
          <div class="row">
            <input
              class="name-input"
              placeholder="Naam, bijv. Drums"
              value={draft.name}
              onInput={(e) => setDraft({ ...draft, name: (e.target as HTMLInputElement).value })}
            />
            <Swatches value={draft.color} allowReset onPick={(c) => setDraft({ ...draft, color: c ?? undefined })} />
          </div>
          {[...byType].map(([type, chs]) => (
            <fieldset key={type}>
              <legend>
                {typeName(type)}
                <button class="link" onClick={() => toggleType(chs)}>
                  {chs.every((c) => draft.members.has(chKey(c))) ? 'geen' : 'alle'}
                </button>
              </legend>
              <div class="member-grid">
                {chs.map((c) => {
                  const k = chKey(c);
                  const on = draft.members.has(k);
                  return (
                    <Scribble
                      key={k}
                      class={`member-key${on ? '' : ' out'}`}
                      name={c.name}
                      sub={c.on ? fmtDb(c.gain) : 'uit'}
                      color={channelColor(s, c)}
                      selected={on}
                      onClick={() => {
                        const m = new Set(draft.members);
                        on ? m.delete(k) : m.add(k);
                        setDraft({ ...draft, members: m });
                      }}
                    />
                  );
                })}
              </div>
            </fieldset>
          ))}
          <div class="actions">
            <button class="primary" disabled={!draft.name.trim() || !dirty} onClick={save}>
              {draft.id ? 'Bewaren' : 'Groep maken'}
            </button>
            {dirty && original && <button onClick={() => setDraft(draftOf(original))}>Terugzetten</button>}
            {draft.id && (
              <>
                <span class="spacer" />
                <select value={copyTo} onChange={(e) => setCopyTo((e.target as HTMLSelectElement).value)} aria-label="Kopiëren naar mix">
                  <option value="">Kopiëren naar…</option>
                  {(s.console?.auxes ?? [])
                    .filter((a) => a.index !== s.aux)
                    .map((a) => (
                      <option key={a.index} value={a.index}>
                        {a.name}
                      </option>
                    ))}
                </select>
                <button
                  disabled={copyTo === ''}
                  onClick={() => {
                    bridge.copyGroup(draft.id!, Number(copyTo));
                    setCopyTo('');
                  }}
                >
                  Kopieer
                </button>
                <button
                  class="danger"
                  onClick={() => {
                    if (confirm(`Groep "${draft.name}" verwijderen?`)) {
                      bridge.deleteGroup(draft.id!);
                      setDraft(null);
                    }
                  }}
                >
                  Verwijderen
                </button>
              </>
            )}
          </div>
        </section>
      ) : (
        <section class="group-editor empty">Kies een groep of maak een nieuwe.</section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- shows, profielen, telefoons

function Shows({ s }: { s: AppState }) {
  const shows = s.shows;
  const active = shows?.list.find((x) => x.id === shows.active);
  const saveAs = () => {
    const name = prompt('Naam van de show', active ? `${active.name} (kopie)` : '')?.trim();
    if (name) bridge.saveShow({ name });
  };
  const load = (x: ShowInfo) => {
    const lost = shows?.dirty ? '\nWijzigingen die je nog niet bewaarde gaan verloren.' : '';
    if (confirm(`Show "${x.name}" laden?\nGroepen en telefoonkoppelingen worden vervangen; de console zelf verandert niet.${lost}`))
      bridge.loadShow(x.id);
  };
  return (
    <section class="panel">
      <div class="show-head">
        <div>
          <span class="show-label">Show</span>
          <strong>{active ? active.name : 'geen show geladen'}</strong>
          {active && shows?.dirty && <span class="badge">gewijzigd</span>}
        </div>
        <div class="show-actions">
          {active && (
            <button class={shows?.dirty ? 'primary' : ''} disabled={!shows?.dirty} onClick={() => bridge.saveShow({ id: active.id })}>
              Bewaren
            </button>
          )}
          <button onClick={saveAs}>{active ? 'Bewaren als…' : 'Bewaren als show…'}</button>
        </div>
      </div>
      <p class="hint">Een show bewaart de groepen van alle mixen en welke telefoon bij welke mix hoort. Laden raakt de console niet.</p>
      <ul class="show-list">
        {(shows?.list ?? []).map((x) => (
          <li key={x.id} class={x.id === shows?.active ? 'active' : ''}>
            <div class="show-info">
              <strong>{x.name}</strong>
              <span>
                {x.groups} {x.groups === 1 ? 'groep' : 'groepen'} · {x.devices} {x.devices === 1 ? 'telefoon' : 'telefoons'} · {ago(x.updated)}
              </span>
            </div>
            <button onClick={() => load(x)}>{x.id === shows?.active ? 'Opnieuw' : 'Laden'}</button>
            <button class="forget" title="Verwijderen" aria-label={`Show ${x.name} verwijderen`} onClick={() => confirm(`Show "${x.name}" verwijderen?`) && bridge.deleteShow(x.id)}>
              ×
            </button>
          </li>
        ))}
        {shows && shows.list.length === 0 && <li class="empty">Nog geen shows.</li>}
      </ul>
    </section>
  );
}

function Profiles({ s }: { s: AppState }) {
  const auxName = (aux: number) => s.console?.auxes.find((a) => a.index === aux)?.name ?? `Aux ${aux + 1}`;
  const here = s.aux === undefined ? '' : auxName(s.aux);
  const list = s.profiles ?? [];
  const save = () => {
    const name = prompt(`Naam van het profiel (groepen en mix van ${here})`, '')?.trim();
    if (name) bridge.saveProfile(name);
  };
  const apply = (p: ProfileInfo) => {
    if (confirm(`Profiel "${p.name}" op ${here} zetten?\n\nDe groepen van ${here} worden vervangen en niveaus, aan/uit, pan, master en EQ worden op de console gezet.`))
      bridge.applyProfile(p.id);
  };
  return (
    <section class="panel">
      <h2>Profielen</h2>
      <p class="hint">Een profiel bewaart de groepen én de mix (niveaus, pan, master, EQ) van een mix, om op deze of een andere mix te zetten.</p>
      <ul class="show-list">
        {list.map((p) => (
          <li key={p.id}>
            <div class="show-info">
              <strong>{p.name}</strong>
              <span>
                {p.groups} {p.groups === 1 ? 'groep' : 'groepen'} · {p.channelsOn} kanalen aan · van {auxName(p.fromAux)} · {ago(p.updated)}
              </span>
            </div>
            <button onClick={() => apply(p)} disabled={s.aux === undefined}>
              Op {here}
            </button>
            <button class="forget" title="Verwijderen" aria-label={`Profiel ${p.name} verwijderen`} onClick={() => confirm(`Profiel "${p.name}" verwijderen?`) && bridge.deleteProfile(p.id)}>
              ×
            </button>
          </li>
        ))}
        {list.length === 0 && <li class="empty">Nog geen profielen.</li>}
      </ul>
      <div class="actions inline">
        <button onClick={save} disabled={s.aux === undefined}>
          Mix van {here} bewaren als profiel…
        </button>
      </div>
    </section>
  );
}

function Devices({ s }: { s: AppState }) {
  const auxes = s.console?.auxes ?? [];
  const list = s.devices ?? [];
  const rename = (d: DeviceInfo) => {
    const name = prompt('Naam van dit apparaat', d.name)?.trim();
    if (name && name !== d.name) bridge.setDevice(d.id, { name });
  };
  return (
    <section class="panel">
      <h2>Telefoons</h2>
      {s.pinRequired ? (
        <p class="hint">Een telefoon zit vast aan de eerste mix die hij kiest. Hier kun je dat wijzigen of losmaken.</p>
      ) : (
        <p class="hint">De bridge heeft geen pincode, dus niemand zit vast. Start hem met een pincode om telefoons vast te zetten.</p>
      )}
      <ul class="device-list">
        {list.map((d) => (
          <li key={d.id} class={d.online ? 'online' : ''}>
            <span class={`dot ${d.online ? 'ok' : 'idle'}`} aria-label={d.online ? 'verbonden' : 'niet verbonden'} />
            <button class="device-name" onClick={() => rename(d)} title="Hernoemen">
              <strong>{d.name}</strong>
              <span>{d.online ? 'verbonden' : ago(d.lastSeen)}</span>
            </button>
            <select
              value={d.aux === null ? '' : String(d.aux)}
              onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                bridge.setDevice(d.id, { aux: v === '' ? null : Number(v) });
              }}
            >
              <option value="">los</option>
              {auxes.map((a) => (
                <option key={a.index} value={a.index}>
                  {a.name}
                </option>
              ))}
              {d.aux !== null && !auxes.some((a) => a.index === d.aux) && <option value={d.aux}>Aux {d.aux + 1}</option>}
            </select>
            <button class="forget" title="Vergeten" aria-label={`${d.name} vergeten`} onClick={() => confirm(`"${d.name}" vergeten?`) && bridge.forgetDevice(d.id)}>
              ×
            </button>
          </li>
        ))}
        {list.length === 0 && <li class="empty">Nog geen telefoons gezien.</li>}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------- bridge

function duration(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} u ${m % 60} min`;
}

function Qr({ text }: { text: string }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [text]);
  return <div class="qr" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function BridgeTab({ s }: { s: AppState }) {
  const st = s.bridgeStatus;
  const [level, setLevel] = useState<'all' | 'warn' | 'error'>('all');
  const [follow, setFollow] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);
  const logs = s.logs.filter((e) => level === 'all' || (level === 'warn' ? e.level !== 'info' : e.level === 'error'));
  useEffect(() => {
    if (follow && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs.length, follow]);
  if (!st) return <div class="empty">Status ophalen…</div>;

  // Adres voor telefoons: het adres waarmee de admin zelf verbonden is, anders het eerste IP.
  const here = location.hostname;
  const host = here && here !== 'localhost' && here !== '127.0.0.1' ? here : (st.addresses[0] ?? here);
  const monitorUrl = `http://${host}:${st.httpPort ?? location.port}/`;
  const auxName = (i: number) => s.console?.auxes.find((a) => a.index === i)?.name ?? `Aux ${i + 1}`;

  return (
    <div class="bridge-tab">
      <section class="panel status-grid">
        <div class="stat">
          <span class="stat-label">LV1</span>
          <span class={`led inline ${st.lv1.status === 'ready' ? 'ok' : 'warn'}`} />
          <strong>
            {st.lv1.host}
            {st.lv1.port ? `:${st.lv1.port}` : ''}
          </strong>
          <span>
            {st.lv1.status === 'ready' ? 'verbonden' : st.lv1.status} {st.lv1.version && `· ${st.lv1.version}`}
            {st.lv1.scene && ` · scene "${st.lv1.scene}"`}
          </span>
        </div>
        <div class="stat">
          <span class="stat-label">Bridge</span>
          <strong>{st.name}</strong>
          <span>
            versie {st.version} · draait {duration(st.uptimeSec)} · {st.clients} {st.clients === 1 ? 'verbinding' : 'verbindingen'}
          </span>
          <span>
            HTTP :{st.httpPort}
            {st.httpsPort ? ` · HTTPS :${st.httpsPort}` : ''} · {st.pinRequired ? 'met pincode' : 'zonder pincode'}
          </span>
        </div>
        <div class="stat qr-stat">
          <Qr text={monitorUrl} />
          <div>
            <span class="stat-label">Monitor-app</span>
            <strong>
              <a href={monitorUrl} target="_blank" rel="noreferrer">
                {monitorUrl}
              </a>
            </strong>
            <span>Scan met de telefoon van de muzikant.</span>
            {st.httpsPort && (
              <span>
                Als app installeren: <a href={`http://${host}:${st.httpPort}/setup`}>/setup</a>
              </span>
            )}
          </div>
        </div>
      </section>
      <section class="panel">
        <h2>Verbindingen met de LV1</h2>
        <table class="aux-table">
          <thead>
            <tr>
              <th>Mix</th>
              <th>Status</th>
              <th>Poort</th>
              <th>Gebruikers</th>
              <th>Herverbonden</th>
              <th>Open</th>
            </tr>
          </thead>
          <tbody>
            {st.auxes.map((a) => (
              <tr key={a.aux}>
                <td>
                  {a.aux + 1} · {auxName(a.aux)}
                </td>
                <td>
                  <span class={`led inline ${a.status === 'ready' ? 'ok' : 'warn'}`} /> {a.status}
                </td>
                <td>{a.port ?? '–'}</td>
                <td>{a.users}</td>
                <td>{a.reconnects}</td>
                <td>{duration(a.openForSec)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section class="panel log-panel">
        <div class="log-head">
          <h2>Log</h2>
          <span class="spacer" />
          <div class="segmented" role="radiogroup" aria-label="Filter">
            {(
              [
                ['all', 'Alles'],
                ['warn', 'Waarschuwingen'],
                ['error', 'Fouten'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} role="radio" aria-checked={level === v} class={level === v ? 'on' : ''} onClick={() => setLevel(v)}>
                {l}
              </button>
            ))}
          </div>
          <label class="show-all">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow((e.target as HTMLInputElement).checked)} /> volgen
          </label>
        </div>
        <div class="log" ref={logRef}>
          {logs.map((e) => (
            <LogLine key={e.seq} e={e} />
          ))}
          {logs.length === 0 && <div class="empty small">Niets te tonen.</div>}
        </div>
      </section>
    </div>
  );
}

function LogLine({ e }: { e: LogEntry }) {
  const t = new Date(e.time);
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    <div class={`log-line ${e.level}`}>
      <span class="log-time">
        {p(t.getHours())}:{p(t.getMinutes())}:{p(t.getSeconds())}
      </span>
      <span class="log-text">{e.line}</span>
    </div>
  );
}

render(<Admin />, document.getElementById('root')!);
