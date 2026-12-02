const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument, PDFName, PDFArray, PDFHexString, degrees } = require('pdf-lib');
const { readDocument, writeDocument, digest } = require('../documents.cjs');
const { documentFiles } = require('../files.cjs');

const note = {
  id: 'ann_test', page: 1, source_type: 'text', selected_text: 'Evidence',
  rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }], manual_tags: ['important'],
  messages: [{ actor: 'you', type: 'comment', text: 'Which evidence?' }, { actor: 'ai', type: 'ai_answer', text: 'This passage.' }],
};
async function sample() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 600]);
  page.setCropBox(20, 30, 300, 450);
  page.setRotation(degrees(90));
  page.drawText('Evidence');
  page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [25, 25, 40, 40] })));
  await pdf.attach(Buffer.from('existing attachment'), 'pairedx.notes.json');
  return pdf.save();
}
test('PDF round trip preserves identity, rotated coordinates, other marks and attachments', async () => {
  const input = await sample();
  const id = digest(input);
  const saved = await writeDocument(input, id, [note]);
  const pdf = await PDFDocument.load(saved);
  const arr = pdf.getPages()[0].node.Annots();
  assert.equal(arr.size(), 2);
  const mark = arr.lookup(1);
  assert.equal(mark.get(PDFName.of('Subtype')).toString(), '/Highlight');
  assert.match(mark.get(PDFName.of('Contents')).decodeText(), /PairedX AI: This passage/);
  assert.deepEqual(mark.lookup(PDFName.of('QuadPoints'), PDFArray).asArray().map(n => Math.round(n.asNumber())), [80,75,80,210,110,75,110,210]);
  const opened = await readDocument(saved);
  assert.equal(opened.documentId, id);
  assert.deepEqual(opened.annotations, [note]);
  const clean = await PDFDocument.load(opened.bytes);
  assert.equal(clean.getPages()[0].node.Annots().size(), 1);
  const originalAttachments = clean.catalog.lookup(PDFName.of('Names')).lookup(PDFName.of('EmbeddedFiles')).lookup(PDFName.of('Names'));
  assert.equal(originalAttachments.size(), 2);
  assert.equal(originalAttachments.lookup(0).decodeText(), 'pairedx.notes.json');
  const resaved = await writeDocument(opened.bytes, opened.documentId, []);
  assert.deepEqual((await readDocument(resaved)).annotations, []);
  assert.equal((await PDFDocument.load(resaved)).getPages()[0].node.Annots().size(), 1);
});

test('file grants, Save As, cancellation and failed writes preserve the on-disk document', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pairedx-files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const original = path.join(dir, 'original.pdf'), copy = path.join(dir, 'copy.pdf');
  const bytes = await sample();
  await fs.writeFile(original, bytes);
  let files = await documentFiles(dir);
  const input = await files.open(original);
  const payload = { ...input, annotations: [note] };
  const skipDialog = () => { throw new Error('Unexpected save dialog'); };
  const saved = await files.save(payload, skipDialog);
  assert.equal(saved.token, input.token);
  const afterSave = await fs.readFile(original);
  assert.deepEqual((await readDocument(afterSave)).annotations, [note]);
  files = await documentFiles(dir);
  assert.equal(await files.save({ ...payload, saveAs: true }, async () => null), null);
  const newCopy = await files.save({ ...payload, saveAs: true }, async () => copy);
  assert.notEqual(newCopy.token, input.token);
  assert.equal((await files.open(copy)).documentId, input.documentId);
  if (process.getuid?.() !== 0) {
    await fs.chmod(original, 0o444);
    await assert.rejects(files.save(payload, skipDialog), /read-only/);
    await fs.chmod(original, 0o600);
    assert.deepEqual(await fs.readFile(original), afterSave);
  }
  await fs.writeFile(original, bytes); // a different application changed the paper
  await assert.rejects(files.save(payload, skipDialog), /changed on disk/);
  assert.deepEqual(await fs.readFile(original), Buffer.from(bytes));
});

test('retains external comment edits, deletions and reply links across repeated PairedX saves', async () => {
  const input = await sample(), id = digest(input);
  const saved = await writeDocument(input, id, [note, { ...note, id: 'ann_figure', source_type: 'screenshot' }]);
  const pdf = await PDFDocument.load(saved);
  const page = pdf.getPages()[0], annots = page.node.Annots();
  const name = PDFName.of;
  const parent = annots.get(1);
  // Emulate an editor that rewrites standard annotations and strips private metadata.
  const mark = annots.lookup(1);
  mark.set(name('Contents'), PDFHexString.fromText('Edited by another reader.'));
  mark.delete(name('PairedXDocument'));
  for (let i = annots.size() - 1; i >= 0; i--) {
    const a = annots.lookup(i);
    if ([name('PairedXNoteID'), name('PairedXFigureNoteID')].some(k => a.lookup(k)?.decodeText?.() === 'ann_figure')) annots.remove(i);
  }
  page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [5, 5, 15, 15], IRT: parent })));
  pdf.catalog.delete(name('PairedXWorkspace'));
  let bytes = await pdf.save();
  for (let attempt = 0; attempt < 2; attempt++) {
    const opened = await readDocument(bytes);
    assert.equal(opened.documentId, id);
    assert.equal(opened.annotations[0].messages.filter(m => m.actor === 'pdf_reviewer').length, 1);
    assert.equal(opened.annotations[1].nativeMarkRemoved, true);
    bytes = await writeDocument(opened.bytes, id, opened.annotations);
    const output = await PDFDocument.load(bytes);
    const marks = output.getPages()[0].node.Annots().asArray().map(ref => output.context.lookup(ref));
    assert.equal(marks.some(a => a.get(name('Subtype')) === name('Square')), false);
    const reply = marks.find(a => a.has(name('IRT')));
    assert.equal(reply.lookup(name('IRT')).lookup(name('Contents')).decodeText(), 'Edited by another reader.');
  }
});


