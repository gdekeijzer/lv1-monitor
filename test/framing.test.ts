import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFrame, FrameDecoder } from '../src/protocol/framing.ts';
import { encodeOsc } from '../src/protocol/osc.ts';
import { ALL_CAPTURES, capture, mainStream } from './helpers.ts';

test('header is lengte, 2, 0 (big-endian)', () => {
  const osc = encodeOsc('/Set/AuxId', 'i', [8]);
  const f = encodeFrame(osc);
  assert.equal(f.readUInt32BE(0), osc.length);
  assert.equal(f.readUInt32BE(4), 2);
  assert.equal(f.readUInt32BE(8), 0);
  assert.ok(f.subarray(12).equals(osc));
});

test('alle captures: headers zijn altijd (2, 0) en er hoeft niet hersynchroniseerd te worden', () => {
  for (const file of ALL_CAPTURES) {
    for (const st of capture(file)) {
      assert.equal(st.skippedBytes, 0, `${file}: overgeslagen bytes`);
      for (const m of st.messages) assert.deepEqual([m.h1, m.h2], [2, 0], `${file} ${m.msg.address}`);
    }
  }
});

function streamBytes(file: string, dir: 'toLv1' | 'fromLv1'): { bytes: Buffer; osc: Buffer[] } {
  const osc = mainStream(file).messages.filter((m) => m.dir === dir).map((m) => m.raw);
  return { bytes: Buffer.concat(osc.map((o) => encodeFrame(o))), osc };
}

test('decoder levert dezelfde frames, hoe de TCP-brokken ook vallen', () => {
  const { bytes, osc } = streamBytes('01-handshake.pcap', 'fromLv1');
  for (const size of [1, 3, 7, 13, 64, 1000, bytes.length]) {
    const dec = new FrameDecoder();
    const got: Buffer[] = [];
    for (let i = 0; i < bytes.length; i += size) for (const f of dec.push(bytes.subarray(i, i + size))) got.push(Buffer.from(f.osc));
    assert.equal(got.length, osc.length, `brokgrootte ${size}`);
    got.forEach((g, i) => assert.ok(g.equals(osc[i]!), `frame ${i} bij brokgrootte ${size}`));
    assert.equal(dec.pending, 0);
    assert.equal(dec.skippedBytes, 0);
  }
});

test('decoder hersynchroniseert na rommel', () => {
  const { bytes, osc } = streamBytes('03a-send-sweep.pcap', 'toLv1');
  const dec = new FrameDecoder();
  // Midden in een frame beginnen, zoals een capture die halverwege start.
  const frames = dec.push(Buffer.concat([Buffer.from([0, 0, 0, 9, 1, 2, 3, 0xff, 0xff]), bytes.subarray(5)]));
  assert.ok(dec.skippedBytes > 0);
  const lastOsc = osc[osc.length - 1]!;
  assert.ok(frames.length >= osc.length - 1);
  assert.ok(frames[frames.length - 1]!.osc.equals(lastOsc));
});
