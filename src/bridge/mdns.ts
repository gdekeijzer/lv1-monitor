/**
 * Minimale mDNS/DNS-SD (Bonjour) voor de bridge, zonder bibliotheek: alleen wat nodig is om de
 * bridge bekend te maken als `_lv1monitor._tcp` en om bridges op het netwerk te zoeken.
 *
 * - MdnsAdvertiser beantwoordt vragen naar `_lv1monitor._tcp.local` (en `_services._dns-sd`)
 *   met PTR + SRV + TXT + A, kondigt zich aan bij het starten en zegt gedag bij het stoppen.
 * - browseBridges() stelt de vraag vanaf een losse poort ("legacy unicast"); de antwoorden komen
 *   dan rechtstreeks terug. Zo hoeft de zoeker poort 5353 niet te delen.
 *
 * Zichtbaar met de standaardtools: `dns-sd -B _lv1monitor._tcp` (macOS).
 */
import dgram from 'node:dgram';
import { hostname, networkInterfaces } from 'node:os';

export const SERVICE = '_lv1monitor._tcp.local';
const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const TYPE = { A: 1, PTR: 12, TXT: 16, SRV: 33, ANY: 255 } as const;
const CLASS_IN = 1;
const FLUSH = 0x8000;
const TTL = 120;

// ------------------------------------------------------------------ DNS-berichten

interface Question {
  name: string;
  type: number;
  unicast: boolean;
}

interface Record {
  name: string;
  type: number;
  ttl: number;
  flush?: boolean;
  data: Buffer;
}

interface Packet {
  id: number;
  response: boolean;
  questions: Question[];
  records: (Record & { rdataOffset: number; msg: Buffer })[];
}

