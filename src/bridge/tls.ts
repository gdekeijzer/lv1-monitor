/**
 * Eigen HTTPS voor de bridge, zonder internet: een lokale certificaatautoriteit (CA) die één
 * keer gemaakt wordt en op elke telefoon geïnstalleerd, plus een servercertificaat voor de
 * adressen van deze Mac. Komt er een IP-adres bij (andere router, DHCP), dan maakt de bridge
 * bij het starten een nieuw servercertificaat; de CA blijft, dus telefoons hoeven niets opnieuw.
 *
 * Gebruikt `openssl` van het systeem (macOS: LibreSSL). Eisen van iOS voor TLS-certificaten:
 * RSA ≥ 2048, SHA-256, namen in subjectAltName, extendedKeyUsage serverAuth, ≤ 825 dagen geldig
 * (wij nemen 397 dagen en vernieuwen 30 dagen voor het einde).
 */
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';

export interface TlsMaterial {
  key: Buffer;
  cert: Buffer;
  /** CA-certificaat (PEM en DER), om op telefoons te installeren. */
  caPem: string;
  caDer: Buffer;
  caName: string;
  /** Namen en IP-adressen waarvoor het servercertificaat geldt. */
  names: string[];
  ips: string[];
}

const SERVER_DAYS = 397;
const RENEW_BEFORE_MS = 30 * 24 * 3600 * 1000;

/** Namen en IPv4-adressen van deze machine, plus extra namen. */
export function localIdentity(extra: string[] = []): { names: string[]; ips: string[] } {
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) ips.add(a.address);
  }
  const host = hostname().toLowerCase();
  const short = host.split('.')[0]!;
  const names = new Set(['localhost', host, `${short}.local`, ...extra.map((x) => x.toLowerCase())]);
  return { names: [...names].filter(Boolean), ips: [...ips] };
}

