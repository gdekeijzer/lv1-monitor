/**
 * Minimale pcap-lezer met TCP-reassemblage, zodat tests en tools de captures in research/
 * kunnen lezen zonder tshark. Ondersteunt klassieke pcap (geen pcapng), linktypes
 * Ethernet (1), BSD loopback (0/108) en raw IP (101), IPv4 en IPv6.
 */
import { readFileSync } from 'node:fs';
import { FrameDecoder } from '../src/protocol/framing.ts';
import { decodeOsc, type OscMessage } from '../src/protocol/osc.ts';

interface Segment {
  time: number;
  seq: number;
  payload: Buffer;
  syn: boolean;
}

interface FlowDir {
  src: string;
  dst: string;
  segments: Segment[];
}

export interface TcpStream {
  /** "ip:poort" van beide kanten. */
  a: string;
  b: string;
  /** Wie de SYN-ACK stuurde (de server), als die in de capture zit. */
  server?: string;
  chunks: { from: string; time: number; data: Buffer }[];
}

export interface CapturedMessage {
  dir: 'toLv1' | 'fromLv1';
  time: number;
  h1: number;
  h2: number;
  /** Het OSC-deel zoals het over de lijn ging (zonder framing-kop). */
  raw: Buffer;
  msg: OscMessage;
}

export interface DecodedStream {
  lv1: string;
  client: string;
  messages: CapturedMessage[];
  skippedBytes: number;
  decodeErrors: number;
}

