import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import documents from '../documents.cjs';
import { PDFDocument, PDFName } from 'pdf-lib';

export async function setKey(app, page, key, enableWeb = false) {
  if (process.platform === 'darwin') {
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('reader-settings').click());
  } else await page.locator('#btnSettings').click();
  await page.locator('#kOpenrouter').fill(key);
  if (enableWeb && !await page.locator('#tgWeb').evaluate(el => el.classList.contains('on'))) await page.locator('#tgWeb').click();
  await page.locator('#mSave').click();
  await page.waitForFunction(() => !document.querySelector('#mSave'));
  const status = await page.evaluate(() => window.pairedxFiles.providerStatus());
  assert.equal(status.openrouter, !!key);
}

async function saveCopy(app, page, menuItem, destination) {
  await app.evaluate(({ Menu, dialog }, { menuItem, destination }) => {
    const previous = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = previous;
      return { canceled: false, filePath: destination };
    };
    const file = Menu.getApplicationMenu().items.find(x => x.label === 'File');
    file.submenu.items.find(x => x.label === menuItem).click();
  }, { menuItem, destination });
  await page.locator('#toasts .toast').filter({ hasText: 'Saved ' + path.basename(destination) }).first().waitFor();
}

export async function review(app, page, { fixture, original, openFile }) {
  const originalBytes = await fs.readFile(original);
  const sentinel = 'test-credential-' + randomUUID();
  const profile = await app.evaluate(({ app }) => app.getPath('userData'));
  const keyFile = path.join(profile, 'provider-keys.bin');
  assert.deepEqual(await page.evaluate(() => window.pairedxFiles.providerStatus()), { openrouter: false, compat: false });
  // Keep all reader and provider code live. Substitute responses at the final HTTPS boundary.
  await app.evaluate(({ session }, marker) => {
    globalThis.reviewCalls = [];
    session.fromPartition('pairedx-outbound').fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      const target = url === 'https://openrouter.ai/api/v1/chat/completions';
      const credential = options.headers.Authorization === 'Bearer ' + marker && !options.body.includes(marker);
      const content = body.messages.at(-1).content;
      const input = Array.isArray(content) ? content[0].text : String(content);
      const call = { target, credential, vision: Array.isArray(content) && content.some(p => p.type === 'image_url'),
        generate: body.modalities?.includes('image'), agent: !!body.tools?.some(t => t.function?.name === 'read_page'),
        search: body.plugins?.[0]?.id === 'web' && input.endsWith('BERT paper title') };
      globalThis.reviewCalls.push(call);
      if (!target || !credential) throw new Error('Unexpected AI destination or credential');
      const reply = message => Response.json({ choices: [{ message }] });
      const answer = content => reply({ content });
      if (call.generate) return reply({ images: [{ image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lhkAAAAASUVORK5CYII=' } }] });
      if (body.max_completion_tokens === 4220) {
        const last = input.split('The reader just wrote:').at(-1);
        const visual = last.includes('illustration') || last.includes('flowchart');
        return answer(JSON.stringify({ intent: visual ? 'visual' : 'answer', visual_type: last.includes('flowchart') ? 'diagram' : 'image' }));
      }
      if (body.max_completion_tokens === 6600) {
        return answer(JSON.stringify(input.includes('Reader\'s request: Draw a flowchart') ?
          { format: 'ascii', title: 'Review flowchart', ascii: 'Input -> Encoder -> Output' } :
          { format: 'image', title: 'Review illustration', image_prompt: 'A figure showing the encoder.' }));
      }
      if (call.agent) {
        if (!body.messages.some(m => m.role === 'tool')) {
          const tools = { read_selection_context: {}, read_page: { page: 2 }, search_document: { query: 'BERT' },
            document_outline: {}, read_full_document: {}, web_search: { query: 'BERT paper title' } };
          return reply({ content: '', tool_calls: Object.entries(tools).map(([name, args], i) =>
            ({ id: 'review-' + i, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
        }
        if (!body.messages.some(m => m.role === 'tool' && m.content.includes('Review search result')) ||
            !body.messages.some(m => m.role === 'tool' && m.content.includes('[Page 2]') && m.content.includes('[Page 1]'))) throw new Error('Missing document or web tool result');
        return answer('The document and web tool results reached the reviewer.');
      }
      return answer(call.vision ? 'The selected figure reached the vision request.' : 'Review search result.');
    };
  }, sentinel);

  await openFile(app, page, original);
  await page.locator('#toolComment').click();
  await page.locator('#contPages .pg[data-page="1"]').click({ position: { x: 180, y: 350 } });
  const compose = page.locator('.card.sel .tc-input');
  async function send(text) {
    await compose.fill(text);
    await page.locator('.card.sel .tc-send').click();
  }
  await send('Cross-reader sticky note.');
  await page.getByText('Cross-reader sticky note.', { exact: true }).first().waitFor();
  await send('@ai What is this?');
  await page.locator('.set-note').filter({ hasText: 'Add your own OpenRouter key' }).waitFor();
  await page.locator('#mCancel').click();
  assert.equal(await app.evaluate(() => globalThis.reviewCalls.length), 0);
  await setKey(app, page, sentinel, true);
  assert.equal((await fs.readFile(keyFile)).includes(sentinel), false);
  await send('Ask reader@ai.example about this later?');
  await page.getByText('Ask reader@ai.example about this later?', { exact: true }).first().waitFor();
  assert.equal(await app.evaluate(() => globalThis.reviewCalls.length), 0);

  await page.locator('.card.k-shot').click();
  await send('@ai What does this captured figure show?');
  await page.getByText('The selected figure reached the vision request.', { exact: false }).first().waitFor();
  await send('@ai Draw an illustration of this figure.');
  await page.locator('.card.sel .reply img[src^="data:image/png"]').first().waitFor();
  await send('@ai Draw a flowchart of the encoder.');
  await page.getByText('Input -> Encoder -> Output', { exact: true }).first().waitFor();
  await page.locator('#composerInput').fill('What does the paper say on page two?');
  await page.locator('#composerSend').click();
  await page.getByText('The document and web tool results reached the reviewer.', { exact: false }).first().waitFor();
  const calls = await app.evaluate(() => globalThis.reviewCalls);
  assert.ok(calls.every(c => c.target && c.credential));
  for (const feature of ['vision', 'generate', 'agent', 'search']) assert.ok(calls.some(c => c[feature]), feature);

  const output = path.join(fixture, 'Reader proof.pdf');
  await saveCopy(app, page, 'Save As…', output);
  assert.deepEqual(await fs.readFile(original), originalBytes);
  const savedBytes = await fs.readFile(output);
  const saved = await documents.readDocument(savedBytes);
  assert.ok(saved.annotations.some(a => a.source_type === 'free_comment'));
  assert.ok(saved.annotations.some(a => a.source_type === 'doc'));
  assert.ok(saved.annotations.some(a => a.messages.some(m => m.type === 'generated_visual' && m.image?.startsWith('data:image/png;base64,'))));
  assert.equal(savedBytes.includes(sentinel) || JSON.stringify(saved.annotations).includes(sentinel), false);
  const html = path.join(fixture, 'Reader proof.html');
  await saveCopy(app, page, 'Share as HTML…', html);
  assert.equal((await fs.readFile(html, 'utf8')).includes(sentinel), false);
  assert.equal(await page.evaluate(marker => (localStorage.getItem('srw_state_v1') || '').includes(marker), sentinel), false);

  // Check the native update command with the key still configured. Both GitHub GETs must be anonymous.
  const download = await app.evaluate(async ({ Menu, dialog, session, shell }) => {
    const urls = [];
    session.fromPartition('pairedx-outbound').fetch = async (url, options) => {
      if (options.body || options.headers.Authorization || options.credentials !== 'omit') throw new Error('Private data in update check');
      urls.push(url);
      if (url.includes('/workflows/')) return Response.json({ workflow_runs: [{ id: 321, run_number: 100000, run_attempt: 1,
        conclusion: 'success', event: 'push', head_branch: 'mac-app', head_repository: { full_name: 'trojanuary/pair' } }] });
      return Response.json({ artifacts: [{ name: 'PairedX-mac-' + process.arch, id: 123, expired: false }] });
    };
    dialog.showMessageBox = async () => ({ response: 0 });
    let link;
    shell.openExternal = async url => { link = url; };
    Menu.getApplicationMenu().getMenuItemById('check-updates').click();
    for (let i = 0; !link && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
    return { link, urls };
  });
  assert.equal(download.link, 'https://github.com/trojanuary/pair/actions/runs/321/artifacts/123');
  assert.equal(download.urls.length, 2);
  assert.ok(download.urls.every(url => url.startsWith('https://api.github.com/repos/trojanuary/pair/actions/')));
  await setKey(app, page, '');
  await assert.rejects(fs.stat(keyFile), { code: 'ENOENT' });
  console.log('Verified offline notes, key gating and removal, all document tools, vision, web search, diagrams, images, exports and manual updates with a simulated provider.');
}

export async function externalReview(app, page, { fixture, openFile }) {
  const reviewed = path.join(fixture, 'Apple-reviewed.pdf');
  const destination = path.join(fixture, 'Reader-roundtrip.pdf');
  const input = await documents.readDocument(await fs.readFile(reviewed));
  const figures = input.annotations?.filter(a => a.source_type === 'screenshot');
  assert.equal(figures?.length, 1);
  assert.ok(figures[0].messages.some(m => m.type === 'generated_visual' && m.image));
  assert.ok(figures[0].messages.some(m => m.actor === 'pdf_reviewer' && m.text === 'Independent reviewer changed the figure discussion.'));
  assert.ok(input.annotations.some(a => a.messages?.some(m => m.actor === 'pdf_reviewer')));
  console.log('Recovered the editable thread and captured and generated images after Apple PDFKit saved the paper.');
  await openFile(app, page, reviewed);
  await saveCopy(app, page, 'Save As…', destination);
  const output = await PDFDocument.load(await fs.readFile(destination));
  const native = output.getPages()[0].node.Annots().asArray().map(ref => output.context.lookup(ref));
  const contents = native.map(a => a.lookup(PDFName.of('Contents'))?.decodeText?.());
  assert.ok(contents.includes('Independent reviewer changed the highlight.'));
  assert.ok(native.some(a => a.lookup(PDFName.of('Subtype')) === PDFName.of('Text') &&
    a.lookup(PDFName.of('Contents'))?.decodeText?.() === 'Independent reviewer changed the figure discussion.'));
  assert.ok(contents.includes('New sticky note from an independent reviewer.'));
  assert.ok(!contents.some(text => text?.includes('What does the paper say on page two?')));
  assert.ok(native.some(a => a.lookup(PDFName.of('Subtype')) === PDFName.of('Square')));
  const saved = await documents.readDocument(await fs.readFile(destination));
  assert.equal(saved.documentId, input.documentId);
  assert.ok(saved.annotations.some(n => n.source_type === 'screenshot' && n.screenshot?.startsWith('data:image/')));
  console.log('Opening the Apple-edited PDF in the app and saving a new copy preserved its native review.');
}
