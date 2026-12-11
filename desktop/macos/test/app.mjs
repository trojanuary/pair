import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import documents from '../documents.cjs';
import updates from '../updates.cjs';
import { review, setKey, externalReview } from './review.mjs';
import { checkTextDragging } from './selection.mjs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const fixture = path.join(desktop, 'dist/proof');
const original = path.join(fixture, 'BERT.pdf');
const renamed = path.join(fixture, 'Renamed paper.pdf');
const phase = process.argv[2] || 'both';
const answer = 'The result remains attached to this BERT passage.';
const richAnswer = answer + ' The value is \\(x^2\\).';
const question = 'How is this result supported in the desktop test?';
const packed = process.env.PAIREDX_EXECUTABLE;
const require = createRequire(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
await fs.mkdir(fixture, { recursive: true });

async function launch(test) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pairedx-app-'));
  // Earlier builds kept keys in the keychain. Their key file must not stop anyone saving a key.
  await fs.writeFile(path.join(profile, 'provider-keys.bin'), 'encrypted by an earlier build');
  const log = path.join(profile, 'network-trace.json');
  const checkingGitHub = phase === 'updates';
  const resolver = checkingGitHub ? 'MAP * ~NOTFOUND, EXCLUDE api.github.com' : 'MAP * ~NOTFOUND';
  const args = ['--user-data-dir=' + profile, '--log-net-log=' + log, '--host-resolver-rules=' + resolver];
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-gpu');
  if (!packed) args.unshift(path.join(desktop, 'dist/app'));
  const app = await electron.launch({ executablePath: packed || require('electron'), args, timeout: 45000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', err => console.error('Reader error:', err.message));
    await page.waitForFunction(() => document.getElementById('btnSavePdf')?.title.startsWith('Save the PDF with your notes'));
    await page.waitForFunction(() => document.getElementById('pageTotal').textContent === '/ 16');
    try { await test(app, page); }
    catch (error) { await page.screenshot({ path: path.join(fixture, 'failure.png') }).catch(() => {}); throw error; }
  } finally {
    await app.close();
    try {
      const trace = JSON.parse(await fs.readFile(log, 'utf8'));
      const outbound = trace.events.filter(e => /^https?:/i.test(e.params?.url || ''));
      const origins = [...new Set(outbound.map(e => new URL(e.params.url).origin))];
      assert.deepEqual(origins, checkingGitHub ? ['https://api.github.com'] : [], 'Unexpected external request in Chromium network trace');
    } finally { await fs.rm(profile, { recursive: true, force: true }); }
  }
}

async function openFile(app, page, filename, hasText = true) {
  if (process.platform === 'darwin' && packed) {
    // Launch Services delivers the same open-file event as Finder's Open With.
    execFileSync('/usr/bin/open', ['-a', path.resolve(packed, '../../..'), filename]);
  } else {
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, filename);
    await page.locator('#newBtn').click();
  }
  await page.locator('#toasts .toast').filter({ hasText: path.basename(filename) }).first().waitFor();
  await page.waitForFunction(name => {
    const state = JSON.parse(localStorage.getItem('srw_state_v1') || '{}');
    return state.docs?.some(d => d.name === name && d.id === state.ui.activeDoc);
  }, path.basename(filename));
  if (hasText) await page.locator('#contPages .pg[data-page="1"] .textLayer span').first().waitFor();
}

async function samplePDF() {
  const sample = await fs.readFile(path.join(desktop, '../../assets/sample-pdf.js'), 'utf8');
  const encoded = sample.match(/^\s*window\.SAMPLE_PDF_B64\s*=\s*"([A-Za-z0-9+/=]+)"\s*;?\s*$/);
  assert.ok(encoded, 'Bundled BERT PDF is available');
  return Buffer.from(encoded[1], 'base64');
}

