/**
 * /setup: uitleg om de app via HTTPS te gebruiken. Telefoons installeren eenmalig de CA van
 * de bridge; daarna werkt https://<bridge>:8443 en kan de app echt op het beginscherm.
 */
export function setupPage(o: { host: string; secure: boolean; httpPort: number; httpsPort?: number; caName?: string }): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const hostname = o.host.replace(/:\d+$/, '');
  const httpsUrl = o.httpsPort ? `https://${hostname}${o.httpsPort === 443 ? '' : `:${o.httpsPort}`}/` : undefined;
  const body = !httpsUrl
    ? `<p>HTTPS is off on this bridge. Start it without <code>--no-https</code> to install the app as a real app.</p>`
    : `
<p>To put the app on your home screen as a real app (one that also opens offline), it talks to the bridge
over HTTPS. For that you install the certificate <strong>${esc(o.caName ?? 'LV1 Monitor CA')}</strong> once.
The certificate is only valid for devices on the local network, not for websites on the internet.</p>

<h2>iPhone / iPad</h2>
<ol>
  <li>Open this page in <strong>Safari</strong> and tap <a class="btn" href="/lv1-monitor-ca.mobileconfig">Download profile</a>. Choose <em>Allow</em>.</li>
  <li>Settings → <em>Profile Downloaded</em> (at the top) → <em>Install</em>.</li>
  <li>Settings → General → About → <em>Certificate Trust Settings</em> → turn on <em>${esc(o.caName ?? 'LV1 Monitor CA')}</em>.</li>
  <li>Open <a href="${esc(httpsUrl)}">${esc(httpsUrl)}</a>, tap Share → <em>Add to Home Screen</em>.</li>
</ol>

<h2>Android</h2>
<ol>
  <li>Tap <a class="btn" href="/lv1-monitor-ca.crt">Download certificate</a>.</li>
  <li>Settings → Security → More → Encryption &amp; credentials → <em>Install a certificate</em> → <em>CA certificate</em> → choose the downloaded file. (Menu names differ per brand; search for "certificate".)</li>
  <li>Open <a href="${esc(httpsUrl)}">${esc(httpsUrl)}</a> in Chrome, menu → <em>Add to Home screen</em>.</li>
</ol>

<h2>Does it work?</h2>
<p>${o.secure ? '✅ You are already viewing this page over HTTPS: the certificate is trusted.' : `Open <a href="${esc(httpsUrl)}setup">${esc(httpsUrl)}setup</a>. If you see no warning, you're all set.`}</p>
<p class="dim">Without the certificate the app also works over <a href="http://${esc(hostname)}:${o.httpPort}/">http</a>, just not as an installed app that opens offline.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Install LV1 Monitor</title>
<style>
  body { font: 16px/1.5 -apple-system, system-ui, sans-serif; background: #111317; color: #e9ecf1; margin: 0; padding: 20px; max-width: 640px; }
  h1 { font-size: 22px; } h2 { font-size: 18px; margin-top: 28px; }
  a { color: #f2b33d; } code { background: #22262e; padding: 1px 5px; border-radius: 4px; }
  .btn { display: inline-block; background: #f2b33d; color: #1a1406; padding: 6px 12px; border-radius: 10px; text-decoration: none; font-weight: 600; }
  li { margin-bottom: 10px; } .dim { color: #8b93a1; }
</style>
</head>
<body>
<h1>Install LV1 Monitor</h1>
${body}
</body>
</html>
`;
}
