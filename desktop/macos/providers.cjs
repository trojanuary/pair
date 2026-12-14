const fs = require('node:fs/promises');
const { readOptional, replaceFile } = require('./files.cjs');

const openRouter = 'https://openrouter.ai/api/v1';
const defaultCompat = 'https://api.openai.com/v1';
function compatibleBase(value) {
  const url = new URL(value || defaultCompat);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS provider URL, or HTTP on this Mac for a local model.');
  }
  return url.href.replace(/\/+$/, '');
}

// Keys are kept in a file only this Mac account can read, not in the keychain. Builds before the Developer
// ID were signed ad hoc, so macOS treated every update as a new app and asked for the login password
// before it read a keychain item; choosing Deny there left saved keys unusable.
function providerKeys(filename) {
  async function read() {
    const bytes = await readOptional(filename);
    return bytes ? JSON.parse(bytes) : {};
  }
  const status = keys => ({ openrouter: !!keys.openrouter, compat: !!(keys.compat && keys.compatBase) });
  return {
    status: async () => status(await read()),
    async update(changes) {
      const saved = await read();
      const next = { ...saved };
      if (typeof changes.openrouter === 'string') next.openrouter = changes.openrouter.trim();
      if (typeof changes.compat === 'string') {
        next.compat = changes.compat.trim();
        next.compatBase = next.compat ? compatibleBase(changes.compatBase) : '';
      } else if (next.compat && next.compatBase && compatibleBase(changes.compatBase) !== next.compatBase) {
        throw new Error('Enter a key for the new endpoint, or clear the saved key.');
      }
      if (!next.openrouter && !next.compat) await fs.rm(filename, { force: true });
      else if (JSON.stringify(next) !== JSON.stringify(saved)) await replaceFile(filename, JSON.stringify(next), 0o600);
      return status(next);
    },
    async forRequest(provider) {
      if (!['openrouter', 'compat'].includes(provider)) throw new Error('Choose an AI provider in Settings.');
      const keys = await read();
      if (!status(keys)[provider]) throw new Error('Add your own provider key in Settings → AI & Tools to use AI.');
      return { key: keys[provider], base: provider === 'openrouter' ? openRouter : compatibleBase(keys.compatBase) };
    },
  };
}

function chatBody(request) {
  const { model, system = '', user = '', image, tools } = request;
  const agent = request.mode === 'agent';
  const limit = agent ? 1500 : request.maxTokens || 900;
  const body = { model, ...(/(^|\/)(gpt-5|o\d)/.test(model) ? { max_completion_tokens: limit + 4000 } : { max_tokens: limit }) };
  if (agent) {
    body.messages = request.messages;
    if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
  } else {
    const router = request.provider === 'openrouter';
    const text = router && system ? system + '\n\n' + user : user;
    const content = image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: 'data:' + image.mime + ';base64,' + image.b64 } }] : text;
    body.messages = router ? [{ role: 'user', content }] : [{ role: 'system', content: system }, { role: 'user', content }];
    if (router && request.web) body.plugins = [{ id: 'web', max_results: 3 }];
  }
  return body;
}

const raster = /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i;
async function generatedImage(json, router, fetch) {
  const message = json.choices?.[0]?.message;
  const part = message?.images?.[0] || (Array.isArray(message?.content) && message.content.find(p => p.image_url));
  const result = router ? part?.image_url?.url || part?.url :
    json.data?.[0]?.b64_json ? 'data:image/png;base64,' + json.data[0].b64_json : json.data?.[0]?.url;
  if (raster.test(result)) return result;
  // OpenRouter returns inline images. A compatible image endpoint may issue a short-lived download URL.
  if (!router && typeof result === 'string' && result.startsWith('https://')) {
    const res = await fetch(result, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(60000) });
    const mime = res.headers.get('content-type')?.split(';')[0];
    if (res.ok && /^image\/(?:png|jpeg|webp|gif)$/i.test(mime)) {
      return 'data:' + mime + ';base64,' + Buffer.from(await res.arrayBuffer()).toString('base64');
    }
  }
  throw new Error('The chosen model did not return an image. Check the image model in Settings.');
}

async function requestAI(kind, request, keys, fetch) {
  if (!['text', 'image'].includes(kind)) throw new Error('Unknown AI request.');
  const { key, base } = await keys.forRequest(request.provider);
  const router = request.provider === 'openrouter';
  const image = kind === 'image';
  const endpoint = image && !router ? '/images/generations' : '/chat/completions';
  let body;
  if (!image) body = chatBody(request);
  else if (router) body = { model: request.model, modalities: ['image', 'text'], messages: [{ role: 'user', content: request.prompt }] };
  else body = { model: request.model, prompt: request.prompt, size: '1024x1024', n: 1 };
  let response;
  try {
    response = await fetch(base + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body), credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000),
    });
  } catch { throw new Error('Could not reach your AI provider. Check your connection and try again.'); }
  if (!response.ok) {
    const reason = { 401: 'Check your API key in Settings.', 403: 'Check your key permissions and model access.',
      402: 'Check the balance on your provider account.', 429: 'Your provider rate limit was reached.' }[response.status];
    const failure = await response.json().catch(() => ({}));
    const detail = typeof failure.error?.message === 'string' ? failure.error.message.replaceAll(key, '[redacted]').slice(0, 350) : '';
    throw new Error('AI provider error ' + response.status + '. ' + (reason || detail || 'Check the selected model in Settings.'));
  }
  const json = await response.json();
  if (image) return { image: await generatedImage(json, router, fetch) };
  const message = json.choices?.[0]?.message;
  if (!message) throw new Error('Your AI provider returned an empty response.');
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  return request.mode === 'agent' ? { content, tool_calls: message.tool_calls || null } : { text: content };
}

module.exports = { providerKeys, requestAI };
