/**
 * Nep-LV1 voor tests: speelt de LV1-kant van 01-handshake.pcap af op een lokale poort.
 */
import net from 'node:net';
import { FrameDecoder, encodeFrame } from '../src/protocol/framing.ts';
import { decodeOsc, encodeOsc, type OscMessage } from '../src/protocol/osc.ts';
import { mainStream } from './helpers.ts';

const SKIP = new Set(['/ping', '/pong', '/Notify/TempoBlink']);

function recorded() {
  const msgs = mainStream('01-handshake.pcap').messages;
  const firstAux = msgs.findIndex((m) => m.msg.address === '/Set/AuxId');
  const lv1 = (from: number, to: number) =>
    msgs.slice(from, to).filter((m) => m.dir === 'fromLv1' && !SKIP.has(m.msg.address)).map((m) => m.raw);
  const hs = msgs.findIndex((m) => m.msg.address === '/handshake' && m.dir === 'toLv1');
  return {
    /** Antwoord op /Get/Aux/Tracks + /YourHostIP. */
    hello: lv1(0, hs).filter((r) => !r.toString('latin1').startsWith('/handshake')),
    /** Antwoord op /Set/AuxId: Aux/Info, Aux/Channels, EQ, Notify/Sends… */
    auxState: lv1(firstAux, msgs.length).filter((r) => !r.toString('latin1').startsWith('/Device/LinkSettings')),
  };
}

