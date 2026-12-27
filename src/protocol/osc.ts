/**
 * OSC 1.0 encode/decode, beperkt tot de typen die LV1 gebruikt:
 *   i int32, h int64, f float32, d float64, s string, b blob, T/F/N (zonder data).
 * Alles big-endian. Strings en blobs worden op 4 bytes uitgelijnd.
 */

export type OscArg = number | bigint | string | boolean | null | Uint8Array;

export interface OscMessage {
  address: string;
  /** Typetags zonder de leidende komma, bijv. "iiid". */
  types: string;
  args: OscArg[];
}

export class OscError extends Error {}

const textDecoder = new TextDecoder('utf-8');

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function encodedStringLength(s: string): number {
  return pad4(Buffer.byteLength(s, 'utf8') + 1);
}

function writeString(buf: Buffer, offset: number, s: string): number {
  const n = buf.write(s, offset, 'utf8');
  const end = offset + pad4(n + 1);
  buf.fill(0, offset + n, end);
  return end;
}

function readString(buf: Uint8Array, offset: number): [string, number] {
  const end = buf.indexOf(0, offset);
  if (end < 0) throw new OscError(`unterminated string at offset ${offset}`);
  const s = textDecoder.decode(buf.subarray(offset, end));
  // Na de nul nog opvullen tot een veelvoud van 4 (gerekend vanaf het begin van het bericht).
  return [s, pad4(end + 1)];
}

function argSize(t: string, a: OscArg): number {
  switch (t) {
    case 'i':
    case 'f':
      return 4;
    case 'h':
    case 'd':
      return 8;
    case 's':
      return encodedStringLength(String(a));
    case 'b':
      return 4 + pad4((a as Uint8Array).length);
    case 'T':
    case 'F':
    case 'N':
      return 0;
    default:
      throw new OscError(`unknown type tag '${t}'`);
  }
}

/** Codeert één OSC-bericht. `types` en `args` moeten één-op-één overeenkomen (T/F/N tellen ook als arg). */
export function encodeOsc(address: string, types = '', args: readonly OscArg[] = []): Buffer {
  if (types.length !== args.length) {
    throw new OscError(`${address}: ${types.length} type tags but ${args.length} arguments`);
  }
  let size = encodedStringLength(address) + encodedStringLength(',' + types);
  for (let i = 0; i < types.length; i++) size += argSize(types[i]!, args[i]!);

  const buf = Buffer.alloc(size);
  let o = writeString(buf, 0, address);
  o = writeString(buf, o, ',' + types);
  for (let i = 0; i < types.length; i++) {
    const t = types[i]!;
    const a = args[i]!;
    switch (t) {
      case 'i':
        buf.writeInt32BE(Number(a), o);
        o += 4;
        break;
      case 'f':
        buf.writeFloatBE(Number(a), o);
        o += 4;
        break;
      case 'h':
        buf.writeBigInt64BE(typeof a === 'bigint' ? a : BigInt(a as number), o);
        o += 8;
        break;
      case 'd':
        buf.writeDoubleBE(Number(a), o);
        o += 8;
        break;
      case 's':
        o = writeString(buf, o, String(a));
        break;
      case 'b': {
        const blob = a as Uint8Array;
        buf.writeInt32BE(blob.length, o);
        buf.set(blob, o + 4);
        o += 4 + pad4(blob.length);
        break;
      }
      case 'T':
        if (a !== true) throw new OscError(`${address}: tag T expects true`);
        break;
      case 'F':
        if (a !== false) throw new OscError(`${address}: tag F expects false`);
        break;
      case 'N':
        break;
    }
  }
  return buf;
}

/** Decodeert één OSC-bericht (zonder LV1-framing). Gooit OscError bij kapotte data. */
export function decodeOsc(data: Uint8Array): OscMessage {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const [address, afterAddr] = readString(buf, 0);
  if (!address.startsWith('/')) throw new OscError(`invalid address '${address}'`);
  if (afterAddr >= buf.length) return { address, types: '', args: [] };

  const [tagString, start] = readString(buf, afterAddr);
  if (!tagString.startsWith(',')) throw new OscError(`${address}: type tags without comma`);
  const types = tagString.slice(1);
  const args: OscArg[] = [];
  let o = start;
  const need = (n: number, t: string) => {
    if (o + n > buf.length) throw new OscError(`${address}: not enough data for '${t}' at offset ${o}`);
  };
  for (const t of types) {
    switch (t) {
      case 'i':
        need(4, t);
        args.push(buf.readInt32BE(o));
        o += 4;
        break;
      case 'f':
        need(4, t);
        args.push(buf.readFloatBE(o));
        o += 4;
        break;
      case 'h':
        need(8, t);
        args.push(buf.readBigInt64BE(o));
        o += 8;
        break;
      case 'd':
        need(8, t);
        args.push(buf.readDoubleBE(o));
        o += 8;
        break;
      case 's': {
        const [s, next] = readString(buf, o);
        args.push(s);
        o = next;
        break;
      }
      case 'b': {
        need(4, t);
        const n = buf.readInt32BE(o);
        if (n < 0) throw new OscError(`${address}: negative blob length`);
        need(4 + n, t);
        args.push(new Uint8Array(buf.subarray(o + 4, o + 4 + n)));
        o += 4 + pad4(n);
        break;
      }
      case 'T':
        args.push(true);
        break;
      case 'F':
        args.push(false);
        break;
      case 'N':
        args.push(null);
        break;
      default:
        throw new OscError(`${address}: unknown type tag '${t}'`);
    }
  }
  return { address, types, args };
}

/** Compacte weergave voor logs. */
export function formatOsc(m: OscMessage, maxArgs = 16): string {
  const shown = m.args.slice(0, maxArgs).map((a) => {
    if (a instanceof Uint8Array) return `<blob ${a.length}B>`;
    if (typeof a === 'number' && !Number.isInteger(a)) return String(Math.round(a * 1000) / 1000);
    if (typeof a === 'string') return JSON.stringify(a);
    return String(a);
  });
  const more = m.args.length > maxArgs ? ` …(+${m.args.length - maxArgs})` : '';
  return `${m.address} ,${m.types} [${shown.join(', ')}]${more}`;
}
