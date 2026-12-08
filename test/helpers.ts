import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { decodeCapture, type DecodedStream } from '../tools/pcap.ts';

export const RESEARCH = fileURLToPath(new URL('../research/', import.meta.url));

export const ALL_CAPTURES = readdirSync(RESEARCH)
  .filter((f) => f.endsWith('.pcap'))
  .sort();

const cache = new Map<string, DecodedStream[]>();

/** Alle LV1-streams in research/<name>, gecachet over tests heen. */
export function capture(name: string): DecodedStream[] {
  let c = cache.get(name);
  if (!c) cache.set(name, (c = decodeCapture(join(RESEARCH, name))));
  return c;
}

/** De stream met de meeste berichten (meestal de interessante). */
export function mainStream(name: string): DecodedStream {
  return capture(name).reduce((a, b) => (b.messages.length > a.messages.length ? b : a));
}
