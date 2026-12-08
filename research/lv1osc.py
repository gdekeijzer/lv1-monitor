import sys, struct, os

LV1PORT = os.environ.get('PORT', '65348')
SHOW_ALL = '--all' in sys.argv
NOISE = ('/ping', '/pong', '/Notify/TempoBlink', '/MT/Status', '/MT/AIO')
MAX_ARGS = 24

def rstr(m, o):
    e = m.index(b'\0', o)
    return m[o:e].decode('utf-8', 'replace'), (e + 4) & ~3

def parse(m):
    path, o = rstr(m, 0)
    if o >= len(m):
        return path, '', []
    tags, o = rstr(m, o)
    args = []
    for t in tags[1:]:
        if t == 'i': args.append(struct.unpack('>i', m[o:o+4])[0]); o += 4
        elif t == 'f': args.append(round(struct.unpack('>f', m[o:o+4])[0], 4)); o += 4
        elif t == 'h': args.append(struct.unpack('>q', m[o:o+8])[0]); o += 8
        elif t == 'd': args.append(round(struct.unpack('>d', m[o:o+8])[0], 4)); o += 8
        elif t == 's': s, o = rstr(m, o); args.append(s)
        elif t == 'b':
            n = struct.unpack('>i', m[o:o+4])[0]
            args.append('<blob %dB %r>' % (n, m[o+4:o+4+min(n, 80)]))
            o += 4 + ((n + 3) & ~3)
        elif t == 'T': args.append(True)
        elif t == 'F': args.append(False)
        elif t == 'N': args.append(None)
        else: args.append('?' + t); break
    return path, tags, args

def out(d, h1, h2, m):
    try:
        path, tags, args = parse(m)
    except Exception as e:
        print(d, 'PARSE-FOUT', e, m[:40]); return
    if not SHOW_ALL and path in NOISE:
        return
    hdr = '' if (h1, h2) == (2, 0) else ' [hdr %d,%d]' % (h1, h2)
    more = ' …(+%d)' % (len(args) - MAX_ARGS) if len(args) > MAX_ARGS else ''
    print('%-12s %s %s %s%s%s' % (d, path, tags, args[:MAX_ARGS], more, hdr))

names = {0: 'node0', 1: 'node1'}
bufs = {0: b'', 1: b''}
skipped = {0: 0, 1: 0}
for line in sys.stdin:
    if line.startswith('Node '):
        idx = int(line.split()[1].rstrip(':'))
        addr = line.split()[2]
        names[idx] = 'LV1' if addr.endswith(':' + LV1PORT) else 'client'
        continue
    if not line.strip() or line.startswith(('=', 'Follow', 'Filter')):
        continue
    node = 1 if line.startswith('\t') else 0
    try:
        bufs[node] += bytes.fromhex(line.strip())
    except ValueError:
        continue
    d = names[node] + '->' + names[1 - node]
    b = bufs[node]
    while len(b) >= 13:
        n, h1, h2 = struct.unpack('>III', b[:12])
        if n == 0 or n > 5_000_000 or b[12] != 0x2f:
            b = b[1:]; skipped[node] += 1
            continue
        if len(b) < 12 + n:
            break
        out(d, h1, h2, b[12:12+n])
        b = b[12+n:]
    bufs[node] = b
if any(skipped.values()):
    print('# overgeslagen bytes (resync):', {names[k]: v for k, v in skipped.items()})