function openssl(args: string[], cwd: string) {
  execFileSync('openssl', args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Maakt of hergebruikt de CA en het servercertificaat in `dir`. Gooit als openssl ontbreekt of faalt. */
export function ensureTls(dir: string, want: { names: string[]; ips: string[] }, log: (line: string) => void = () => {}): TlsMaterial {
  mkdirSync(dir, { recursive: true });
  const p = (f: string) => join(dir, f);

  if (!existsSync(p('ca.key')) || !existsSync(p('ca.crt'))) {
    const caName = `LV1 Monitor CA (${hostname().split('.')[0]})`;
    writeFileSync(
      p('ca.cnf'),
      [
        '[req]',
        'distinguished_name = dn',
        'prompt = no',
        '[dn]',
        `CN = ${caName}`,
        'O = LV1 Monitor',
        '[v3_ca]',
        'basicConstraints = critical, CA:TRUE, pathlen:0',
        'keyUsage = critical, keyCertSign, cRLSign',
        'subjectKeyIdentifier = hash',
        // Alleen lokale namen en privé-adressen: met deze CA kan niemand een echte website nadoen,
        // ook niet als de sleutel uitlekt.
        `nameConstraints = critical, ${constraints(want.names)}`,
        '',
      ].join('\n'),
    );
    openssl(
      ['req', '-x509', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650', '-keyout', 'ca.key', '-out', 'ca.crt', '-config', 'ca.cnf', '-extensions', 'v3_ca'],
      dir,
    );
    chmodSync(p('ca.key'), 0o600);
    writeFileSync(p('ca-names.json'), JSON.stringify(want.names.filter((n) => !caPermits(n))));
    rmSync(p('server.crt'), { force: true }); // nieuwe CA: ook een nieuw servercertificaat
    log(`TLS: nieuwe CA "${caName}" gemaakt in ${dir}; installeer die op elke telefoon (zie /setup)`);
  }

  const caPem = readFileSync(p('ca.crt'), 'utf8');
  const ca = new X509Certificate(caPem);

  // Alleen wat de CA mag ondertekenen; de rest zou de telefoon toch weigeren.
  let caExtra: string[] = [];
  try {
    caExtra = JSON.parse(readFileSync(p('ca-names.json'), 'utf8')) as string[];
  } catch {
    /* CA van vóór de naambeperking */
  }
  const names = want.names.filter((n) => caPermits(n) || caExtra.includes(n));
  const ips = want.ips.filter(isPrivateIp);
  const skipped = [...want.names.filter((n) => !names.includes(n)), ...want.ips.filter((ip) => !ips.includes(ip))];
  if (skipped.length) log(`TLS: ${skipped.join(', ')} valt buiten de CA (alleen lokale namen en privé-adressen); overgeslagen`);
  want = { names, ips };

  if (!serverCertOk(p('server.crt'), p('server.key'), ca, want)) {
    const first = want.names.find((n) => n !== 'localhost') ?? 'localhost';
    const san = [...want.names.map((n) => `DNS:${n}`), ...want.ips.map((ip) => `IP:${ip}`)].join(',');
    writeFileSync(
      p('server.ext'),
      [
        'basicConstraints = CA:FALSE',
        'keyUsage = critical, digitalSignature, keyEncipherment',
        'extendedKeyUsage = serverAuth',
        `subjectAltName = ${san}`,
        'subjectKeyIdentifier = hash',
        'authorityKeyIdentifier = keyid',
        '',
      ].join('\n'),
    );
    openssl(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-keyout', 'server.key', '-out', 'server.csr', '-subj', `/CN=${first}/O=LV1 Monitor`], dir);
    chmodSync(p('server.key'), 0o600);
    openssl(
      ['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-sha256', '-days', String(SERVER_DAYS), '-out', 'server.crt', '-extfile', 'server.ext'],
      dir,
    );
    rmSync(p('server.csr'), { force: true });
    log(`TLS: servercertificaat voor ${[...want.names, ...want.ips].join(', ')}`);
  }

  return {
    key: readFileSync(p('server.key')),
    cert: readFileSync(p('server.crt')),
    caPem,
    caDer: ca.raw,
    caName: ca.subject.match(/CN=([^\n]+)/)?.[1] ?? 'LV1 Monitor CA',
    names: want.names,
    ips: want.ips,
  };
}

const LOCAL_DOMAINS = ['localhost', 'local', 'lan', 'home', 'internal', 'home.arpa'];
const PRIVATE_NETS = ['127.0.0.0/255.0.0.0', '10.0.0.0/255.0.0.0', '172.16.0.0/255.240.0.0', '192.168.0.0/255.255.0.0', '169.254.0.0/255.255.0.0'];

function isPrivateIp(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

function constraints(names: string[]): string {
  // Extra namen (bijv. via --tls-host) die niet onder een lokaal domein vallen, mogen ook.
  const extra = names.filter((n) => !LOCAL_DOMAINS.some((d) => n === d || n.endsWith(`.${d}`)));
  return [...LOCAL_DOMAINS, ...extra].map((d) => `permitted;DNS:${d}`).concat(PRIVATE_NETS.map((n) => `permitted;IP:${n}`)).join(', ');
}

/** Dekt de CA (naambeperking) deze namen en adressen? Anders weigeren telefoons het servercertificaat. */
function caPermits(name: string): boolean {
  return LOCAL_DOMAINS.some((d) => name === d || name.endsWith(`.${d}`));
}

/** Bestaat het servercertificaat, is het van deze CA, nog lang genoeg geldig en dekt het alle adressen? */
function serverCertOk(certFile: string, keyFile: string, ca: X509Certificate, want: { names: string[]; ips: string[] }): boolean {
  if (!existsSync(certFile) || !existsSync(keyFile)) return false;
  try {
    const cert = new X509Certificate(readFileSync(certFile));
    if (!cert.checkIssued(ca) || !cert.verify(ca.publicKey)) return false;
    if (new Date(cert.validTo).getTime() - Date.now() < RENEW_BEFORE_MS) return false;
    const san = (cert.subjectAltName ?? '').split(', ');
    return want.names.every((n) => san.includes(`DNS:${n}`)) && want.ips.every((ip) => san.includes(`IP Address:${ip}`));
  } catch {
    return false;
  }
}

/** iOS-configuratieprofiel met de CA (installeren via Safari, daarna vertrouwen aanzetten). */
export function mobileconfig(t: Pick<TlsMaterial, 'caDer' | 'caName'>): string {
  // Vaste UUID's per CA, zodat opnieuw installeren het bestaande profiel vervangt.
  const uuid = (seed: string) => {
    const h = createHash('sha256').update(seed).update(t.caDer).digest('hex').toUpperCase();
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const b64 = t.caDer.toString('base64').replace(/.{1,64}/g, (l) => `\t\t\t${l}\n`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>PayloadCertificateFileName</key>
			<string>lv1-monitor-ca.cer</string>
			<key>PayloadContent</key>
			<data>
${b64}			</data>
			<key>PayloadDisplayName</key>
			<string>${esc(t.caName)}</string>
			<key>PayloadIdentifier</key>
			<string>nl.lv1monitor.ca.cert</string>
			<key>PayloadType</key>
			<string>com.apple.security.root</string>
			<key>PayloadUUID</key>
			<string>${uuid('cert')}</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>PayloadDescription</key>
	<string>Vertrouwt de bridge van LV1 Monitor, zodat de app via HTTPS werkt.</string>
	<key>PayloadDisplayName</key>
	<string>LV1 Monitor</string>
	<key>PayloadIdentifier</key>
	<string>nl.lv1monitor.ca</string>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>${uuid('profile')}</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
</dict>
</plist>
`;
}
