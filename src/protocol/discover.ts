/**
 * De LV1 luistert op een dynamische poort. Zonder bekende poort scannen we de host:
 * elke open poort krijgt /Get/Aux/Tracks + /YourHostIP; wie met een LV1-frame antwoordt is het.
 */
import net from 'node:net';
import { FrameDecoder } from './framing.ts';
import { decodeOsc } from './osc.ts';
import { build, frame } from './messages.ts';

export interface ProbeOptions {
  connectTimeoutMs?: number;
  replyTimeoutMs?: number;
}

/** True als er op host:port een LV1 zit. */
export function probeLv1(host: string, port: number, opts: ProbeOptions = {}): Promise<boolean> {
  const { connectTimeoutMs = 400, replyTimeoutMs = 1000 } = opts;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const dec = new FrameDecoder();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(ok);
    };
    let timer = setTimeout(() => finish(false), connectTimeoutMs);
    sock.once('connect', () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(false), replyTimeoutMs);
      sock.write(Buffer.concat([frame(build.getAuxTracks()), frame(build.yourHostIp(host))]));
    });
    sock.on('data', (chunk) => {
      for (const f of dec.push(chunk)) {
        try {
          const m = decodeOsc(f.osc);
          if (f.h1 === 2 && f.h2 === 0 && m.address.startsWith('/')) return finish(true);
        } catch {
          /* geen LV1 */
        }
      }
      if (dec.pending > 64 * 1024) finish(false);
    });
    sock.on('error', () => finish(false));
    sock.on('close', () => finish(false));
  });
}

export interface ScanOptions extends ProbeOptions {
  from?: number;
  to?: number;
  concurrency?: number;
  /** Poorten die eerst geprobeerd worden (bijv. de laatst bekende). */
  preferred?: number[];
  signal?: AbortSignal;
}

/** Zoekt de LV1-poort op host. Geeft undefined als er niets gevonden is. */
export async function findLv1Port(host: string, opts: ScanOptions = {}): Promise<number | undefined> {
  const { concurrency = 256, preferred = [], signal } = opts;
  const from = Math.max(1, opts.from ?? 49152);
  const to = Math.min(65535, opts.to ?? 65535);
  for (const p of preferred) if (await probeLv1(host, p, opts)) return p;

  let next = from;
  let found: number | undefined;
  const worker = async () => {
    while (found === undefined && next <= to && !signal?.aborted) {
      const port = next++;
      if (preferred.includes(port)) continue;
      if (await probeLv1(host, port, opts)) found ??= port;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, to - from + 1) }, worker));
  return found;
}