async function write(app, page) {
  await fs.writeFile(original, await samplePDF());
  await openFile(app, page, original);
  // Replace only the upstream network response. The app still uses its own AI request path.
  await setKey(app, page, 'write-test-key');
  await app.evaluate(({ session }, reply) => {
    session.fromPartition('pairedx-outbound').fetch = async (url, options) => {
      if (url !== 'https://openrouter.ai/api/v1/chat/completions' || options.headers.Authorization !== 'Bearer write-test-key') throw new Error('Unexpected provider request');
      const body = JSON.parse(options.body);
      return Response.json({ choices: [{ message: { content: body.max_completion_tokens === 4220 ? '{"intent":"answer","tags":["evidence"]}' : reply } }] });
    };
  }, richAnswer);
  await page.evaluate(() => {
    const span = [...document.querySelectorAll('#contPages .pg[data-page="1"] .textLayer span')].find(el => el.firstChild?.textContent.includes('BERT'));
    const node = span.firstChild, i = node.textContent.indexOf('BERT');
    const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 4);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('#spAsk').click();
  await page.locator('.card.sel .tc-input').fill(question);
  await page.locator('.card.sel .tc-send').click();
  await page.getByText(answer, { exact: false }).first().waitFor();
  await page.locator('#toolShot').click();
  const box = await page.locator('#contPages .pg[data-page="1"]').boundingBox();
  const reader = await page.locator('#rdScroll').boundingBox();
  const x = Math.max(box.x, reader.x) + 100, y = Math.max(box.y, reader.y) + 175;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 145, y + 65, { steps: 8 }); await page.mouse.up();
  await page.locator('.card.sel.k-shot').waitFor();
  // Exercise Electron's native File > Save item and verify the public keyboard shortcut.
  await app.evaluate(({ Menu }) => {
    const save = Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'Save');
    if (save.accelerator !== 'CmdOrCtrl+S') throw new Error('Missing Save accelerator');
    save.click();
  });
  for (let i = 0; i < 80; i++) {
    const restored = await documents.readDocument(await fs.readFile(original));
    if (restored.annotations?.length === 2) break;
    if (i === 79) throw new Error('Save did not update the selected PDF');
    await sleep(100);
  }
  const saved = await documents.readDocument(await fs.readFile(original));
  const mark = saved.annotations.find(n => n.selected_text === 'BERT');
  assert.equal(mark.page, 1);
  assert.ok(mark.messages.some(m => m.text === question));
  assert.ok(mark.messages.some(m => m.text === richAnswer));
  assert.match(saved.annotations.find(n => n.source_type === 'screenshot').screenshot, /^data:image\/png;base64,/);
  await page.screenshot({ path: path.join(fixture, 'saved.png') });
  await checkScrolling(page);
  await checkHTMLShare(app, page);
}

async function checkScrolling(page) {
  const pin = page.locator('#contPages .pg[data-page="1"] .pin').first();
  await pin.click();
  const originalPin = await pin.elementHandle();
  const scroller = page.locator('#rdScroll');
  const bounds = await scroller.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  const distance = await page.locator('#contPages .pg[data-page="6"]').evaluate(pg =>
    pg.getBoundingClientRect().top - document.getElementById('rdScroll').getBoundingClientRect().top - 12);
  await page.mouse.wheel(0, Math.round(distance));
  await page.waitForFunction(() => Number(document.getElementById('pageInput').value) === 6);
  await page.locator('#contPages .pg[data-page="6"] .textLayer span').first().waitFor({ state: 'attached' });
  await page.waitForFunction(() => !document.querySelector('#connectors path'));
  assert.ok(await originalPin.evaluate(p => p.isConnected), 'Loading a page preserves existing annotation pins');
  await page.mouse.wheel(0, -Math.ceil(await scroller.evaluate(el => el.scrollTop)));
  await page.waitForFunction(() => Number(document.getElementById('pageInput').value) === 1);
  await pin.click();
  await page.locator('#connectors path').first().waitFor({ state: 'attached' });
}

