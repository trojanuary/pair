const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { providerKeys, requestAI } = require('../providers.cjs');
const { latestBuild } = require('../updates.cjs');

test('a key is required before networking and a compatible key is bound to its saved endpoint', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pairedx-keys-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  // Native encryption is exercised by the packaged app. This unit checks endpoint binding and migration.
  const file = path.join(folder, 'keys');
  const keys = providerKeys(file, { encryptString: s => Buffer.from(s), decryptString: b => b.toString(), isEncryptionAvailable: () => true });
  const noNetwork = () => assert.fail('network used without a configured key');
  for (const kind of ['text', 'image']) await assert.rejects(requestAI(kind, { provider: 'openrouter', userKey: 'ignored' }, keys, noNetwork), /own provider key/);
  await fs.writeFile(file, JSON.stringify({ openrouter: 'existing', compat: 'legacy' }));
  assert.deepEqual(await keys.status(), { openrouter: true, compat: false });
  await assert.rejects(requestAI('text', { provider: 'compat' }, keys, noNetwork), /own provider key/);
  await keys.update({ compat: 'mine', compatBase: 'https://provider.example/v1' });
  await assert.rejects(keys.update({ compatBase: 'https://another.example' }), /new endpoint/);
  await assert.rejects(keys.update({ compat: 'mine', compatBase: 'http://provider.example' }), /HTTPS/);
  const request = { provider: 'compat', baseUrl: 'https://another.example', model: 'custom', user: 'Paper question' };
  const answer = await requestAI('text', request, keys, async (url, options) => {
    assert.equal(url, 'https://provider.example/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer mine');
    assert.equal(options.redirect, 'error');
    assert.equal(JSON.stringify(JSON.parse(options.body)).includes('mine'), false);
    return Response.json({ choices: [{ message: { content: 'Answer' } }] });
  });
  assert.deepEqual(answer, { text: 'Answer' });
  await keys.update({ compat: '', openrouter: '' });
  await assert.rejects(requestAI('text', request, keys, noNetwork), /own provider key/);
});

test('update checks read published releases and ignore drafts, other tags and missing downloads', async () => {
  const installed = { number: 10 };
  const release = (number, extra = {}) => ({ tag_name: 'mac-build-' + number, draft: false, prerelease: false,
    assets: [{ name: 'PairedX-mac-arm64.zip' }, { name: 'PairedX-mac-x64.zip' }], ...extra });
  const urls = [];
  const check = (releases, build = installed) => latestBuild(async url => { urls.push(url); return Response.json(releases); }, build, 'arm64');
  const download = number => 'https://github.com/trojanuary/pair/releases/download/mac-build-' + number + '/PairedX-mac-arm64.zip';

  assert.deepEqual(await check([]), {});
  assert.deepEqual(await check([release(10)]), { current: true });
  assert.deepEqual(await check([release(9)]), { current: true });
  assert.deepEqual(await check([release(11), release(12)]), { number: 12, url: download(12) });
  assert.deepEqual(await check([release(12, { draft: true }), release(11)]), { number: 11, url: download(11) });
  assert.deepEqual(await check([release(12, { prerelease: true }), release(10)]), { current: true });
  assert.deepEqual(await check([{ ...release(12), tag_name: 'v12' }, release(10)]), { current: true });
  assert.deepEqual(await check([release(12, { assets: [{ name: 'PairedX-mac-x64.zip' }] }), release(11)]), { number: 11, url: download(11) });
  assert.deepEqual(await check([release(3)], null), { number: 3, url: download(3) });
  const withInstaller = release(13, { assets: [{ name: 'PairedX-mac-arm64.dmg' }, { name: 'PairedX-mac-arm64.zip' }] });
  assert.deepEqual(await check([withInstaller]), { number: 13, url: download(13).replace(/zip$/, 'dmg') });
  assert.ok(urls.every(url => url === 'https://api.github.com/repos/trojanuary/pair/releases?per_page=30'));
  await assert.rejects(latestBuild(async () => new Response(null, { status: 503 }), installed, 'arm64'), /503/);
});
