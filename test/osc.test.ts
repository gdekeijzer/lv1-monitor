import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeOsc, encodeOsc, OscError } from '../src/protocol/osc.ts';
import { ALL_CAPTURES, capture } from './helpers.ts';

test('encode/decode van alle typen', () => {
  const blob = new Uint8Array([1, 2, 3, 4, 5]);
  const buf = encodeOsc('/x', 'ihfdsbTFN', [-7, 123456789012345n, 1.5, -144, 'héllo', blob, true, false, null]);
  assert.equal(buf.length % 4, 0);
  const m = decodeOsc(buf);
  assert.equal(m.address, '/x');
  assert.equal(m.types, 'ihfdsbTFN');
  assert.deepEqual(m.args, [-7, 123456789012345n, 1.5, -144, 'héllo', blob, true, false, null]);
});

test('string-uitlijning: lengte deelbaar door 4 krijgt 4 nullen', () => {
  // "/abc" is 4 tekens -> 4 + 4 nullen = 8 bytes; ",i" -> 4 bytes; int -> 4.
  const buf = encodeOsc('/abc', 'i', [1]);
  assert.equal(buf.length, 16);
  assert.deepEqual([...buf.subarray(4, 8)], [0, 0, 0, 0]);
});

test('bericht zonder typetags (zoals /Get/Aux/Tracks)', () => {
  assert.deepEqual(decodeOsc(Buffer.from('/Get/Aux/Tracks\0', 'latin1')), { address: '/Get/Aux/Tracks', types: '', args: [] });
});

test('kapotte data geeft OscError', () => {
  assert.throws(() => decodeOsc(Buffer.from('geen-slash\0\0')), OscError);
  assert.throws(() => decodeOsc(encodeOsc('/x', 'd', [1]).subarray(0, 12)), OscError);
  assert.throws(() => encodeOsc('/x', 'ii', [1]), OscError);
});

for (const file of ALL_CAPTURES) {
  test(`${file}: elk bericht decodeert en codeert byte-exact terug`, () => {
    let n = 0;
    for (const st of capture(file)) {
      assert.equal(st.decodeErrors, 0, 'decodeerfouten');
      for (const cm of st.messages) {
        const re = encodeOsc(cm.msg.address, cm.msg.types, cm.msg.args);
        assert.ok(re.equals(cm.raw), `${cm.msg.address} wijkt af`);
        n++;
      }
    }
    assert.ok(n > 0);
  });
}