// The notes export is saved by the app itself: through the macOS print dialog its text became outlines.
async function notesExport(app, page) {
  const file = path.join(fixture, 'Exported notes.pdf');
  await fs.rm(file, { force: true });
  await page.locator('#btnExportPdf').dispatchEvent('click');
  await page.waitForFunction(() => document.querySelector('#exSheet .ex-head h1')?.textContent.startsWith('BERT: Pre-training'));
  await app.evaluate(({ dialog }, destination) => {
    const previous = dialog.showSaveDialog;
    dialog.showSaveDialog = async (_window, options) => {
      dialog.showSaveDialog = previous;
      if (!options.defaultPath.startsWith('BERT') || !options.defaultPath.endsWith(' - notes.pdf')) throw new Error('Unexpected notes file name ' + options.defaultPath);
      return { canceled: false, filePath: destination };
    };
  }, file);
  await page.locator('#exPdf').click();
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Exported notes.pdf' }).waitFor();
  const pdf = await fs.readFile(file);
  assert.ok((await PDFDocument.load(pdf)).getPageCount() >= 2);
  assert.ok(pdf.includes('/Font'), 'the exported notes keep their text');
}

async function checkHTMLShare(app, page) {
  const file = path.join(fixture, 'Shared paper.html');
  const savedPDF = await fs.readFile(original);
  assert.equal(await page.locator('#btnShareHtml').count(), 0, 'Share as HTML belongs in the File menu on the Mac');
  await app.evaluate(({ Menu, dialog }, destination) => {
    const previous = dialog.showSaveDialog;
    dialog.showSaveDialog = async (_window, options) => {
      dialog.showSaveDialog = previous;
      if (options.defaultPath !== 'BERT.annotated.html') throw new Error('Unexpected HTML export name');
      return { canceled: false, filePath: destination };
    };
    const fileMenu = Menu.getApplicationMenu().items.find(item => item.label === 'File');
    fileMenu.submenu.items.find(item => item.label === 'Share as HTML…').click();
  }, file);
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Shared paper.html' }).waitFor();
  assert.deepEqual(await fs.readFile(original), savedPDF);

  const [shared] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ BrowserWindow }, filename) => {
      const viewer = new BrowserWindow({ width: 1420, height: 920, webPreferences: { spellcheck: false } });
      return viewer.loadFile(filename);
    }, file),
  ]);
  await shared.locator('#roBanner').waitFor();
  await shared.locator('#contPages .pg[data-page="1"] .textLayer span').first().waitFor();
  assert.equal(await shared.locator('#pageTotal').innerText(), '/ 16');
  assert.equal(await shared.locator('#notesList .card').count(), 2);
  const highlight = shared.locator('#contPages .hl-rect.text').first();
  assert.notEqual(await highlight.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  await shared.locator('.card.k-ai').click();
  await shared.getByText(question, { exact: false }).first().waitFor();
  await shared.getByText(answer, { exact: false }).first().waitFor();
  await shared.locator('.card.sel mjx-container svg').first().waitFor();
  await shared.locator('.card.k-shot').click();
  await shared.locator('.card.sel img[src^="data:image/"]').first().waitFor();
}
async function read(app, page) {
  await fs.copyFile(original, renamed);
  await openFile(app, page, renamed);
  const cards = page.locator('#notesList .card');
  await page.waitForFunction(() => document.querySelectorAll('#notesList .card').length === 2);
  assert.equal(await cards.count(), 2);
  await page.locator('#notesList .card.k-ai').click();
  await page.getByText(answer, { exact: false }).first().waitFor();
  await page.getByText(question, { exact: false }).first().waitFor();
  await page.locator('.card.sel mjx-container svg').first().waitFor();
  await page.locator('#notesList .card.k-shot').click();
  await page.locator('.card.sel img[src^="data:image/"]').first().waitFor();
  const before = await documents.readDocument(await fs.readFile(renamed));
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Renamed paper.pdf' }).waitFor();
  const after = await documents.readDocument(await fs.readFile(renamed));
  assert.equal(after.documentId, before.documentId);
  assert.deepEqual(after.annotations.map(a => a.id), before.annotations.map(a => a.id));
  await page.screenshot({ path: path.join(fixture, 'reopened.png') });
  await checkOfflineOCR(app, page);
}

