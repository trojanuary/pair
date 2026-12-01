const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, safeStorage, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { documentFiles, readOptional, replaceFile } = require('./files.cjs');

const url = 'pairedx://reader/index.html';
const pdfFilter = [{ name: 'PDF document', extensions: ['pdf'] }];
const webRoot = path.join(__dirname, 'web');
protocol.registerSchemesAsPrivileged([{ scheme: 'pairedx', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true,
} }]);

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.svg': 'image/svg+xml' };
async function serve(request) {
  const target = new URL(request.url);
  if (target.host !== 'reader') return new Response(null, { status: 404 });
  if (['/api/ai', '/api/ai-image'].includes(target.pathname)) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    try {
      const result = await net.fetch('https://pairedx.com' + target.pathname, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await request.text(),
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000),
      });
      return new Response(result.body, { status: result.status, headers: { 'Content-Type': 'application/json' } });
    } catch { return Response.json({ error: 'The PairedX AI service is unreachable. Your paper is available offline.' }, { status: 503 }); }
  }
  if (request.method !== 'GET') return new Response(null, { status: 405 });
  const filename = path.resolve(webRoot, '.' + decodeURIComponent(target.pathname));
  if (!filename.startsWith(webRoot + path.sep)) return new Response(null, { status: 404 });
  try {
    const headers = { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' };
    if (filename.endsWith('.html')) headers['Content-Security-Policy'] =
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' data: blob:; object-src 'none'; frame-src 'none'; base-uri 'none'";
    return new Response(await fs.readFile(filename), { headers });
  } catch { return new Response(null, { status: 404 }); }
}

let window, files, ready = false;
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
function openPaths(paths) {
  for (const filename of paths) {
    if (!ready) { pendingFiles.push(filename); continue; }
    serialize(async () => {
      try { send('open', await files.open(filename)); }
      catch (error) { send('error', 'Could not open ' + path.basename(filename) + '. ' + error.message); }
    });
  }
}
async function pickPDF() {
  await showWindow();
  const result = await dialog.showOpenDialog(window, { title: 'Open PDF', properties: ['openFile', 'multiSelections'], filters: pdfFilter });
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
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.on('will-navigate', (event, destination) => { if (destination !== url) event.preventDefault(); });
  window.webContents.setWindowOpenHandler(({ url: destination }) => {
    if (/^https?:\/\//i.test(destination)) shell.openExternal(destination).catch(() => {});
    return { action: 'deny' };
  });
  window.on('closed', () => { window = null; ready = false; });
  await window.loadURL(url);
}

const isPdfArg = value => !value.startsWith('-') && /\.pdf$/i.test(value);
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
    const keyFile = path.join(userData, 'provider-keys.bin');
    protocol.handle('pairedx', serve);
    session.defaultSession.setPermissionRequestHandler((contents, perm, callback) =>
      callback(contents === window?.webContents && perm === 'clipboard-sanitized-write'));
    handle('reader-ready', () => { ready = true; openPaths(pendingFiles.splice(0)); });
    handle('pick-pdf', pickPDF);
    handle('drop-pdfs', paths => openPaths(paths.filter(isPdfArg)));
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
    handle('read-keys', async () => {
      const saved = await readOptional(keyFile);
      return saved ? JSON.parse(safeStorage.decryptString(saved)) : { openrouter: '', compat: '' };
    });
    handle('store-keys', keys => serialize(async () => {
      const clean = { openrouter: String(keys.openrouter || ''), compat: String(keys.compat || '') };
      if (!clean.openrouter && !clean.compat) { await fs.rm(keyFile, { force: true }); return; }
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Key storage is locked. Unlock your keychain and try again.');
      await replaceFile(keyFile, safeStorage.encryptString(JSON.stringify(clean)));
    }));
    const template = [
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { label: 'File', submenu: [
        { label: 'Open PDF…', accelerator: 'CmdOrCtrl+O', click: pickPDF },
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