function ipv4(b: Buffer, o: number): string {
  return `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
}

function ipv6(b: Buffer, o: number): string {
  const parts: string[] = [];
  for (let i = 0; i < 16; i += 2) parts.push(b.readUInt16BE(o + i).toString(16));
  return `[${parts.join(':')}]`;
}

/** Leest alle TCP-segmenten met payload of SYN, gegroepeerd per richting. */
function readSegments(path: string): Map<string, FlowDir> {
  const f = readFileSync(path);
  const magic = f.readUInt32LE(0);
  let le: boolean;
  let nanos = false;
  if (magic === 0xa1b2c3d4) le = true;
  else if (magic === 0xd4c3b2a1) le = false;
  else if (magic === 0xa1b23c4d) (le = true), (nanos = true);
  else if (magic === 0x4d3cb2a1) (le = false), (nanos = true);
  else throw new Error(`${path}: geen klassieke pcap (pcapng wordt niet ondersteund)`);
  const u32 = (o: number) => (le ? f.readUInt32LE(o) : f.readUInt32BE(o));
  const linktype = u32(20);

  const flows = new Map<string, FlowDir>();
  let o = 24;
  while (o + 16 <= f.length) {
    const time = u32(o) + u32(o + 4) / (nanos ? 1e9 : 1e6);
    const incl = u32(o + 8);
    const pkt = f.subarray(o + 16, o + 16 + incl);
    o += 16 + incl;

    let p = 0;
    let ethertype: number;
    if (linktype === 1) {
      ethertype = pkt.readUInt16BE(12);
      p = 14;
      if (ethertype === 0x8100) (ethertype = pkt.readUInt16BE(16)), (p = 18);
    } else if (linktype === 0 || linktype === 108) {
      const fam = pkt.readUInt32LE(0) || pkt.readUInt32BE(0);
      ethertype = fam === 2 ? 0x0800 : 0x86dd;
      p = 4;
    } else if (linktype === 101) {
      ethertype = (pkt[0]! >> 4) === 4 ? 0x0800 : 0x86dd;
    } else {
      throw new Error(`${path}: linktype ${linktype} niet ondersteund`);
    }

    let src: string, dst: string, proto: number, tcp: number, ipEnd: number;
    if (ethertype === 0x0800) {
      const ihl = (pkt[p]! & 0x0f) * 4;
      proto = pkt[p + 9]!;
      src = ipv4(pkt, p + 12);
      dst = ipv4(pkt, p + 16);
      ipEnd = p + pkt.readUInt16BE(p + 2);
      tcp = p + ihl;
    } else if (ethertype === 0x86dd) {
      proto = pkt[p + 6]!;
      src = ipv6(pkt, p + 8);
      dst = ipv6(pkt, p + 24);
      ipEnd = p + 40 + pkt.readUInt16BE(p + 4);
      tcp = p + 40;
    } else continue;
    if (proto !== 6) continue;

    const sport = pkt.readUInt16BE(tcp);
    const dport = pkt.readUInt16BE(tcp + 2);
    const seq = pkt.readUInt32BE(tcp + 4);
    const dataOff = (pkt[tcp + 12]! >> 4) * 4;
    const flags = pkt[tcp + 13]!;
    const syn = (flags & 0x02) !== 0;
    const payload = pkt.subarray(tcp + dataOff, Math.min(ipEnd, pkt.length));
    if (!syn && payload.length === 0) continue;

    const s = `${src}:${sport}`;
    const d = `${dst}:${dport}`;
    const key = `${s}>${d}`;
    let flow = flows.get(key);
    if (!flow) flows.set(key, (flow = { src: s, dst: d, segments: [] }));
    flow.segments.push({ time, seq, payload: Buffer.from(payload), syn });
  }
  return flows;
}

/** Zet de segmenten van één richting op volgorde, zonder dubbele (hertransmissie-)data. */
function reassemble(dir: FlowDir): { time: number; data: Buffer }[] {
  const synSeg = dir.segments.find((s) => s.syn);
  const isn = synSeg ? synSeg.seq + 1 : dir.segments.find((s) => s.payload.length)?.seq;
  if (isn === undefined) return [];
  // Relatieve volgnummers (modulo 2^32), dan sorteren.
  const segs = dir.segments
    .filter((s) => s.payload.length > 0)
    .map((s) => ({ ...s, rel: (s.seq - isn) >>> 0 }))
    // Segmenten van vóór het begin (rel heel groot) weggooien.
    .filter((s) => s.rel < 0x80000000)
    .sort((x, y) => x.rel - y.rel || x.time - y.time);
  const out: { time: number; data: Buffer }[] = [];
  let next = 0;
  for (const s of segs) {
    const end = s.rel + s.payload.length;
    if (end <= next) continue; // hertransmissie
    // Bij een gat (ontbrekend segment) springen we eroverheen; de framedecoder hersynchroniseert.
    const start = Math.max(0, next - s.rel);
    out.push({ time: s.time, data: s.payload.subarray(start) });
    next = end;
  }
  // Tijdvolgorde herstellen is niet nodig binnen één richting.
  return out;
}

export function readTcpStreams(path: string): TcpStream[] {
  const flows = readSegments(path);
  const streams = new Map<string, TcpStream>();
  for (const dir of flows.values()) {
    const [a, b] = [dir.src, dir.dst].sort() as [string, string];
    const key = `${a}|${b}`;
    let st = streams.get(key);
    if (!st) streams.set(key, (st = { a, b, chunks: [] }));
    const synAck = dir.segments.find((s) => s.syn);
    const reverse = flows.get(`${dir.dst}>${dir.src}`);
    // De server is de kant die een SYN stuurt nadat de andere kant al een SYN stuurde.
    if (synAck && reverse?.segments.some((s) => s.syn && s.time < synAck.time)) st.server = dir.src;
    for (const c of reassemble(dir)) st.chunks.push({ from: dir.src, ...c });
  }
  for (const st of streams.values()) st.chunks.sort((x, y) => x.time - y.time);
  return [...streams.values()];
}

/**
 * Decodeert alle LV1-streams in een capture. Welke kant de LV1 is, bepalen we uit de
 * SYN/SYN-ACK of, als die ontbreekt, uit wie /Notify- of /Aux-berichten stuurt.
 */
export function decodeCapture(path: string): DecodedStream[] {
  const result: DecodedStream[] = [];
  for (const st of readTcpStreams(path)) {
    const decoders = new Map<string, FrameDecoder>([
      [st.a, new FrameDecoder()],
      [st.b, new FrameDecoder()],
    ]);
    const raw: { from: string; time: number; h1: number; h2: number; raw: Buffer; msg: OscMessage }[] = [];
    let decodeErrors = 0;
    for (const c of st.chunks) {
      for (const fr of decoders.get(c.from)!.push(c.data)) {
        try {
          raw.push({ from: c.from, time: c.time, h1: fr.h1, h2: fr.h2, raw: Buffer.from(fr.osc), msg: decodeOsc(fr.osc) });
        } catch {
          decodeErrors++;
        }
      }
    }
    if (raw.length === 0) continue;
    let lv1 = st.server;
    if (!lv1) {
      const notifier = raw.find((r) => /^\/(Notify|Aux)\//.test(r.msg.address));
      lv1 = notifier?.from ?? st.a;
    }
    const client = lv1 === st.a ? st.b : st.a;
    result.push({
      lv1,
      client,
      messages: raw.map((r) => ({
        dir: r.from === lv1 ? 'fromLv1' : 'toLv1',
        time: r.time,
        h1: r.h1,
        h2: r.h2,
        raw: r.raw,
        msg: r.msg,
      })),
      skippedBytes: [...decoders.values()].reduce((n, d) => n + d.skippedBytes, 0),
      decodeErrors,
    });
  }
  return result;
}
