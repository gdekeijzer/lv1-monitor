import socket, struct, sys, time, uuid

host, port = sys.argv[1], int(sys.argv[2])
aux, ch, db = int(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5])

def pad(b): return b + b'\0' * ((4 - len(b) % 4) % 4)
def ostr(x): return pad(x.encode() + b'\0')

def msg(path, tags='', *args):
    o = ostr(path) + ostr(',' + tags)
    for t, a in zip(tags, args):
        if t == 'i': o += struct.pack('>i', a)
        elif t == 'd': o += struct.pack('>d', a)
        elif t == 'h': o += struct.pack('>q', a)
        elif t == 's': o += ostr(a)
    return struct.pack('>III', len(o), 2, 0) + o

def rstr(m, o):
    e = m.index(b'\0', o)
    return m[o:e].decode('utf-8', 'replace'), (e + 4) & ~3

def parse(m):
    path, o = rstr(m, 0)
    tags, o = rstr(m, o) if o < len(m) else (',', o)
    args = []
    for t in tags[1:]:
        if t == 'i': args.append(struct.unpack('>i', m[o:o+4])[0]); o += 4
        elif t == 'd': args.append(round(struct.unpack('>d', m[o:o+8])[0], 3)); o += 8
        elif t == 'h': args.append(struct.unpack('>q', m[o:o+8])[0]); o += 8
        elif t == 's': s, o = rstr(m, o); args.append(s)
        elif t == 'b': n = struct.unpack('>i', m[o:o+4])[0]; args.append('<blob %dB>' % n); o += 4 + ((n + 3) & ~3)
        elif t in 'TF': args.append(t == 'T')
        else: break
    return path, tags, args

sock = socket.create_connection((host, port), timeout=5)
buf = b''

def pump(seconds, show=lambda p: True):
    global buf
    end = time.time() + seconds
    sock.settimeout(0.2)
    while time.time() < end:
        try:
            data = sock.recv(65536)
            if not data: print('verbinding gesloten'); return
            buf += data
        except socket.timeout:
            pass
        while len(buf) >= 12:
            n = struct.unpack('>I', buf[:4])[0]
            if len(buf) < 12 + n: break
            path, tags, args = parse(buf[12:12+n]); buf = buf[12+n:]
            if path == '/ping':
                sock.sendall(msg('/pong', 'hi', args[0], args[1]))
            elif show(path):
                print('LV1 ->', path, tags, args[:12])

sock.sendall(msg('/Get/Aux/Tracks'))
sock.sendall(msg('/YourHostIP', 's', host))
sock.sendall(msg('/handshake', 'iii', 1, -1, 0))
sock.sendall(msg('/device_name', 'ss', 'lv1set test', str(uuid.uuid4()).upper()))
pump(1.5, lambda p: p in ('/handshake', '/Notify/ServiceVersion'))
sock.sendall(msg('/Set/AuxId', 'i', aux))
pump(1.0, lambda p: False)
print('Zet kanaal %d op aux %d naar %.1f dB' % (ch, aux, db))
sock.sendall(msg('/Set/Aux/Send/Gain', 'iiid', 0, ch, aux, db))
pump(2.0, lambda p: 'Send' in p)
sock.close()
