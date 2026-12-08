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
    sock.on('close', () => this.sockets.delete(sock));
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
          case '/Set/AuxId':
            for (const r of this.rec.auxState) send(r);
            if (this.opts.goSilentAfterSync) silent = true;
            break;
          case '/Set/Aux/Send/Gain': {
            const [t, i, aux, db] = m.args as [number, number, number, number];
            msg('/Notify/Aux/Send/Gain', 'iiidT', [t, i, aux, Math.round(db * 10) / 10, true]);
            break;
          }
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
