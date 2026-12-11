const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { documentFiles, replaceFile } = require('./files.cjs');

const { providerKeys, requestAI } = require('./providers.cjs');
const { checkForUpdates } = require('./updates.cjs');

app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.on('session-created', created => {
  if (process.platform !== 'darwin') {
    created.setSpellCheckerDictionaryDownloadURL('pairedx://reader/dictionaries/');
    created.setSpellCheckerLanguages([]);
    created.setSpellCheckerEnabled(false);
  }
});
const url = 'pairedx://reader/index.html';
const pdfFilter = [{ name: 'PDF document', extensions: ['pdf'] }];
// The website's shared .annotated.html and .notes.json open here too.
const openFilter = [{ name: 'PDF, shared paper or notes', extensions: ['pdf', 'html', 'htm', 'json'] }];
const webRoot = path.join(__dirname, 'web');
protocol.registerSchemesAsPrivileged([{ scheme: 'pairedx', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true,
} }]);

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml' };
async function serve(request) {
  const target = new URL(request.url);
  if (target.host !== 'reader') return new Response(null, { status: 404 });
  if (request.method !== 'GET') return new Response(null, { status: 405 });
  const filename = path.resolve(webRoot, '.' + decodeURIComponent(target.pathname));
  if (!filename.startsWith(webRoot + path.sep)) return new Response(null, { status: 404 });
  try {
    const headers = { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' };
    if (filename.endsWith('.html')) headers['Content-Security-Policy'] =
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' data: blob:; object-src 'none'; frame-src 'none'; base-uri 'none'";
    return new Response(await fs.readFile(filename), { headers });
  } catch { return new Response(null, { status: 404 }); }
}

let window, files, ready = false, pendingSettings = false;
const pendingFiles = [];
let jobs = Promise.resolve();
function serialize(job) {
  const result = jobs.then(job);
  jobs = result.catch(() => {});
  return result;
}
function send(action, value) {
  if (window && !window.isDestroyed()) window.webContents.send('reader-command', action, value);
}
const isPdf = filename => /\.pdf$/i.test(filename);
// Files chosen together reach the reader as one batch, as on the website, so a .notes.json goes with the
// PDF chosen with it. A PDF opens for saving in place; a shared .html or .notes.json is passed on as it is.
function openPaths(paths) {
  if (!ready) { pendingFiles.push(...paths); return; }
  serialize(async () => {
    const batch = [];
    for (const filename of paths) {
      try { batch.push(isPdf(filename) ? await files.open(filename) : { name: path.basename(filename), bytes: await fs.readFile(filename) }); }
      catch (error) {
        send('error', 'Could not open ' + path.basename(filename) + '. ' + error.message);
        if (isPdf(filename)) batch.push({ name: path.basename(filename), failed: true });   // its notes file is skipped too
      }
    }
    if (batch.length) send('open-files', batch);
  });
}
async function pickFiles() {
  await showWindow();
  const result = await dialog.showOpenDialog(window, { title: 'Open', properties: ['openFile', 'multiSelections'], filters: openFilter });
  if (!result.canceled) openPaths(result.filePaths);
}

function handle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== url) {
      throw new Error('This operation requires the PairedX reader.');
    }
    return handler(...args);
  });
}