function encodeName(name: string): Buffer {
  const parts = name.replace(/\.$/, '').split('.');
  const bufs = parts.map((p) => {
    const b = Buffer.from(p, 'utf8');
    if (b.length > 63) throw new RangeError(`label too long: ${p}`);
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}

function decodeName(msg: Buffer, offset: number): { name: string; end: number } {
  const labels: string[] = [];
  let pos = offset;
  let end = -1;
  for (let jumps = 0; jumps < 32; jumps++) {
    const len = msg[pos];
    if (len === undefined) throw new RangeError('name runs past the end of the message');
    if (len === 0) {
      if (end < 0) end = pos + 1;
      return { name: labels.join('.'), end };
    }
    if ((len & 0xc0) === 0xc0) {
      if (end < 0) end = pos + 2;
      pos = ((len & 0x3f) << 8) | msg[pos + 1]!;
      continue;
    }
    labels.push(msg.toString('utf8', pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  throw new RangeError('too many pointers in name');
}

function encodePacket(p: { id?: number; response: boolean; questions?: Question[]; answers?: Record[]; additionals?: Record[] }): Buffer {
  const qs = p.questions ?? [];
  const an = p.answers ?? [];
  const ad = p.additionals ?? [];
  const head = Buffer.alloc(12);
  head.writeUInt16BE(p.id ?? 0, 0);
  head.writeUInt16BE(p.response ? 0x8400 : 0, 2); // antwoord + authoritative
  head.writeUInt16BE(qs.length, 4);
  head.writeUInt16BE(an.length, 6);
  head.writeUInt16BE(ad.length, 10);
  const parts: Buffer[] = [head];
  for (const q of qs) {
    const t = Buffer.alloc(4);
    t.writeUInt16BE(q.type, 0);
    t.writeUInt16BE(CLASS_IN | (q.unicast ? 0x8000 : 0), 2);
    parts.push(encodeName(q.name), t);
  }
  for (const r of [...an, ...ad]) {
    const t = Buffer.alloc(10);
    t.writeUInt16BE(r.type, 0);
    t.writeUInt16BE(CLASS_IN | (r.flush ? FLUSH : 0), 2);
    t.writeUInt32BE(r.ttl, 4);
    t.writeUInt16BE(r.data.length, 8);
    parts.push(encodeName(r.name), t, r.data);
  }
  return Buffer.concat(parts);
}

function decodePacket(msg: Buffer): Packet {
  if (msg.length < 12) throw new RangeError('too short');
  const id = msg.readUInt16BE(0);
  const flags = msg.readUInt16BE(2);
  const qd = msg.readUInt16BE(4);
  const rr = msg.readUInt16BE(6) + msg.readUInt16BE(8) + msg.readUInt16BE(10);
  let pos = 12;
  const questions: Question[] = [];
  for (let i = 0; i < qd; i++) {
    const n = decodeName(msg, pos);
    pos = n.end;
    questions.push({ name: n.name.toLowerCase(), type: msg.readUInt16BE(pos), unicast: (msg.readUInt16BE(pos + 2) & 0x8000) !== 0 });
    pos += 4;
  }
  const records: Packet['records'] = [];
  for (let i = 0; i < rr; i++) {
    const n = decodeName(msg, pos);
    pos = n.end;
    const type = msg.readUInt16BE(pos);
    const ttl = msg.readUInt32BE(pos + 4);
    const len = msg.readUInt16BE(pos + 8);
    pos += 10;
    records.push({ name: n.name, type, ttl, data: msg.subarray(pos, pos + len), rdataOffset: pos, msg });
    pos += len;
  }
  return { id, response: (flags & 0x8000) !== 0, questions, records };
}

function txtData(txt: { [k: string]: string }): Buffer {
  const entries = Object.entries(txt).map(([k, v]) => Buffer.from(`${k}=${v}`, 'utf8'));
  return Buffer.concat(entries.flatMap((b) => [Buffer.from([Math.min(255, b.length)]), b.subarray(0, 255)]));
}

function parseTxt(data: Buffer): { [k: string]: string } {
  const out: { [k: string]: string } = {};
  let pos = 0;
  while (pos < data.length) {
    const len = data[pos]!;
    const s = data.toString('utf8', pos + 1, pos + 1 + len);
    const i = s.indexOf('=');
    if (i > 0) out[s.slice(0, i)] = s.slice(i + 1);
    pos += 1 + len;
  }
  return out;
}

function localIPv4(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a!.address);
}

/** Instantienaam veilig maken: punten mogen niet in een DNS-label (zonder escapen). */
function instanceLabel(name: string): string {
  return name.replace(/\./g, ' ').slice(0, 63);
}

// ------------------------------------------------------------------ bekendmaken

export interface AdvertiseOptions {
  name: string;
  port: number;
  txt?: { [k: string]: string };
}

export class MdnsAdvertiser {
  private sock?: dgram.Socket;
  private readonly opts: AdvertiseOptions;
  private readonly instance: string;
  private readonly host: string;

  constructor(opts: AdvertiseOptions) {
    this.opts = opts;
    this.instance = `${instanceLabel(opts.name)}.${SERVICE}`;
    const short = hostname().split('.')[0]!.replace(/[^A-Za-z0-9-]/g, '-');
    this.host = `${short}-lv1monitor.local`;
  }

  async start(): Promise<void> {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock = sock;
    sock.on('message', (msg, rinfo) => this.onMessage(msg, rinfo));
    sock.on('error', () => {});
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(MDNS_PORT, () => {
        sock.off('error', reject);
        resolve();
      });
    });
    for (const ip of localIPv4()) {
      try {
        sock.addMembership(MDNS_ADDR, ip);
      } catch {
        /* interface zonder multicast */
      }
    }
    sock.setMulticastTTL(255);
    // Aankondigen (twee keer, zoals RFC 6762 aanraadt).
    this.announce(TTL);
    setTimeout(() => this.announce(TTL), 1000).unref();
  }

  async stop(): Promise<void> {
    const sock = this.sock;
    if (!sock) return;
    this.announce(0); // gedag: TTL 0
    this.sock = undefined;
    await new Promise<void>((r) => setTimeout(r, 50));
    await new Promise<void>((r) => sock.close(() => r()));
  }

  private records(ttl: number): { answers: Record[]; additionals: Record[] } {
    const srv = Buffer.alloc(6);
    srv.writeUInt16BE(0, 0);
    srv.writeUInt16BE(0, 2);
    srv.writeUInt16BE(this.opts.port, 4);
    const a = localIPv4().map((ip) => ({ name: this.host, type: TYPE.A, ttl, flush: true, data: Buffer.from(ip.split('.').map(Number)) }));
    return {
      answers: [{ name: SERVICE, type: TYPE.PTR, ttl, data: encodeName(this.instance) }],
      additionals: [
        { name: this.instance, type: TYPE.SRV, ttl, flush: true, data: Buffer.concat([srv, encodeName(this.host)]) },
        { name: this.instance, type: TYPE.TXT, ttl, flush: true, data: txtData(this.opts.txt ?? {}) },
        ...a,
      ],
    };
  }

  private announce(ttl: number) {
    this.sock?.send(encodePacket({ response: true, ...this.records(ttl) }), MDNS_PORT, MDNS_ADDR);
  }

  private onMessage(msg: Buffer, rinfo: dgram.RemoteInfo) {
    let p: Packet;
    try {
      p = decodePacket(msg);
    } catch {
      return;
    }
    if (p.response) return;
    const service = SERVICE.toLowerCase();
    const wanted = p.questions.filter(
      (q) =>
        q.name === service ||
        q.name === this.instance.toLowerCase() ||
        q.name === this.host.toLowerCase() ||
        (q.name === '_services._dns-sd._udp.local' && q.type === TYPE.PTR),
    );
    if (!wanted.length) return;
    const legacy = rinfo.port !== MDNS_PORT; // vraag vanaf een losse poort: rechtstreeks antwoorden
    let reply: Buffer;
    if (wanted.every((q) => q.name === '_services._dns-sd._udp.local')) {
      reply = encodePacket({
        id: legacy ? p.id : 0,
        response: true,
        questions: legacy ? wanted : [],
        answers: [{ name: '_services._dns-sd._udp.local', type: TYPE.PTR, ttl: TTL, data: encodeName(SERVICE) }],
      });
    } else {
      reply = encodePacket({ id: legacy ? p.id : 0, response: true, questions: legacy ? wanted : [], ...this.records(TTL) });
    }
    if (legacy || wanted.some((q) => q.unicast)) this.sock?.send(reply, rinfo.port, rinfo.address);
    else this.sock?.send(reply, MDNS_PORT, MDNS_ADDR);
  }
}

// ------------------------------------------------------------------ zoeken

export interface FoundBridge {
  name: string;
  /** IP-adres waar het antwoord vandaan kwam. */
  address: string;
  port: number;
  txt: { [k: string]: string };
}

/** Zoekt bridges op het lokale netwerk; geeft na `timeoutMs` alles wat gevonden is. */
export async function browseBridges(timeoutMs = 1500): Promise<FoundBridge[]> {
  const sock = dgram.createSocket({ type: 'udp4' });
  const found = new Map<string, FoundBridge>();
  sock.on('error', () => {});
  sock.on('message', (msg, rinfo) => {
    let p: Packet;
    try {
      p = decodePacket(msg);
    } catch {
      return;
    }
    if (!p.response) return;
    const ptrs = p.records.filter((r) => r.type === TYPE.PTR && r.name.toLowerCase() === SERVICE.toLowerCase());
    for (const ptr of ptrs) {
      const instance = decodeName(ptr.msg, ptr.rdataOffset).name;
      const srv = p.records.find((r) => r.type === TYPE.SRV && r.name.toLowerCase() === instance.toLowerCase());
      const txt = p.records.find((r) => r.type === TYPE.TXT && r.name.toLowerCase() === instance.toLowerCase());
      if (!srv || ptr.ttl === 0) continue;
      const name = instance.slice(0, -(SERVICE.length + 1));
      found.set(`${rinfo.address}:${srv.data.readUInt16BE(4)}`, {
        name,
        address: rinfo.address,
        port: srv.data.readUInt16BE(4),
        txt: txt ? parseTxt(txt.data) : {},
      });
    }
  });
  await new Promise<void>((r) => sock.bind(0, () => r()));
  const query = encodePacket({ id: 0x4c56, response: false, questions: [{ name: SERVICE, type: TYPE.PTR, unicast: true }] });
  const ask = () => {
    for (const ip of localIPv4()) {
      try {
        sock.setMulticastInterface(ip);
        sock.send(query, MDNS_PORT, MDNS_ADDR);
      } catch {
        /* interface weg */
      }
    }
  };
  ask();
  const again = setTimeout(ask, Math.min(500, timeoutMs / 2));
  await new Promise<void>((r) => setTimeout(r, timeoutMs));
  clearTimeout(again);
  sock.close();
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Alleen voor tests. */
export const _dns = { encodePacket, decodePacket, encodeName, decodeName, txtData, parseTxt };
