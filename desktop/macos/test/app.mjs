import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import documents from '../documents.cjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const fixture = path.join(desktop, 'dist/proof');
const original = path.join(fixture, 'BERT.pdf');
const renamed = path.join(fixture, 'Renamed paper.pdf');
const phase = process.argv[2] || 'both';
const answer = 'The result remains attached to this BERT passage.';
const question = 'How is this result supported in the desktop test?';
const packed = process.env.PAIREDX_EXECUTABLE;
const require = createRequire(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
await fs.mkdir(fixture, { recursive: true });

async function launch(test) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pairedx-app-'));
  const args = ['--user-data-dir=' + profile, '--host-resolver-rules=MAP * ~NOTFOUND'];
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-gpu');
  if (!packed) args.unshift(path.join(desktop, 'dist/app'));
  const app = await electron.launch({ executablePath: packed || require('electron'), args, timeout: 45000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', err => console.error('Reader error:', err.message));
    await page.waitForFunction(() => document.getElementById('newBtn')?.title === 'Open PDF');
    assert.equal(await page.locator('#pageTotal').innerText(), '/ 16');
    try { await test(app, page); }
    catch (error) { await page.screenshot({ path: path.join(fixture, 'failure.png') }).catch(() => {}); throw error; }
  } finally {
    await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

async function openFile(app, page, filename) {
  if (process.platform === 'darwin' && packed) {
    // Launch Services delivers the same open-file event as Finder's Open With.
    execFileSync('/usr/bin/open', ['-a', path.resolve(packed, '../../..'), filename]);
  } else {
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, filename);
    await page.locator('#newBtn').click();
  }
  await page.waitForFunction(name => {
    const state = JSON.parse(localStorage.getItem('srw_state_v1') || '{}');
    return state.docs?.some(d => d.name === name && d.id === state.ui.activeDoc);
  }, path.basename(filename));
  await page.locator('#contPages .pg[data-page="1"] .textLayer span').first().waitFor();
}

async function write(app, page) {
  const sample = await fs.readFile(path.join(desktop, '../../assets/sample-pdf.js'), 'utf8');
  const encoded = sample.match(/^\s*window\.SAMPLE_PDF_B64\s*=\s*"([A-Za-z0-9+/=]+)"\s*;?\s*$/);
  assert.ok(encoded, 'Bundled BERT PDF is available');
  await fs.writeFile(original, Buffer.from(encoded[1], 'base64'));
  await openFile(app, page, original);
  // Replace only the upstream network response. The app still uses its own AI request path.
  await app.evaluate(({ net }, reply) => {
    net.fetch = async (url, options) => {
      if (url !== 'https://pairedx.com/api/ai') throw new Error('Unexpected network request');
      const body = JSON.parse(options.body);
      return Response.json(body.mode === 'agent' ? { content: reply, tool_calls: null } :
        { text: body.maxTokens === 220 ? '{"intent":"answer","tags":["evidence"]}' : reply });
    };
  }, answer);
  await page.evaluate(() => {
    const span = [...document.querySelectorAll('#contPages .pg[data-page="1"] .textLayer span')].find(el => el.firstChild?.textContent.includes('BERT'));
    const node = span.firstChild, i = node.textContent.indexOf('BERT');
    const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 4);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('#spNote').click();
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
  assert.ok(mark.messages.some(m => m.text === answer));
  assert.match(saved.annotations.find(n => n.source_type === 'screenshot').screenshot, /^data:image\/png;base64,/);
  await page.screenshot({ path: path.join(fixture, 'saved.png') });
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
  await page.locator('#notesList .card.k-shot').click();
  await page.locator('.card.sel img[src^="data:image/"]').first().waitFor();
  const before = await documents.readDocument(await fs.readFile(renamed));
  await page.locator('#btnSaveNotes').click();
  await page.waitForFunction(() => document.querySelector('#btnSaveNotes')?.classList.contains('saved'));
  const after = await documents.readDocument(await fs.readFile(renamed));
  assert.equal(after.documentId, before.documentId);
  assert.deepEqual(after.annotations.map(a => a.id), before.annotations.map(a => a.id));
  await page.screenshot({ path: path.join(fixture, 'reopened.png') });
}

if (!['write', 'read', 'both'].includes(phase)) throw new Error('Expected write, read, or both');
if (phase !== 'read') await launch(write);
if (phase !== 'write') await launch(read);
console.log('Packaged reader check finished (' + phase + ').');