/** Opgenomen aux-0-stand omgezet naar een andere aux (aux-ID = 8 + index). */
function auxStateFor(rec: Buffer[], index: number): OscMessage[] {
  const auxId = 8 + index;
  const name = index === 0 ? 'BASS' : index === 1 ? 'VOX' : `Mon ${index + 1}`;
  return rec.map((raw) => {
    const m = decodeOsc(raw);
    const a = [...m.args];
    if (m.address === '/Aux/Info') (a[0] = auxId), (a[1] = name), (a[2] = 48 + index), (a[5] = index);
    else if (m.address === '/Aux/Channels') a[a.length - 2] = auxId;
    else if (m.address.startsWith('/Notify/Sends')) (a[0] = auxId), (a[1] = 48 + index);
    else if (/^\/Notify\/(EQ\/Band|Track\/Out)\//.test(m.address) || m.address === '/Notify/StemFormatForSource') a[1] = index;
    return { ...m, args: a };
  });
}

export interface FakeOptions {
  /** Niet reageren op /handshake (om de sync-timeout te testen). */
  ignoreHandshake?: boolean;
  /** Geen /ping sturen en niets beantwoorden na de beginstand (stilte-test). */
  goSilentAfterSync?: boolean;
}

export class FakeLv1 {
  readonly server = net.createServer((s) => this.onConn(s));
  readonly received: OscMessage[] = [];
  readonly sockets = new Set<net.Socket>();
  connections = 0;
  private rec = recorded();
  private opts: FakeOptions;
  private auxStates = new Map<number, OscMessage[]>();
  /** Per verbinding de gekozen aux-ID, om terugmeldingen te verspreiden zoals de LV1 doet. */
  private selected = new Map<net.Socket, number>();

  /** Stuur een terugmelding naar alle verbindingen die deze aux gekozen hebben. */
  notifyAux(auxId: number, address: string, types: string, args: OscMessage['args']): void {
    for (const [sock, id] of this.selected) if (id === auxId && !sock.destroyed) sock.write(encodeFrame(encodeOsc(address, types, args)));
  }

  /** Stuur een terugmelding naar alle verbindingen. */
  notifyAll(address: string, types: string, args: OscMessage['args']): void {
    for (const sock of this.sockets) if (!sock.destroyed) sock.write(encodeFrame(encodeOsc(address, types, args)));
  }

  constructor(opts: FakeOptions = {}) {
    this.opts = opts;
  }

  async listen(port = 0): Promise<number> {
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r));
    return (this.server.address() as net.AddressInfo).port;
  }

  get port(): number {
    return (this.server.address() as net.AddressInfo).port;
  }

  /** Verbreek alle verbindingen (zoals een LV1-herstart). */
  dropAll(): void {
    for (const s of this.sockets) s.destroy();
  }

  async close(): Promise<void> {
    this.dropAll();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  sent(address: string): OscMessage[] {
    return this.received.filter((m) => m.address === address);
  }

  private onConn(sock: net.Socket) {
    this.connections++;
    this.sockets.add(sock);
    sock.on('close', () => (this.sockets.delete(sock), this.selected.delete(sock)));
    sock.on('error', () => {});
    const dec = new FrameDecoder();
    let silent = false;
    const send = (osc: Uint8Array) => !sock.destroyed && sock.write(encodeFrame(osc));
    const msg = (address: string, types = '', args: OscMessage['args'] = []) => send(encodeOsc(address, types, args));
    let n = 0;
    const ping = setInterval(() => !silent && msg('/ping', 'hi', [123456789n, n++]), 100);
    sock.on('close', () => clearInterval(ping));

    sock.on('data', (chunk) => {
      for (const f of dec.push(chunk)) {
        const m = decodeOsc(f.osc);
        this.received.push(m);
        if (silent) continue;
        switch (m.address) {
          case '/Get/Aux/Tracks':
            for (const r of this.rec.hello) send(r);
            break;
          case '/handshake':
            if (!this.opts.ignoreHandshake) msg('/handshake', 'i', [1]);
            break;
          case '/ping':
            msg('/pong', 'hi', m.args);
            break;
          case '/Set/AuxId': {
            const auxId = m.args[0] as number;
            this.selected.set(sock, auxId);
            let st = this.auxStates.get(auxId);
            if (!st) this.auxStates.set(auxId, (st = auxStateFor(this.rec.auxState, auxId - 8)));
            for (const r of st) msg(r.address, r.types, r.args);
            if (this.opts.goSilentAfterSync) silent = true;
            break;
          }
          case '/Set/Aux/Send/Gain': {
            const [t, i, aux, db] = m.args as [number, number, number, number];
            this.notifyAux(aux, '/Notify/Aux/Send/Gain', 'iiidT', [t, i, aux, Math.round(db * 10) / 10, true]);
            break;
          }
          case '/Set/Aux/Send/On': {
            const [t, i, aux, on] = m.args as [number, number, number, boolean];
            this.notifyAux(aux, '/Notify/Aux/Send/On', `iii${on ? 'T' : 'F'}T`, [t, i, aux, on, true]);
            break;
          }
          case '/Set/Aux/Send/Pan': {
            const [t, i, aux, pan] = m.args as [number, number, number, number];
            this.notifyAux(aux, '/Notify/Aux/Send/Pan', 'iiidT', [t, i, aux, pan, true]);
            break;
          }
          case '/Set/EQ/Band/Freq':
          case '/Set/EQ/Band/Gain':
            this.notifyAll(m.address.replace('/Set/', '/Notify/'), 'iiidT', [...m.args, true]);
            break;
          case '/Set/Track/Out/Gain':
            this.notifyAll('/Notify/Track/Out/Gain', 'iidT', [...m.args, true]);
            break;
          case '/Set/Track/Out/Mute':
            this.notifyAll('/Notify/Track/Out/Mute', 'iiiT', [m.args[0]!, m.args[1]!, m.args[2] ? 1 : 0, true]);
            break;
        }
      }
    });
  }
}

export function waitFor<T>(emitter: NodeJS.EventEmitter, event: string, pred: (...a: any[]) => boolean = () => true, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      emitter.off(event, h);
      reject(new Error(`timeout op '${event}'`));
    }, ms);
    const h = (...a: any[]) => {
      if (!pred(...a)) return;
      clearTimeout(t);
      emitter.off(event, h);
      resolve(a[0] as T);
    };
    emitter.on(event, h);
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
