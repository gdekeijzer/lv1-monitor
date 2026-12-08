/**
 * Toont de LV1-berichten in een capture, zoals research/lv1osc.py maar zonder tshark.
 *   node tools/pcapdump.ts research/01-handshake.pcap [--all] [--filter /Notify/Sends] [--max 24]
 */
import { decodeCapture } from './pcap.ts';
import { formatOsc } from '../src/protocol/osc.ts';

const NOISE = new Set(['/ping', '/pong', '/Notify/TempoBlink', '/MT/Status', '/MT/AIO']);
const argv = process.argv.slice(2);
const all = argv.includes('--all');
const fi = argv.indexOf('--filter');
const filter = fi >= 0 ? argv[fi + 1] : undefined;
const mi = argv.indexOf('--max');
const maxArgs = mi >= 0 ? Number(argv[mi + 1]) : 24;
const files = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--filter' && argv[i - 1] !== '--max');

for (const file of files) {
  for (const st of decodeCapture(file)) {
    console.log(`# ${file}: LV1 ${st.lv1} <-> client ${st.client}, ${st.messages.length} berichten`);
    const t0 = st.messages[0]?.time ?? 0;
    for (const m of st.messages) {
      if (!all && NOISE.has(m.msg.address)) continue;
      if (filter && !m.msg.address.includes(filter)) continue;
      const hdr = m.h1 === 2 && m.h2 === 0 ? '' : ` [hdr ${m.h1},${m.h2}]`;
      const dir = m.dir === 'toLv1' ? 'client->LV1' : 'LV1->client';
      console.log(`${(m.time - t0).toFixed(3).padStart(8)} ${dir} ${formatOsc(m.msg, maxArgs)}${hdr}`);
    }
    if (st.skippedBytes || st.decodeErrors)
      console.log(`# overgeslagen bytes: ${st.skippedBytes}, decodeerfouten: ${st.decodeErrors}`);
  }
}