async function checkOfflineOCR(app, page) {
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1100; canvas.height = 230;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black'; ctx.font = 'bold 64px sans-serif';
    ctx.fillText('OFFLINE READER', 60, 140);
    return canvas.toDataURL('image/png');
  });
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([550, 115]);
  sheet.drawImage(await pdf.embedPng(image), { x: 0, y: 0, width: 550, height: 115 });
  const scanned = path.join(fixture, 'scanned.pdf');
  await fs.writeFile(scanned, await pdf.save());
  await openFile(app, page, scanned, false);
  await page.locator('#ocrRun').click();
  await page.waitForFunction(() => /OFFLINE\s*READER/i.test(document.querySelector('#contPages .textLayer')?.textContent), null, { timeout: 45000 });
}

// Files from the website open through File → Open…, several at a time like in the dialog.
async function chooseFiles(app, filePaths) {
  await app.evaluate(({ dialog, Menu }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'Open…').click();
  }, filePaths);
}

// The fixture paper is the bundled BERT sample, so move the sample to the Trash first.
async function trashSample(page) {
  await page.locator('[data-trash="sample"]').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Moved' }).waitFor();
}

// The website shares a paper as one .annotated.html. "Shared paper.html" comes from the write phase,
// made by the same export code as the website's Share as HTML.
async function sharedHTML(app, page) {
  const paper = await documents.readDocument(await fs.readFile(original));
  await trashSample(page);
  await chooseFiles(app, [path.join(fixture, 'Shared paper.html')]);
  await page.locator('#toasts .toast').filter({ hasText: '2 notes loaded' }).waitFor();
  await page.locator('#notesList .card.k-shot').click();
  await page.locator('.card.sel img[src^="data:image/"]').first().waitFor();
  // Opening the paper's PDF afterwards keeps those notes, and Save writes them into it.
  const pdf = path.join(fixture, 'Shared paper.pdf');
  await fs.writeFile(pdf, await samplePDF());
  await chooseFiles(app, [pdf]);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('srw_state_v1')).docs.some(d => d.name === 'Shared paper.pdf'));
  assert.equal(await page.locator('#notesList .card').count(), 2);
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Shared paper.pdf' }).waitFor();
  const saved = await documents.readDocument(await fs.readFile(pdf));
  assert.equal(saved.documentId, paper.documentId);
  assert.deepEqual(saved.annotations.map(a => a.id).sort(), paper.annotations.map(a => a.id).sort());
}

// The website can also keep notes in a .notes.json next to the PDF. Opening both joins them.
async function webNotes(app, page) {
  const paper = await documents.readDocument(await fs.readFile(original));
  const pdf = path.join(fixture, 'Web paper.pdf'), notes = path.join(fixture, 'Web paper.notes.json');
  await fs.writeFile(pdf, await samplePDF());
  await fs.writeFile(notes, JSON.stringify({ app: 'Source-Linked AI Reading Workspace', schema: 1,
    document: { id: 'doc_web', sha256: paper.documentId, name: 'Web paper.pdf' }, annotations: paper.annotations }));
  await trashSample(page);
  await chooseFiles(app, [notes, pdf]);   // the PDF still opens first
  await page.locator('#toasts .toast').filter({ hasText: '2 notes attached to “Web paper.pdf”' }).waitFor();
  await page.locator('#notesList .card.k-ai').click();
  await page.getByText(answer, { exact: false }).first().waitFor();
  await page.locator('#btnSavePdf').dispatchEvent('click');   // the sidebar button the website has too
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Web paper.pdf' }).waitFor();
  const saved = await documents.readDocument(await fs.readFile(pdf));
  assert.equal(saved.documentId, paper.documentId);
  assert.deepEqual(saved.annotations.map(a => a.id).sort(), paper.annotations.map(a => a.id).sort());
}

