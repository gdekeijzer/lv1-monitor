/**
 * WebSocket-API tussen bridge en PWA. JSON, één bericht per frame.
 * Elk clientbericht mag een `req` meekrijgen; die komt terug in `ack` of `error`.
 * Aux = aux-index (0 = eerste aux). Kanaal = { type, index } zoals de LV1 het kent
 * (type 0 = ingang, index 0-gebaseerd).
 */
import type { ChannelRef } from '../protocol/messages.ts';
import type { Lv1Status } from '../protocol/lv1-client.ts';
import type { ChannelState, EqBandState, MixSnapshot } from '../protocol/mix-state.ts';
import type { GroupDef } from './groups.ts';
import type { AuxHealth } from './aux-pool.ts';
import type { LogEntry } from './log-buffer.ts';

export const PROTOCOL_VERSION = 1;
/** Versie van de bridge (los van het berichtprotocol), zichtbaar in de admin en via mDNS. */
export const BRIDGE_VERSION = '0.3.0';

type Req = { req?: string | number };

export type Role = 'musician' | 'engineer';

export type ClientMessage = Req &
  (
    /** Engineer worden met de pincode van de bridge (--engineer-pin). */
    | { type: 'login'; pin: string }
    /**
     * Dit apparaat aanmelden met een eigen, blijvend ID. Antwoord: `device`. Met een pincode
     * op de bridge zit een muzikant daarna vast aan één aux: de eerste die hij kiest, of die
     * de engineer toewijst.
     */
    | { type: 'identify'; device: string; name?: string }
    | { type: 'subscribe'; aux: number }
    | { type: 'unsubscribe'; aux: number }
    | { type: 'setSend'; aux: number; ch: ChannelRef; gain?: number; on?: boolean; pan?: number }
    | { type: 'setMaster'; aux: number; gain?: number; muted?: boolean }
    | { type: 'setEq'; aux: number; band: number; freq?: number; gain?: number }
    /** Alleen engineer. */
    | { type: 'defineGroup'; aux: number; group: { id?: string; name: string; members: ChannelRef[]; color?: string } }
    /** Alleen engineer: volgorde van de groepen van een aux. */
    | { type: 'reorderGroups'; aux: number; ids: string[] }
    /** Alleen engineer: groep kopiëren naar een andere aux. */
    | { type: 'copyGroup'; aux: number; id: string; toAux: number }
    /** Alleen engineer: weergavenaam en kleur van een monitormix (null = terug naar die van de console). */
    | { type: 'setAuxLabel'; aux: number; name?: string | null; color?: string | null }
    /** Alleen engineer: kleur van een kanaal (geldt voor alle mixen). */
    | { type: 'setChannelColor'; ch: ChannelRef; color: string | null }
    /** Alleen engineer: bridge-status en live log volgen. */
    | { type: 'watchBridge' }
    | { type: 'deleteGroup'; aux: number; id: string }
    /** Alleen engineer: lijst van apparaten opvragen en daarna wijzigingen blijven ontvangen. */
    | { type: 'listDevices' }
    /** Alleen engineer: apparaat hernoemen of aan een aux koppelen (null = losmaken). */
    | { type: 'setDevice'; device: string; name?: string; aux?: number | null }
    | { type: 'forgetDevice'; device: string }
    /** Alleen engineer: showlijst opvragen en daarna wijzigingen blijven ontvangen. */
    | { type: 'listShows' }
    /** Groepen + telefoonkoppelingen bewaren: zonder id als nieuwe show (met name), met id overschrijven. */
    | { type: 'saveShow'; id?: string; name?: string }
    /** Show laden: vervangt alle groepen en koppelingen. De console zelf verandert niet. */
    | { type: 'loadShow'; id: string }
    | { type: 'deleteShow'; id: string }
    /** Alleen engineer: profielenlijst opvragen en daarna wijzigingen blijven ontvangen. */
    | { type: 'listProfiles' }
    /** Groepen + mixstand van deze aux bewaren: zonder id als nieuw profiel (met name), met id overschrijven. */
    | { type: 'saveProfile'; aux: number; id?: string; name?: string }
    /**
     * Profiel op deze aux zetten: vervangt de groepen en schrijft niveaus, aan/uit, pan, master
     * en EQ naar de console (alleen wat verschilt). Antwoord: `notice` met het aantal wijzigingen.
     */
    | { type: 'applyProfile'; aux: number; id: string }
    | { type: 'deleteProfile'; id: string }
    /** Groepspositie in dB (begint op 0). Kanalen schuiven mee met (positie − positie bij begin gebaar). */
    | { type: 'setGroup'; aux: number; id: string; value: number }
    /** Loslaten; anders eindigt het gebaar na 500 ms zonder beweging. */
    | { type: 'endGroup'; aux: number; id: string }
  );

