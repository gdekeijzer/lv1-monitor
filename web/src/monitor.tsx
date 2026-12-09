/**
 * Monitor-app voor de artiest: eerst een groep kiezen, dan het volume (DP48/Aviom-stijl).
 * Geen beheer: dat zit in de admin (/admin).
 */
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Bridge, type AppState } from './store.ts';
import { fmtDb } from './fader.tsx';
import { ChannelStrips, ConnLed, EqView, GroupView, GROUP_COLOR, MasterStrip, Scribble, Toasts, auxColor, textOn, useBridge } from './mixer.tsx';
import './style.css';

// Oude engineer-link (#/engineer) wijst nu naar de admin.
if (location.hash.startsWith('#/engineer')) location.replace('/admin');

const bridge = new Bridge({ mode: 'monitor' });

function Monitor() {
  const s = useBridge(bridge);
  const locked = !!s.device?.locked && s.role !== 'engineer';
  const aux = s.console?.auxes.find((a) => a.index === s.aux);
  const color = auxColor(s, s.aux);

  return (
    <div class="app monitor">
      <header class="topbar" style={{ '--mix': color }}>
        {s.aux !== undefined ? (
          <button
            class="mix-title"
            style={{ background: color, color: textOn(color) }}
            onClick={locked ? undefined : () => bridge.selectAux(undefined)}
            disabled={locked}
            title={locked ? 'Vastgezet op deze telefoon; de engineer kan wisselen' : 'Andere mix kiezen'}
          >
            <span class="mix-num">{s.aux + 1}</span>
            {aux?.name ?? `Aux ${s.aux + 1}`}
            {!locked && <span class="chev">▾</span>}
          </button>
        ) : (
          <span class="brand">LV1 Monitor</span>
        )}
        <span class="spacer" />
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
        <Musician s={s} />
      )}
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
      <nav class="bank" aria-label="Groepen">
        {s.groups.map((g) => (
          <Scribble
            key={g.id}
            class="bank-key"
            name={g.name}
            sub={fmtDb(g.position)}
            color={g.color ?? GROUP_COLOR}
            selected={sel.kind === 'group' && sel.id === g.id}
            onClick={() => setSel({ kind: 'group', id: g.id })}
          />
        ))}
        <button class={`key bank-alt${sel.kind === 'channels' ? ' lit' : ''}`} onClick={() => setSel({ kind: 'channels' })}>
          Kanalen
        </button>
        <button class={`key bank-alt${sel.kind === 'master' ? ' lit' : ''}${s.master.muted ? ' alarm' : ''}`} onClick={() => setSel({ kind: 'master' })}>
          Master
          <span class="key-sub">{s.master.muted ? 'MUTE' : fmtDb(s.master.gain)}</span>
        </button>
        <button class={`key bank-alt${sel.kind === 'eq' ? ' lit' : ''}`} onClick={() => setSel({ kind: 'eq' })}>
          EQ
        </button>
      </nav>
      <section class="detail">
        {group && <GroupView bridge={bridge} s={s} g={group} />}
        {sel.kind === 'channels' && <ChannelStrips bridge={bridge} s={s} />}
        {sel.kind === 'master' && (
          <div class="master-view">
            <MasterStrip bridge={bridge} s={s} />
          </div>
        )}
        {sel.kind === 'eq' && <EqView bridge={bridge} s={s} />}
      </section>
    </main>
  );
}

render(<Monitor />, document.getElementById('root')!);

// Service worker alleen in de gebouwde app (niet in de Vite-devserver).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