// A shared .html of a later version of a paper this Mac keeps in a file: a page was added, with a note
// on it. The app asks before using it; the kept file stays as it is, and Save asks where to put it.
async function revisedHTML(app, page) {
  const kept = path.join(fixture, 'Kept on this Mac.pdf'), revised = path.join(fixture, 'Revised paper.html');
  await fs.copyFile(original, kept);
  const html = await fs.readFile(path.join(fixture, 'Shared paper.html'), 'utf8');
  const start = html.indexOf('window.__PAIR_BUNDLE__=') + 'window.__PAIR_BUNDLE__='.length, end = html.indexOf(';</script>', start);
  const bundle = JSON.parse(html.slice(start, end));
  const longer = await PDFDocument.load(await samplePDF());
  longer.addPage();
  bundle.pdfB64 = Buffer.from(await longer.save()).toString('base64');
  const now = new Date().toISOString();
  bundle.notes.annotations.push({ id: 'ann_added_page', page: 17, source_type: 'text', selected_text: 'An added page',
    rects: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.03 }], created_at: now, updated_at: now,
    messages: [{ id: 'm_added_page', actor: 'you', type: 'comment', text: 'On the added page', created_at: now }] });
  await fs.writeFile(revised, html.slice(0, start) + JSON.stringify(bundle).replace(/</g, '\\u003c') + html.slice(end));

  await trashSample(page);
  await chooseFiles(app, [kept]);
  await page.waitForFunction(() => document.querySelectorAll('#notesList .card').length === 2);
  const answer = async button => {
    await chooseFiles(app, [revised]);
    await page.locator('.confirm-msg').filter({ hasText: 'Open the shared' }).waitFor();
    await page.locator('.confirm-box [data-cd="' + button + '"]').click();
  };
  await answer(0);   // Cancel changes nothing
  assert.equal(await page.locator('#pageTotal').innerText(), '/ 16');
  assert.equal(await page.locator('#notesList .card').count(), 2);
  await answer(1);
  await page.waitForFunction(() => document.getElementById('pageTotal').textContent === '/ 17');
  await page.waitForFunction(() => document.querySelectorAll('#notesList .card').length === 3);
  // Not saved yet: reopening the kept file asks before its 16 pages and notes replace the shared version.
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true }); });
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await chooseFiles(app, [kept]);
  await page.locator('.confirm-msg').filter({ hasText: 'is a different version of' }).waitFor();
  await page.locator('.confirm-box [data-cd="0"]').click();
  assert.equal(await page.locator('#pageTotal').innerText(), '/ 17');
  assert.equal(await page.locator('#notesList .card').count(), 3);
  const copy = path.join(fixture, 'Shared copy.pdf');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, copy);
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Shared copy.pdf' }).waitFor();
  const saved = await documents.readDocument(await fs.readFile(copy));
  assert.equal(saved.annotations.length, 3);
  assert.equal((await PDFDocument.load(saved.bytes)).getPageCount(), 17);
  assert.equal((await documents.readDocument(await fs.readFile(kept))).annotations.length, 2);   // the kept file is untouched
  // Reopening the saved file finds its own library entry, with no question and no second entry.
  await chooseFiles(app, [copy]);
  await page.locator('#toasts .toast').filter({ hasText: 'same paper, your notes are here' }).first().waitFor();
  assert.equal(await page.locator('.confirm-box').count(), 0);
  assert.equal(await page.locator('#notesList .card').count(), 3);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('srw_state_v1')).docs.filter(d => d.kind === 'user').length), 1);
  // Going back to the kept file brings back its pages and its notes together, and it saves.
  await chooseFiles(app, [kept]);
  await page.locator('.confirm-box [data-cd="1"]').click();
  await page.waitForFunction(() => document.getElementById('pageTotal').textContent === '/ 16');
  await page.waitForFunction(() => document.querySelectorAll('#notesList .card').length === 2);
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Kept on this Mac.pdf' }).waitFor();
  assert.equal((await documents.readDocument(await fs.readFile(kept))).annotations.length, 2);
}

