// Brug tussen de pagina's en de desktop-app. Het startscherm (lokaal bestand) krijgt de
// bridge-bediening; de admin-pagina's van een bridge alleen "terug naar het startscherm".
const { contextBridge, ipcRenderer } = require('electron');

const base = { isDesktop: true, home: () => ipcRenderer.invoke('home') };

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('lv1desktop', {
    ...base,
    getSettings: () => ipcRenderer.invoke('settings:get'),
    setSettings: (s) => ipcRenderer.invoke('settings:set', s),
    status: () => ipcRenderer.invoke('bridge:status'),
    logs: () => ipcRenderer.invoke('bridge:logs'),
    start: (s) => ipcRenderer.invoke('bridge:start', s),
    stop: () => ipcRenderer.invoke('bridge:stop'),
    browse: () => ipcRenderer.invoke('bridge:browse'),
    findLv1: (host) => ipcRenderer.invoke('lv1:find', host),
    open: (url) => ipcRenderer.invoke('open', url),
    onLog: (fn) => ipcRenderer.on('bridge:log', (_e, entry) => fn(entry)),
  });
} else {
  contextBridge.exposeInMainWorld('lv1desktop', base);
}
