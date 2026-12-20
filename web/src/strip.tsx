/**
 * Eén strook zoals op een console: naamveld (met klein label erboven), één toets, een fader
 * met schaal en het waardevenster eronder. De monitor-app bouwt al zijn schermen hiermee:
 * groepen, kanalen en de master. Staand is de fader hoog; `compact` (liggend of een laag
 * scherm) geeft een kortere fader met minder schaalgetallen.
 */
import { Fader, fmtDb } from './fader.tsx';
import { textOn } from './mixer.tsx';

export type StripKind = 'channel' | 'group' | 'master' | 'me';

export interface StripButton {
  label: string;
  /** on = groen (ON), mute = rood, dim = amber, open = naar een ander scherm. */
  tone: 'on' | 'mute' | 'dim' | 'open';
  lit?: boolean;
  title?: string;
  onPress: () => void;
}

export interface StripProps {
  kind: StripKind;
  /** Klein label boven de naam: "CH 2", "7 KANALEN", "★ IK", "MIX". */
  tag: string;
  name: string;
  color: string;
  value: number;
  onChange: (db: number, final: boolean) => void;
  format?: (db: number) => string;
  /** Kanaal staat uit: strook gedimd. */
  off?: boolean;
  /** Kleur van de groep waar het kanaal in zit (streepje bovenaan). */
  stripe?: string;
  selected?: boolean;
  /** Tik op het naamveld. */
  onName?: () => void;
  nameTitle?: string;
  button?: StripButton;
  /** Tweede toets naast de eerste (bijv. MUTE + DIM, ON + open). Beide worden dan smaller. */
  button2?: StripButton;
  /** Faders vast (slot). */
  disabled?: boolean;
  compact?: boolean;
}

/** Groepsoffset: 0 heet ±0.0, zoals een VCA. */
export const fmtOffset = (db: number) => (Math.abs(db) < 0.05 ? '±0.0' : fmtDb(db));

export function Strip(p: StripProps) {
  const ink = textOn(p.color);
  const cls = `ustrip ustrip-${p.kind}${p.off ? ' off' : ''}${p.selected ? ' selected' : ''}${p.compact ? ' compact' : ''}`;
  const nameInner = (
    <>
      <span class="ustrip-tag">{p.tag}</span>
      <span class="ustrip-name">{p.name}</span>
    </>
  );
  const nameStyle = { '--scribble': p.color, '--scribble-text': ink };
  const key = (b: StripButton, half: boolean) => (
    <button
      class={`key ustrip-key tone-${b.tone}${b.lit ? ' lit' : ''}${b.tone === 'on' ? ' on-key' : ''}${b.tone === 'mute' ? ' mute-key' : ''}${half ? ' half' : ''}`}
      aria-pressed={b.tone === 'open' ? undefined : !!b.lit}
      aria-label={b.label ? undefined : b.title}
      title={b.title}
      onClick={b.onPress}
      disabled={p.disabled && b.tone !== 'open' && b.tone !== 'dim'}
    >
      {b.label}
      {b.tone === 'open' && (
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </svg>
      )}
    </button>
  );
  return (
    <div class={cls} style={p.stripe ? { '--stripe': p.stripe } : undefined}>
      {p.stripe && <span class="ustrip-stripe" aria-hidden="true" />}
      {p.onName ? (
        <button class={`scribble ustrip-label${p.off ? ' dim' : ''}`} style={nameStyle} onClick={p.onName} title={p.nameTitle} aria-label={`${p.name}${p.nameTitle ? `: ${p.nameTitle}` : ''}`}>
          {nameInner}
        </button>
      ) : (
        <div class={`scribble ustrip-label${p.off ? ' dim' : ''}`} style={nameStyle}>
          {nameInner}
        </div>
      )}
      {p.button && p.button2 ? (
        <div class="ustrip-keys">
          {key(p.button, true)}
          {key(p.button2, true)}
        </div>
      ) : p.button ? (
        key(p.button, false)
      ) : (
        <span class="ustrip-key-gap" aria-hidden="true" />
      )}
      <Fader
        size={p.compact ? 'small' : 'large'}
        value={p.value}
        color={p.color}
        format={p.format ?? (p.kind === 'group' ? fmtOffset : fmtDb)}
        onChange={p.onChange}
        readout="bottom"
        dark={p.kind === 'master'}
        disabled={p.disabled}
      />
    </div>
  );
}