// Files chosen together go to the reader as one batch, as on the website.
async function batchImports(app, page) {
  const paper = await documents.readDocument(await fs.readFile(original));
  const now = new Date().toISOString();
  const note = (id, pageNumber, text) => ({ id, page: pageNumber, source_type: 'text', selected_text: text, created_at: now, updated_at: now,
    rects: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.03 }], messages: [{ id: 'm_' + id, actor: 'you', type: 'comment', text, created_at: now }] });
  // A renamed PDF with a notes file from the older website, which named the paper by the whole file's hash.
  const renamed = path.join(fixture, 'Renamed.pdf'), legacy = path.join(fixture, 'Old name.notes.json');
  await fs.copyFile(original, renamed);
  await fs.writeFile(legacy, JSON.stringify({ app: 'Source-Linked AI Reading Workspace', schema: 1,
    document: { id: 'doc_old', sha256: documents.digest(await fs.readFile(renamed)), name: 'Old name.pdf' },
    annotations: [note('ann_old_website', 1, 'Only in the older website')] }));
  await trashSample(page);
  await chooseFiles(app, [renamed, legacy]);
  await page.waitForFunction(() => document.querySelectorAll('#notesList .card').length === 3);

  // A PDF that can't be opened, chosen with its notes: the notes are skipped too.
  const broken = path.join(fixture, 'Broken.pdf'), brokenNotes = path.join(fixture, 'Broken.notes.json');
  await fs.writeFile(broken, 'This is not a PDF.');
  await fs.writeFile(brokenNotes, JSON.stringify({ app: 'PairedX', schema: 1, document: { sha256: paper.documentId },
    annotations: [note('ann_broken', 1, 'Should not be attached')] }));
  await chooseFiles(app, [broken, brokenNotes]);
  await page.locator('#toasts .toast').filter({ hasText: 'Skipped “Broken.notes.json”' }).waitFor();
  assert.equal(await page.locator('#notesList .card').count(), 3);

  // A revised PDF with a page added, chosen with its notes. Keeping the draft skips those notes too.
  const longer = await PDFDocument.load(paper.bytes);
  longer.addPage();
  const revised = path.join(fixture, 'Revised.pdf'), revisedNotes = path.join(fixture, 'Revised.notes.json');
  const notes = [...paper.annotations, note('ann_added_page', 17, 'On the added page')];
  await fs.writeFile(revised, await documents.writeDocument(await longer.save(), paper.documentId, notes));
  await fs.writeFile(revisedNotes, JSON.stringify({ app: 'PairedX', schema: 1, document: { sha256: paper.documentId }, annotations: notes }));
  await chooseFiles(app, [revised, revisedNotes]);
  await page.locator('.confirm-box [data-cd="0"]').click();
  await page.locator('#toasts .toast').filter({ hasText: 'Skipped “Revised.notes.json”' }).waitFor();
  assert.equal(await page.locator('#pageTotal').innerText(), '/ 16');
  assert.equal(await page.locator('#notesList .card').count(), 3);

  // A shared .html whose PDF carries a comment added in another app: the app asks, and the shared copy keeps it.
  const html = await fs.readFile(path.join(fixture, 'Shared paper.html'), 'utf8');
  const start = html.indexOf('window.__PAIR_BUNDLE__=') + 'window.__PAIR_BUNDLE__='.length, end = html.indexOf(';</script>', start);
  const bundle = JSON.parse(html.slice(start, end));
  const commented = await PDFDocument.load(Buffer.from(bundle.pdfB64, 'base64'));
  commented.getPage(0).node.addAnnot(commented.context.register(commented.context.obj({ Type: 'Annot', Subtype: 'Text',
    Rect: [40, 40, 60, 60], T: PDFString.of('Reviewer'), Contents: PDFString.of('Comment from another app') })));
  bundle.pdfB64 = Buffer.from(await commented.save()).toString('base64');
  const shared = path.join(fixture, 'Commented.annotated.html');
  await fs.writeFile(shared, html.slice(0, start) + JSON.stringify(bundle).replace(/</g, '\\u003c') + html.slice(end));
  await chooseFiles(app, [shared]);
  await page.locator('.confirm-msg').filter({ hasText: 'has another copy of' }).waitFor();
  await page.locator('.confirm-box [data-cd="1"]').click();
  await page.waitForFunction(() => !document.querySelector('.confirm-box') && document.querySelectorAll('#notesList .card').length === 3);
  const copy = path.join(fixture, 'With the comment.pdf');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, copy);
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Saved With the comment.pdf' }).waitFor();
  const saved = await PDFDocument.load(await fs.readFile(copy));
  const comments = saved.getPages().flatMap(p => (p.node.Annots()?.asArray() || []).map(ref => saved.context.lookup(ref).lookup(PDFName.of('Contents'))?.decodeText()));
  assert.ok(comments.includes('Comment from another app'), comments.join(' | '));
  assert.equal((await documents.readDocument(await fs.readFile(copy))).annotations.length, 3);
}

