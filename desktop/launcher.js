// Startscherm van de desktop-app: bridge hier starten of verbinden met een bridge elders.
const api = window.lv1desktop;
const $ = (id) => document.getElementById(id);

const fields = ['lv1', 'httpPort', 'httpsPort', 'pin', 'name'];

function showError(id, msg) {
  const el = $(id);
  el.hidden = !msg;
  el.textContent = msg ? String(msg).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '';
}

function readForm() {
  return {
    lv1: $('lv1').value.trim(),
    httpPort: Number($('httpPort').value) || 8080,
    httpsPort: Number($('httpsPort').value) || 8443,
    https: $('https').checked,
    pin: $('pin').value,
    name: $('name').value.trim(),
  };
}

function duration(sec) {
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} u ${m % 60} min`;
}

function adminUrl(host, port) {
  return `http://${host}:${port}/admin`;
}

// ------------------------------------------------------------------ lokale bridge

let lastStatus = null;

function render(st) {
  lastStatus = st;
  const running = !!st?.running;
  $('start-form').hidden = running;
  $('running').hidden = !running;
  if (!running) return;
  const d = st.detail;
  const lv1 = d?.lv1;
  const ready = lv1?.status === 'ready';
  $('lv1-led').className = `led ${ready ? 'ok' : 'warn'}`;
  $('lv1-text').textContent = `${st.lv1}${lv1?.port ? `:${lv1.port}` : ''}`;
  $('lv1-detail').textContent = ready
    ? `verbonden · ${lv1.version ?? ''}${lv1.scene ? ` · scene "${lv1.scene}"` : ''}`
    : `${lv1?.status ?? 'starten'}${st.lv1Port ? '' : ' · poort zoeken'}`;
  $('bridge-text').textContent = st.name;
  $('bridge-detail').textContent =
    `HTTP :${st.httpPort}${st.httpsPort ? ` · HTTPS :${st.httpsPort}` : ''} · ${st.pinRequired ? 'met pincode' : 'zonder pincode'}` +
    (d ? ` · ${d.clients} verbonden · ${d.auxes.length} mix${d.auxes.length === 1 ? '' : 'en'} open · ${duration(d.uptimeSec)}` : '');
}

function addLog(e) {
  const log = $('log');
  const line = document.createElement('div');
  line.className = `log-line ${e.level}`;
  const t = new Date(e.time);
  const p = (n) => String(n).padStart(2, '0');
  line.textContent = `${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}  ${e.line}`;
  log.appendChild(line);
  while (log.children.length > 200) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

async function refresh() {
  try {
    render(await api.status());
  } catch {
    /* venster wordt gesloten */
  }
}

$('start-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  showError('local-error', '');
  $('start').disabled = true;
  $('start').textContent = 'Starten…';
  try {
    $('log').textContent = '';
    render(await api.start(readForm()));
    for (const e of await api.logs()) addLog(e);
  } catch (err) {
    showError('local-error', err.message);
  } finally {
    $('start').disabled = false;
    $('start').textContent = 'Bridge starten';
  }
});

$('stop').addEventListener('click', async () => {
  if (!confirm('Bridge stoppen? Telefoons verliezen de verbinding.')) return;
  render(await api.stop());
});

$('open-local').addEventListener('click', () => {
  if (lastStatus?.httpPort) api.open(adminUrl('localhost', lastStatus.httpPort));
});

$('find').addEventListener('click', async () => {
  const host = $('lv1').value.trim();
  if (!host) return;
  $('find-result').textContent = 'Zoeken naar de LV1…';
  try {
    const port = await api.findLv1(host);
    $('find-result').textContent = port ? `LV1 gevonden op poort ${port}.` : 'Geen LV1 gevonden op dit adres. Staat eMotion LV1 aan?';
  } catch (err) {
    $('find-result').textContent = String(err.message);
  }
});

$('https').addEventListener('change', () => ($('httpsPort').disabled = !$('https').checked));

// ------------------------------------------------------------------ andere bridges

async function browse() {
  let list = [];
  try {
    list = await api.browse();
  } catch {
    return;
  }
  const ul = $('found');
  ul.textContent = '';
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = 'Geen bridges gevonden. Vul hieronder een adres in.';
    ul.appendChild(li);
  }
  for (const b of list) {
    const li = document.createElement('li');
    const info = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = b.name;
    const sub = document.createElement('small');
    const local = lastStatus?.running && lastStatus.httpPort === b.port && b.txt && lastStatus.name === b.name;
    sub.textContent = `${b.address}:${b.port}${b.txt?.v ? ` · versie ${b.txt.v}` : ''}${b.txt?.pin === '1' ? ' · pincode' : ''}${local ? ' · deze computer' : ''}`;
    info.append(name, sub);
    const btn = document.createElement('button');
    btn.textContent = 'Verbinden';
    btn.addEventListener('click', () => connect(`${b.address}:${b.port}`));
    li.append(info, btn);
    ul.appendChild(li);
  }
}

async function connect(addr) {
  showError('remote-error', '');
  const m = /^\s*([^\s:/]+)(?::(\d+))?\s*$/.exec(addr);
  if (!m) return showError('remote-error', 'Vul een adres in als 192.168.8.20:8080.');
  const url = adminUrl(m[1], m[2] ?? '8080');
  try {
    // Eerst kijken of daar een bridge antwoordt, dan pas wisselen.
    const res = await fetch(url.replace(/\/admin$/, '/health'), { signal: AbortSignal.timeout(2500) });
    if (!res.ok) throw new Error();
  } catch {
    return showError('remote-error', `Geen bridge bereikbaar op ${m[1]}:${m[2] ?? '8080'}.`);
  }
  await api.setSettings({ remote: `${m[1]}:${m[2] ?? '8080'}` });
  api.open(url);
}

$('remote-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  connect($('remote-addr').value);
});

// ------------------------------------------------------------------ start

(async () => {
  const s = await api.getSettings();
  for (const f of fields) $(f).value = s[f] ?? '';
  $('https').checked = s.https;
  $('httpsPort').disabled = !s.https;
  $('remote-addr').value = s.remote ?? '';
  api.onLog(addLog);
  await refresh();
  if (lastStatus?.running) for (const e of await api.logs()) addLog(e);
  setInterval(refresh, 1000);
  browse();
  setInterval(browse, 6000);
})();
