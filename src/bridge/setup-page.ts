/**
 * /setup: uitleg om de app via HTTPS te gebruiken. Telefoons installeren eenmalig de CA van
 * de bridge; daarna werkt https://<bridge>:8443 en kan de app echt op het beginscherm.
 */
export function setupPage(o: { host: string; secure: boolean; httpPort: number; httpsPort?: number; caName?: string }): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const hostname = o.host.replace(/:\d+$/, '');
  const httpsUrl = o.httpsPort ? `https://${hostname}${o.httpsPort === 443 ? '' : `:${o.httpsPort}`}/` : undefined;
  const body = !httpsUrl
    ? `<p>HTTPS staat uit op deze bridge. Start hem zonder <code>--no-https</code> om de app als echte app te installeren.</p>`
    : `
<p>Om de app als echte app op je beginscherm te zetten (ook offline te openen) praat hij via HTTPS
met de bridge. Daarvoor installeer je één keer het certificaat <strong>${esc(o.caName ?? 'LV1 Monitor CA')}</strong>.
Dat certificaat geldt alleen voor apparaten in het lokale netwerk, niet voor websites op internet.</p>

<h2>iPhone / iPad</h2>
<ol>
  <li>Open deze pagina in <strong>Safari</strong> en tik op <a class="btn" href="/lv1-monitor-ca.mobileconfig">Profiel downloaden</a>. Kies <em>Sta toe</em>.</li>
  <li>Instellingen → <em>Profiel gedownload</em> (bovenaan) → <em>Installeer</em>.</li>
  <li>Instellingen → Algemeen → Info → <em>Certificaatvertrouwen­sinstellingen</em> → zet <em>${esc(o.caName ?? 'LV1 Monitor CA')}</em> aan.</li>
  <li>Open <a href="${esc(httpsUrl)}">${esc(httpsUrl)}</a>, tik op Deel → <em>Zet op beginscherm</em>.</li>
</ol>

<h2>Android</h2>
<ol>
  <li>Tik op <a class="btn" href="/lv1-monitor-ca.crt">Certificaat downloaden</a>.</li>
  <li>Instellingen → Beveiliging → Meer → Versleuteling en inloggegevens → <em>Certificaat installeren</em> → <em>CA-certificaat</em> → kies het gedownloade bestand. (De naam van het menu verschilt per merk; zoek op "certificaat".)</li>
  <li>Open <a href="${esc(httpsUrl)}">${esc(httpsUrl)}</a> in Chrome, menu → <em>Toevoegen aan startscherm</em>.</li>
</ol>

<h2>Werkt het?</h2>
<p>${o.secure ? '✅ Je bekijkt deze pagina al via HTTPS: het certificaat is vertrouwd.' : `Open <a href="${esc(httpsUrl)}setup">${esc(httpsUrl)}setup</a>. Zie je geen waarschuwing, dan is het goed.`}</p>
<p class="dim">Zonder certificaat werkt de app ook gewoon via <a href="http://${esc(hostname)}:${o.httpPort}/">http</a>, alleen niet als geïnstalleerde app met offline-werking.</p>`;
  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LV1 Monitor installeren</title>
<style>
  body { font: 16px/1.5 -apple-system, system-ui, sans-serif; background: #111317; color: #e9ecf1; margin: 0; padding: 20px; max-width: 640px; }
  h1 { font-size: 22px; } h2 { font-size: 18px; margin-top: 28px; }
  a { color: #f2b33d; } code { background: #22262e; padding: 1px 5px; border-radius: 4px; }
  .btn { display: inline-block; background: #f2b33d; color: #1a1406; padding: 6px 12px; border-radius: 10px; text-decoration: none; font-weight: 600; }
  li { margin-bottom: 10px; } .dim { color: #8b93a1; }
</style>
</head>
<body>
<h1>LV1 Monitor installeren</h1>
${body}
</body>
</html>
`;
}