async function checkPublishedUpdate(app) {
  const message = await app.evaluate(({ dialog, Menu }) => new Promise(resolve => {
    dialog.showMessageBox = async options => { resolve(options.message); return { response: 1 }; };
    Menu.getApplicationMenu().getMenuItemById('check-updates').click();
  }));
  if (message === 'Could not check for updates.') {
    // GitHub allows 60 unsigned API requests an hour per address, and CI machines share addresses.
    // Asking how many are left doesn't use one up. Any other failure still fails this check.
    const { resources } = await (await fetch('https://api.github.com/rate_limit')).json();
    if (resources.core.remaining === 0) {
      console.log("::warning::GitHub's hourly API limit for this machine is used up, so the update check was not verified.");
      return;
    }
  }
  // Until the first build from main is released the feed is empty; afterwards a newer build is offered.
  assert.match(message, /PairedX is up to date|PairedX build [0-9]+ is available|no downloadable build for this Mac yet/);
  console.log('The native update menu reached the public GitHub releases:', message);
  for (const arch of ['arm64', 'x64']) {
    const available = await updates.latestBuild(fetch, { number: 0 }, arch);
    if (!available.number) { console.log('No ' + arch + ' release is published yet.'); continue; }
    assert.match(available.url, new RegExp('^https://github.com/trojanuary/pair/releases/download/mac-build-' + available.number + '/PairedX-mac-' + arch + '\\.(dmg|zip)$'));
    console.log('An older ' + arch + ' installation found published build ' + available.number + '.');
  }
}

if (!['write', 'read', 'both', 'web', 'review', 'external', 'updates', 'selection'].includes(phase)) throw new Error('Unknown app test phase');
if (['write', 'both', 'selection'].includes(phase)) await launch((app, page) => checkTextDragging(app, page, fixture, openFile));
if (phase === 'write' || phase === 'both') await launch(write);
if (phase === 'read' || phase === 'both') await launch(read);
if (phase === 'web' || phase === 'both') { await launch(sharedHTML); await launch(webNotes); await launch(revisedHTML); await launch(batchImports); await launch(notesExport); }
if (phase === 'review') await launch((app, page) => review(app, page, { fixture, original, openFile }));
if (phase === 'updates') await launch(checkPublishedUpdate);
if (phase === 'external') await launch((app, page) => externalReview(app, page, { fixture, openFile }));
console.log('Electron reader check passed (' + phase + ').');
