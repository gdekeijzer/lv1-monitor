/**
 * LV1-framing over TCP. Per bericht, big-endian:
 *   [uint32 lengte OSC-deel][uint32 = 2][uint32 = 0][OSC-bericht]
 */

export const HEADER_SIZE = 12;
export const HEADER_WORD_1 = 2;
export const HEADER_WORD_2 = 0;
/** Bovengrens voor één frame; grotere lengtes zien we als corrupte data. */
export const MAX_FRAME_SIZE = 5_000_000;

export function encodeFrame(osc: Uint8Array): Buffer {
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt32BE(osc.length, 0);
  header.writeUInt32BE(HEADER_WORD_1, 4);
  header.writeUInt32BE(HEADER_WORD_2, 8);
  return Buffer.concat([header, osc]);
}

export interface Frame {
  /** De twee headerwoorden na de lengte; normaal (2, 0). */
  h1: number;
  h2: number;
  osc: Buffer;
}

/**
 * Streaming-decoder: stop TCP-brokken erin met push(), krijg complete frames terug.
 * Bij onzin (lengte 0, te groot, of OSC-deel begint niet met '/') schuift hij byte voor
 * byte door tot hij weer synchroon loopt; `skippedBytes` telt hoeveel dat kostte.
 */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);
  skippedBytes = 0;

  push(chunk: Uint8Array): Frame[] {
    this.buf = this.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buf, chunk]);
    const frames: Frame[] = [];
    let o = 0;
    while (this.buf.length - o >= HEADER_SIZE + 1) {
      const n = this.buf.readUInt32BE(o);
      if (n === 0 || n > MAX_FRAME_SIZE || this.buf[o + HEADER_SIZE] !== 0x2f) {
        o++;
        this.skippedBytes++;
        continue;
      }
      if (this.buf.length - o < HEADER_SIZE + n) break;
      frames.push({
        h1: this.buf.readUInt32BE(o + 4),
        h2: this.buf.readUInt32BE(o + 8),
        osc: this.buf.subarray(o + HEADER_SIZE, o + HEADER_SIZE + n),
      });
      o += HEADER_SIZE + n;
    }
    // Kopie van de rest, zodat frames niet naar een buffer wijzen die we hergebruiken.
    this.buf = o === 0 ? this.buf : Buffer.from(this.buf.subarray(o));
    return frames;
  }

  /** Aantal bytes dat nog op aanvulling wacht. */
  get pending(): number {
    return this.buf.length;
  }

  reset(): void {
    this.buf = Buffer.alloc(0);
    this.skippedBytes = 0;
  }
}
