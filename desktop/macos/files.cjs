const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readDocument, writeDocument, digest } = require('./documents.cjs');

async function replaceFile(filename, bytes, mode = 0o600, beforeReplace) {
  const temp = path.join(path.dirname(filename), '.pairedx-' + randomUUID() + '.tmp');
  const handle = await fs.open(temp, 'wx', mode);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.chmod(mode);
      await handle.sync();
    } finally { await handle.close(); }
    if (beforeReplace) await beforeReplace();
    await fs.rename(temp, filename);
  } finally { await fs.rm(temp, { force: true }); }
}

async function readOptional(filename) {
  try { return await fs.readFile(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function documentFiles(userData) {
  const registry = path.join(userData, 'opened-pdfs.json');
  const content = await readOptional(registry);
  const grants = new Map(content ? Object.entries(JSON.parse(content)) : []);
  async function remember(token, documentId, filename, revision) {
    grants.set(token, { documentId, filename, revision });
    await replaceFile(registry, JSON.stringify(Object.fromEntries(grants)));
  }
  return {
    async open(selected) {
      const filename = await fs.realpath(selected);
      if (!/\.pdf$/i.test(selected) || !(await fs.stat(filename)).isFile()) throw new Error('Choose a PDF file.');
      const document = await readDocument(await fs.readFile(filename));
      const known = [...grants].find(([, g]) => g.filename === filename && g.revision === document.revision);
      const token = known?.[0] || randomUUID();
      if (!known) await remember(token, document.documentId, filename, document.revision);
      return { ...document, token, name: path.basename(selected) };
    },
    async save({ bytes, documentId, token, annotations, name, saveAs }, choosePath) {
      const id = documentId || digest(bytes);
      const grant = grants.get(token);
      if (grant && grant.documentId !== id) throw new Error('Open the matching PDF before saving.');
      const picked = saveAs || !grant;
      let filename = picked ? await choosePath(grant?.filename || path.basename(name || 'Paper.pdf')) : grant.filename;
      if (!filename) return null;
      if (!/\.pdf$/i.test(filename)) throw new Error('Choose a filename ending in .pdf.');
      // Resolve aliases so replacing a file opened through a symlink preserves the link itself.
      try { filename = await fs.realpath(filename); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const previous = await readOptional(filename);
      const expected = previous ? digest(previous) : null;
      const changed = () => new Error('This PDF changed on disk. Open it again or use File → Save As to keep your edits.');
      if (grant?.filename === filename && expected !== grant.revision) throw changed();
      let mode = 0o600;
      if (previous) {
        try { await fs.access(filename, constants.W_OK); }
        catch { throw new Error('This PDF is read-only. Use File → Save As to save a copy.'); }
        mode = (await fs.stat(filename)).mode & 0o777;
      }
      const output = await writeDocument(bytes, id, annotations);
      await replaceFile(filename, output, mode, async () => {
        const current = await readOptional(filename);
        if ((current ? digest(current) : null) !== expected) throw changed();
      });
      const revision = digest(output);
      const savedToken = grant?.filename === filename ? token : randomUUID();
      await remember(savedToken, id, filename, revision);
      return { documentId: id, name: path.basename(filename), revision, token: savedToken };
    },
  };
}

module.exports = { documentFiles, readOptional, replaceFile };

