import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { MdnsAdvertiser, browseBridges, _dns } from '../src/bridge/mdns.ts';

test('DNS-berichten: heen en terug, met naamverwijzing', () => {
  const msg = _dns.encodePacket({
    id: 7,
    response: true,
    questions: [{ name: '_lv1monitor._tcp.local', type: 12, unicast: true }],
    answers: [{ name: '_lv1monitor._tcp.local', type: 12, ttl: 120, data: _dns.encodeName('FOH bridge._lv1monitor._tcp.local') }],
  });
  const p = _dns.decodePacket(msg);
  assert.equal(p.id, 7);
  assert.equal(p.response, true);
  assert.deepEqual(p.questions, [{ name: '_lv1monitor._tcp.local', type: 12, unicast: true }]);
  assert.equal(p.records[0]!.ttl, 120);
  assert.equal(_dns.decodeName(msg, p.records[0]!.rdataOffset).name, 'FOH bridge._lv1monitor._tcp.local');
  // Compressie: verwijzing (0xC0 0x0C) naar de naam in de vraag.
  const ptr = Buffer.concat([msg.subarray(0, 12 + _dns.encodeName('_lv1monitor._tcp.local').length), Buffer.from([0xc0, 0x0c])]);
  assert.equal(_dns.decodeName(ptr, ptr.length - 2).name, '_lv1monitor._tcp.local');
});

test('TXT-gegevens', () => {
  assert.deepEqual(_dns.parseTxt(_dns.txtData({ v: '0.3.0', https: '8443', pin: '1' })), { v: '0.3.0', https: '8443', pin: '1' });
});

test('kapotte berichten gooien netjes een fout', () => {
  assert.throws(() => _dns.decodePacket(Buffer.alloc(5)));
  const loop = Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 0x0c]); // naam wijst naar zichzelf
  assert.throws(() => _dns.decodePacket(loop));
});

const hasLan = Object.values(networkInterfaces())
  .flat()
  .some((a) => a && a.family === 'IPv4' && !a.internal);

test('bekendmaken en vinden op het netwerk', { skip: !hasLan && 'geen netwerk' }, async () => {
  const name = `Test ${process.pid}`;
  const ad = new MdnsAdvertiser({ name, port: 12345, txt: { v: 'test', pin: '0' } });
  await ad.start();
  try {
    const found = await browseBridges(1200);
    const me = found.find((b) => b.name === name);
    assert.ok(me, `niet gevonden in ${JSON.stringify(found)}`);
    assert.equal(me.port, 12345);
    assert.deepEqual(me.txt, { v: 'test', pin: '0' });
  } finally {
    await ad.stop();
  }
});