test('recovers rich notes from surviving native annotations after PDFKit-style metadata loss', async () => {
  const input = await sample(), id = digest(input);
  const screenshot = { ...note, id: 'ann_capture', source_type: 'screenshot', screenshot: 'data:image/png;base64,YQ==' };
  const pdf = await PDFDocument.load(await writeDocument(input, id, [note, screenshot]));
  pdf.catalog.delete(PDFName.of('Names'));
  pdf.catalog.delete(PDFName.of('PairedXWorkspace'));
  const marks = pdf.getPages()[0].node.Annots();
  for (let i = 0; i < marks.size(); i++) marks.lookup(i).delete(PDFName.of('NM'));
  marks.lookup(1).set(PDFName.of('Contents'), PDFHexString.fromText('A native revision.'));
  const recovered = await readDocument(await pdf.save());
  assert.equal(recovered.documentId, id);
  assert.deepEqual(recovered.annotations.find(a => a.id === screenshot.id), screenshot);
  const thread = recovered.annotations.find(a => a.id === note.id).messages;
  assert.deepEqual(thread.slice(0, 2), note.messages);
  assert.equal(thread.at(-1).text, 'A native revision.');
});

test('a figure discussion stays one editable thread across native sticky edits, replies and deletions', async () => {
  const input = await sample(), id = digest(input), key = PDFName.of;
  const figure = { ...note, id: 'figure', source_type: 'screenshot', screenshot: 'data:image/png;base64,YQ==' };
  const saved = await writeDocument(input, id, [figure]);
  assert.deepEqual((await readDocument(saved)).annotations, [figure]);
  for (const removed of [null, 'Square', 'Text']) {
    const pdf = await PDFDocument.load(saved), page = pdf.getPages()[0], marks = page.node.Annots();
    pdf.catalog.delete(key('Names'));
    pdf.catalog.delete(key('PairedXWorkspace'));
    for (let i = marks.size() - 1; i >= 0; i--) {
      const mark = marks.lookup(i);
      if (!mark.has(key('PairedXDocument'))) continue;
      mark.delete(key('NM')); // PDFKit may keep only the private strings.
      const subtype = mark.lookup(key('Subtype'));
      if (removed && subtype === key(removed)) { marks.remove(i); continue; }
      if (subtype === key('Text')) {
        assert.match(mark.lookup(key('Contents')).decodeText(), /Which evidence/);
        mark.set(key('Contents'), PDFHexString.fromText('Edited in the sidebar.'));
        page.node.addAnnot(pdf.context.register(pdf.context.obj({
          Type: 'Annot', Subtype: 'Text', Rect: [30, 40, 45, 55], IRT: marks.get(i),
          Contents: PDFHexString.fromText('Independent reply'),
        })));
      }
    }
    let bytes = await pdf.save();
    for (let repeat = 0; repeat < 2; repeat++) {
      const opened = await readDocument(bytes);
      assert.equal(opened.annotations.length, 1);
      const [restored] = opened.annotations;
      assert.equal(restored.screenshot, figure.screenshot);
      assert.equal(restored.nativeFigurePart, removed === 'Square' ? 'comment' : removed === 'Text' ? 'outline' : undefined);
      const edits = restored.messages.filter(m => m.actor === 'pdf_reviewer');
      assert.deepEqual(edits.map(m => m.text), removed === 'Text' ? [] : ['Edited in the sidebar.']);
      bytes = await writeDocument(opened.bytes, id, opened.annotations);
      const again = await PDFDocument.load(bytes);
      const all = again.getPages()[0].node.Annots().asArray().map(ref => again.context.lookup(ref));
      assert.equal(all.filter(a => a.has(key('PairedXDocument'))).length, removed ? 1 : 2);
      if (removed !== 'Text') {
        const reply = all.find(a => a.lookup(key('Contents'))?.decodeText?.() === 'Independent reply');
        assert.equal(reply.lookup(key('IRT')).lookup(key('PairedXFigureNoteID')).decodeText(), figure.id);
      }
    }
  }
});