export interface ConsoleInfo {
  status: Lv1Status;
  version?: string;
  scene?: string;
  /** `name` is de weergavenaam (alias van de engineer, anders die van de console). */
  auxes: { index: number; name: string; consoleName: string; color?: string }[];
}

export interface BridgeStatus {
  name: string;
  version: string;
  uptimeSec: number;
  httpPort?: number;
  httpsPort?: number;
  pinRequired: boolean;
  clients: number;
  /** IPv4-adressen van de bridge-computer (voor de link/QR naar de monitor-app). */
  addresses: string[];
  lv1: { host: string; port?: number; status: Lv1Status; version?: string; scene?: string };
  auxes: AuxHealth[];
}

export interface DeviceInfo {
  id: string;
  name: string;
  /** null = los: mag zelf een mix kiezen. */
  aux: number | null;
  lastSeen: number;
  online: boolean;
}

export interface ShowInfo {
  id: string;
  name: string;
  updated: number;
  /** Aantal groepen (alle auxen samen) en gekoppelde telefoons. */
  groups: number;
  devices: number;
}

export interface ProfileInfo {
  id: string;
  name: string;
  updated: number;
  fromAux: number;
  groups: number;
  /** Kanalen die in dit profiel aan staan. */
  channelsOn: number;
}

export interface GroupState extends GroupDef {
  position: number;
}

export type ServerMessage =
  /** pinRequired false: de bridge heeft geen pincode, iedereen is engineer. */
  /** httpsPort: de bridge biedt ook HTTPS (installatie-uitleg op /setup). */
  | { type: 'hello'; protocol: number; console: ConsoleInfo; role: Role; pinRequired: boolean; httpsPort?: number }
  | { type: 'role'; role: Role }
  /** Dit apparaat: naam en aux. `locked`: als muzikant vast aan `aux` (alleen engineer wisselt). */
  | { type: 'device'; id: string; name: string; aux: number | null; locked: boolean }
  | { type: 'devices'; devices: DeviceInfo[] }
  /** `dirty`: groepen of koppelingen wijken af van de actieve show. */
  | { type: 'shows'; shows: ShowInfo[]; active: string | null; dirty: boolean }
  | { type: 'profiles'; profiles: ProfileInfo[] }
  /** Kanaalkleuren ("type:index" → kleur), voor iedereen. */
  | { type: 'labels'; channels: { [key: string]: { color?: string } } }
  | { type: 'bridgeStatus'; status: BridgeStatus }
  /** Na watchBridge: de laatste logregels; daarna losse `log`-berichten. */
  | { type: 'logs'; entries: LogEntry[] }
  | { type: 'log'; entry: LogEntry }
  /** Mededeling voor de gebruiker (geen fout). */
  | { type: 'notice'; message: string }
  | { type: 'console'; console: ConsoleInfo }
  | { type: 'state'; aux: number; status: Lv1Status; snapshot?: MixSnapshot; groups: GroupState[] }
  | { type: 'status'; aux: number; status: Lv1Status; detail?: string }
  | { type: 'send'; aux: number; channel: ChannelState }
  | { type: 'channels'; aux: number; channels: ChannelState[] }
  | { type: 'master'; aux: number; gain?: number; muted?: boolean }
  | { type: 'eq'; aux: number; band: number; values: EqBandState }
  | { type: 'groups'; aux: number; groups: GroupState[] }
  | { type: 'group'; aux: number; id: string; position: number }
  | { type: 'ack'; req: string | number }
  | { type: 'error'; req?: string | number; message: string };