async function showWindow() {
  if (window && !window.isDestroyed()) { window.show(); window.focus(); return; }
  ready = false;
  window = new BrowserWindow({
    width: 1420, height: 920, minWidth: 760, minHeight: 520, title: 'PairedX',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, spellcheck: process.platform === 'darwin', contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.on('will-navigate', (event, destination) => { if (destination !== url) event.preventDefault(); });
  window.webContents.setWindowOpenHandler(({ url: destination }) => {
    if (/^https?:\/\//i.test(destination)) shell.openExternal(destination).catch(() => {});
    return { action: 'deny' };
  });
  window.on('closed', () => { window = null; ready = false; });
  await window.loadURL(url);
}

const isPdfArg = value => !value.startsWith('-') && isPdf(value);
const isOpenable = value => !value.startsWith('-') && /\.(pdf|html?|json)$/i.test(value);
app.on('open-file', (event, filename) => {
  event.preventDefault();
  openPaths([filename]);
  if (app.isReady() && files) void showWindow();
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (process.platform !== 'darwin') pendingFiles.push(...process.argv.slice(1).filter(isPdfArg));
  app.on('second-instance', (_, argv) => { void showWindow(); openPaths(argv.filter(isPdfArg)); });
  app.whenReady().then(async () => {
    const userData = app.getPath('userData');
    await fs.mkdir(userData, { recursive: true });
    files = await documentFiles(userData);
    // Earlier builds kept keys encrypted with the keychain (see providers.cjs). Those must be entered again.
    await fs.rm(path.join(userData, 'provider-keys.bin'), { force: true });
    const keys = providerKeys(path.join(userData, 'provider-keys.json'));
    const network = session.fromPartition('pairedx-outbound');
    const fetch = (url, options) => network.fetch(url, options);
    // The reader, its workers and local PDF content have no internet access.
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_request, respond) => respond({ cancel: true }));
    const { build } = JSON.parse(await fs.readFile(path.join(app.getAppPath(), 'package.json'), 'utf8'));
    const updateItem = { id: 'check-updates', label: 'Check for Updates…',
      click: () => checkForUpdates(fetch, build, process.arch, dialog, shell).catch(error => send('error', error.message)) };
    protocol.handle('pairedx', serve);
    session.defaultSession.setPermissionRequestHandler((contents, perm, callback) =>
      callback(contents === window?.webContents && perm === 'clipboard-sanitized-write'));
    handle('reader-ready', () => {
      ready = true;
      openPaths(pendingFiles.splice(0));
      if (pendingSettings) { pendingSettings = false; send('settings'); }
    });
    handle('pick-files', pickFiles);
    handle('drop-files', paths => openPaths(paths.filter(isOpenable)));
    handle('save-pdf', payload => serialize(() => files.save(payload, async defaultPath => {
      const result = await dialog.showSaveDialog(window, { title: 'Save PDF As', defaultPath, filters: pdfFilter, properties: ['showOverwriteConfirmation'] });
      return result.canceled ? null : result.filePath;
    })));
    handle('share-html', (name, html) => serialize(async () => {
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        title: 'Share as HTML', defaultPath: path.basename(name),
        filters: [{ name: 'Annotated paper (HTML)', extensions: ['html'] }],
        properties: ['showOverwriteConfirmation'],
      });
      if (canceled) return { status: 'cancelled' };
      if (path.extname(filePath).toLowerCase() !== '.html') throw new Error('Choose a filename ending in .html.');
      await replaceFile(filePath, html);
      return { status: 'saved', name: path.basename(filePath) };
    }));
    // Chromium's own PDF of the export view, which keeps its text searchable (the print dialog outlines it).
    handle('export-notes', (name, pageSize) => serialize(async () => {
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        title: 'Export notes', defaultPath: path.basename(name),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
        properties: ['showOverwriteConfirmation'],
      });
      if (canceled) return { status: 'cancelled' };
      if (path.extname(filePath).toLowerCase() !== '.pdf') throw new Error('Choose a filename ending in .pdf.');
      const pdf = await window.webContents.printToPDF({ pageSize: pageSize === 'A4' ? 'A4' : 'Letter', printBackground: true });
      await replaceFile(filePath, pdf);
      return { status: 'saved', name: path.basename(filePath) };
    }));
    handle('provider-status', () => keys.status());
    handle('set-provider-keys', changes => serialize(() => keys.update(changes)));
    handle('ask-provider', (kind, request) => requestAI(kind, request, keys, fetch));
    const template = [
      ...(process.platform === 'darwin' ? [{ role: 'appMenu', submenu: [
        { role: 'about' }, { id: 'reader-settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,',
          click: async () => { await showWindow(); if (ready) send('settings'); else pendingSettings = true; } }, updateItem, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ] }] : [{ label: 'Help', submenu: [updateItem] }]),
      { label: 'File', submenu: [
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: pickFiles },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { type: 'separator' },
        { label: 'Share as HTML…', click: () => send('share-html') },
        { type: 'separator' }, { role: 'close' },
      ] }, { role: 'editMenu' }, { role: 'windowMenu' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    await showWindow();
    app.on('activate', showWindow);
  }).catch(error => { console.error(error.message); app.exit(1); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
