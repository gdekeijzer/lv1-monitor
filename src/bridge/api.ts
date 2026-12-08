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

export const PROTOCOL_VERSION = 1;

type Req = { req?: string | number };

export type ClientMessage = Req &
  (
    | { type: 'subscribe'; aux: number }
    | { type: 'unsubscribe'; aux: number }
    | { type: 'setSend'; aux: number; ch: ChannelRef; gain?: number; on?: boolean; pan?: number }
    | { type: 'setMaster'; aux: number; gain?: number; muted?: boolean }
    | { type: 'setEq'; aux: number; band: number; freq?: number; gain?: number }
    | { type: 'defineGroup'; aux: number; group: { id?: string; name: string; members: ChannelRef[] } }
    | { type: 'deleteGroup'; aux: number; id: string }
    /** Groepspositie in dB (begint op 0). Kanalen schuiven mee met (positie − positie bij begin gebaar). */
    | { type: 'setGroup'; aux: number; id: string; value: number }
    /** Loslaten; anders eindigt het gebaar na 500 ms zonder beweging. */
    | { type: 'endGroup'; aux: number; id: string }
  );

export interface ConsoleInfo {
  status: Lv1Status;
  version?: string;
  scene?: string;
  auxes: { index: number; name: string }[];
}

export interface GroupState extends GroupDef {
  position: number;
}

export type ServerMessage =
  | { type: 'hello'; protocol: number; console: ConsoleInfo }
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
