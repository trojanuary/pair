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

test('update checks distinguish current builds, reruns, expired artifacts and offline errors', async () => {
  const installed = { number: 10, attempt: 1 };
  const run = { id: 42, run_number: 10, run_attempt: 1, head_repository: { full_name: 'trojanuary/pair' }, conclusion: 'success', event: 'push', head_branch: 'mac-app' };
  const zip = { id: 456, name: 'PairedX-mac-arm64', expired: false, created_at: '2026-12-02T12:05:00Z' };
  const check = (changes, artifacts) => latestBuild(async url => {
    if (url.includes('/workflows/')) return Response.json({ workflow_runs: [{ ...run, ...changes }] });
    if (url.endsWith('/attempts/2')) return Response.json({ run_started_at: '2026-12-02T12:00:00Z' });
    assert.ok(url.endsWith('/runs/42/artifacts'));
    return Response.json({ artifacts });
  }, installed, 'arm64');
  assert.deepEqual(await check({}, []), { current: true });
  assert.deepEqual(await check({ run_number: 8 }, [zip]), { current: true });
  assert.deepEqual(await check({ run_number: 11 }, [{ ...zip, expired: true }]), {});
  assert.deepEqual(await check({ run_number: 11, head_branch: 'other' }, [zip]), {});
  assert.deepEqual(await check({ run_number: 11, conclusion: 'failure' }, [zip]), {});
  assert.equal((await check({ run_attempt: 2 }, [zip])).url, 'https://github.com/trojanuary/pair/actions/runs/42/artifacts/456');
  assert.deepEqual(await check({ run_attempt: 2 }, [{ ...zip, created_at: '2026-12-02T11:55:00Z' }]), { current: true });
  assert.equal((await check({ run_attempt: 3 }, [zip])).url, 'https://github.com/trojanuary/pair/actions/runs/42/artifacts/456');
  await assert.rejects(latestBuild(async () => new Response(null, { status: 503 }), installed, 'arm64'), /503/);
});
