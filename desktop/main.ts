/**
 * Desktop-app (Electron): Bridge + Admin in één. Het startscherm (launcher.html) start de
 * bridge op deze computer of verbindt met een bridge elders op het netwerk; daarna opent de
 * admin van die bridge in hetzelfde venster.
 *
 * Bouwen en starten: `npm run desktop` (bouwt web/dist en dit bestand met esbuild).
 */
import { app, BrowserWindow, ipcMain, Menu, shell, type IpcMainInvokeEvent } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BridgeService, type BridgeServiceOptions } from '../src/bridge/service.ts';
import { browseBridges } from '../src/bridge/mdns.ts';
import { findLv1Port } from '../src/protocol/discover.ts';

const here = dirname(fileURLToPath(import.meta.url)); // desktop/dist
const root = join(here, '..', '..');
const launcherFile = join(here, '..', 'launcher.html');

interface Settings {
  lv1: string;
  httpPort: number;
  httpsPort: number;
  https: boolean;
  pin: string;
  name: string;
  /** Laatst gebruikte externe bridge, bijv. "192.168.8.20:8080". */
  remote: string;
}

const DEFAULTS: Settings = { lv1: '', httpPort: 8080, httpsPort: 8443, https: true, pin: '', name: '', remote: '' };
const settingsFile = () => join(app.getPath('userData'), 'settings.json');

function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(s: Settings) {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}

// Voor tests: aparte instellingen en gegevens (LV1_USER_DATA, LV1_DATA_DIR).
if (process.env.LV1_USER_DATA) app.setPath('userData', process.env.LV1_USER_DATA);

/** Gegevens (groepen, shows, certificaten): in de repo bij ontwikkelen, anders bij de app. */
const dataDir = () =>
  process.env.LV1_DATA_DIR ?? (app.isPackaged ? join(app.getPath('userData'), 'data') : join(root, 'data'));

let win: BrowserWindow | undefined;
let service: BridgeService | undefined;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#0c0d10',
    title: 'LV1 Monitor',
    webPreferences: { preload: join(here, '..', 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(launcherFile);
  // Links naar buiten (bijv. /setup in een nieuw venster) in de gewone browser openen.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => (win = undefined));
}

function home() {
  if (win) void win.loadFile(launcherFile);
  else createWindow();
}

/** Alleen het startscherm (lokaal bestand) mag de bridge bedienen; de admin-pagina's niet. */
function fromLauncher(e: IpcMainInvokeEvent) {
  const url = e.senderFrame?.url ?? '';
  if (!url.startsWith('file:')) throw new Error('niet toegestaan vanaf deze pagina');
}

function statusOf() {
  return service ? service.status() : null;
}

ipcMain.handle('settings:get', (e) => (fromLauncher(e), loadSettings()));
ipcMain.handle('settings:set', (e, s: Partial<Settings>) => {
  fromLauncher(e);
  saveSettings({ ...loadSettings(), ...s });
});
ipcMain.handle('bridge:status', (e) => (fromLauncher(e), statusOf()));
ipcMain.handle('bridge:logs', (e) => (fromLauncher(e), service?.logs.recent(50) ?? []));
ipcMain.handle('bridge:start', async (e, s: Settings) => {
  fromLauncher(e);
  saveSettings({ ...loadSettings(), ...s });
  if (service?.running) return statusOf();
  const opts: BridgeServiceOptions = {
    lv1: s.lv1.trim(),
    httpPort: s.httpPort,
    httpsPort: s.https ? s.httpsPort : false,
    engineerPin: s.pin.trim() || undefined,
    advertise: s.name.trim() || undefined,
    dataDir: dataDir(),
    webRoot: join(root, 'web', 'dist'),
  };
  if (!opts.lv1) throw new Error('vul het adres van de LV1 in');
  service = new BridgeService(opts);
  service.on('log', (entry) => {
    if (win && win.webContents.getURL().startsWith('file:')) win.webContents.send('bridge:log', entry);
  });
  try {
    await service.start();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    service = undefined;
    if (code === 'EADDRINUSE') throw new Error(`poort ${s.httpPort} of ${s.httpsPort} is al in gebruik (draait er al een bridge?)`);
    throw err;
  }
  return statusOf();
});
ipcMain.handle('bridge:stop', async (e) => {
  fromLauncher(e);
  const s = service;
  service = undefined;
  await s?.stop();
  return null;
});
ipcMain.handle('bridge:browse', async (e) => (fromLauncher(e), browseBridges(1500)));
ipcMain.handle('lv1:find', async (e, host: string) => {
  fromLauncher(e);
  return (await findLv1Port(host.trim())) ?? null;
});
ipcMain.handle('open', (e, url: string) => {
  fromLauncher(e);
  if (!/^https?:\/\/[^/]+\/admin/.test(url)) throw new Error('ongeldig adres');
  void win?.loadURL(url);
});
// Mag vanaf elke pagina: terug naar het startscherm.
ipcMain.handle('home', () => home());

function buildMenu() {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
      {
        label: 'Bridge',
        submenu: [
          { label: 'Startscherm', accelerator: 'CmdOrCtrl+0', click: home },
          { type: 'separator' },
          {
            label: 'Bridge stoppen',
            click: async () => {
              const s = service;
              service = undefined;
              await s?.stop();
              home();
            },
          },
          ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
        ],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (!win) createWindow();
  });
});

// Venster dicht = app stoppen (ook op macOS): de bridge hoort bij het venster.
app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !service) return;
  e.preventDefault();
  quitting = true;
  void service.stop().finally(() => app.quit());
});
