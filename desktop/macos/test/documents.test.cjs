const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { deflateSync } = require('node:zlib');
const { PDFDocument, PDFName, PDFArray, PDFHexString, PDFString, degrees } = require('pdf-lib');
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

async function pageEditFixture() {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) pdf.addPage([400, 600]).drawText('Page ' + (i + 1));
  const bytes = await pdf.save();
  return writeDocument(bytes, digest(bytes), [{ ...note, page: 2 }]);
}
const nativeRect = mark => mark.lookup(PDFName.of('Rect'), PDFArray).asArray().map(n => n.asNumber());
const closeRect = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 1e-7, `${actual} != ${expected}`));
};

for (const recover of [false, true]) {
  for (const operation of ['delete-before', 'insert-before', 'reorder']) {
    test(`native note follows page ${operation}, metadata recovery=${recover}`, async () => {
      const pdf = await PDFDocument.load(await pageEditFixture());
      let expected;
      if (operation === 'delete-before') { pdf.removePage(0); expected = 1; }
      if (operation === 'insert-before') { pdf.insertPage(0, [400, 600]); expected = 3; }
      if (operation === 'reorder') {
        const annotated = pdf.getPages()[1]; pdf.removePage(1); pdf.insertPage(0, annotated); expected = 1;
      }
      if (recover) { pdf.catalog.delete(PDFName.of('Names')); pdf.catalog.delete(PDFName.of('PairedXWorkspace')); }
      let bytes = await pdf.save();
      for (let repeat = 0; repeat < 2; repeat++) {
        const opened = await readDocument(bytes);
        assert.equal(opened.annotations[0].page, expected);
        bytes = await writeDocument(opened.bytes, opened.documentId, opened.annotations);
        const saved = await PDFDocument.load(bytes);
        assert.equal(saved.getPages()[expected - 1].node.Annots().size(), 1);
        assert.equal(saved.getPages().reduce((sum, p) => sum + (p.node.Annots()?.size() || 0), 0), 1);
      }
    });
  }
}

test('deleting the annotated page retains the thread without recreating a mark or blocking save', async () => {
  const pdf = await PDFDocument.load(await pageEditFixture());
  pdf.removePage(2); pdf.removePage(1);
  let bytes = await pdf.save();
  for (let repeat = 0; repeat < 2; repeat++) {
    const opened = await readDocument(bytes);
    assert.equal(opened.annotations[0].nativeMarkRemoved, true);
    assert.deepEqual(opened.annotations[0].messages, note.messages);
    bytes = await writeDocument(opened.bytes, opened.documentId, opened.annotations);
    assert.equal((await PDFDocument.load(bytes)).getPages()[0].node.Annots()?.size() || 0, 0);
  }
});

for (const rotation of [0, 90, 180, 270]) for (const recover of [false, true]) {
  test(`native geometry edits survive rotation=${rotation}, metadata recovery=${recover}`, async () => {
    const original = await PDFDocument.create();
    const sheet = original.addPage([400, 600]);
    sheet.setCropBox(20, 30, 300, 450); sheet.setRotation(degrees(rotation));
    const input = await original.save();
    const figure = { ...note, id: 'moved-figure', source_type: 'screenshot', screenshot: 'data:image/png;base64,YQ==' };
    const pdf = await PDFDocument.load(await writeDocument(input, digest(input), [note, figure]));
    const marks = pdf.getPages()[0].node.Annots();
    const rectangles = { Highlight: [80, 90, 190, 140], Square: [120, 180, 260, 270], Text: [40, 300, 56, 316] };
    for (let i = 0; i < marks.size(); i++) {
      const mark = marks.lookup(i), kind = mark.lookup(PDFName.of('Subtype')).toString().slice(1);
      mark.set(PDFName.of('Rect'), pdf.context.obj(rectangles[kind]));
      if (kind === 'Highlight') mark.set(PDFName.of('QuadPoints'), pdf.context.obj([80, 140, 190, 140, 80, 90, 190, 90]));
    }
    if (recover) { pdf.catalog.delete(PDFName.of('Names')); pdf.catalog.delete(PDFName.of('PairedXWorkspace')); }
    let bytes = await pdf.save();
    for (let repeat = 0; repeat < 2; repeat++) {
      const opened = await readDocument(bytes);
      assert.equal(opened.annotations.find(n => n.id === figure.id).screenshot, figure.screenshot);
      bytes = await writeDocument(opened.bytes, opened.documentId, opened.annotations);
      const saved = await PDFDocument.load(bytes), restored = saved.getPages()[0].node.Annots();
      assert.equal(restored.size(), 3);
      for (let i = 0; i < restored.size(); i++) {
        const mark = restored.lookup(i), kind = mark.lookup(PDFName.of('Subtype')).toString().slice(1);
        closeRect(nativeRect(mark), rectangles[kind]);
      }
    }
  });
}

for (const recover of [false, true]) for (const keepOutline of [false, true]) {
  test(`a figure sticky moved to another page stays independent, outline=${keepOutline}, recovery=${recover}`, async () => {
    const source = await PDFDocument.create(); source.addPage([400, 600]); source.addPage([400, 600]);
    const input = await source.save();
    const figure = { ...note, source_type: 'screenshot', screenshot: 'data:image/png;base64,YQ==' };
    const pdf = await PDFDocument.load(await writeDocument(input, digest(input), [figure]));
    const first = pdf.getPages()[0], second = pdf.getPages()[1], marks = first.node.Annots();
    const sticky = marks.get(1);
    marks.remove(1);
    if (!keepOutline) marks.remove(0);
    pdf.context.lookup(sticky).set(PDFName.of('P'), second.ref);
    pdf.context.lookup(sticky).set(PDFName.of('Rect'), pdf.context.obj([200, 300, 220, 320]));
    second.node.addAnnot(sticky);
    if (recover) { pdf.catalog.delete(PDFName.of('Names')); pdf.catalog.delete(PDFName.of('PairedXWorkspace')); }
    let bytes = await pdf.save();
    for (let repeat = 0; repeat < 2; repeat++) {
      const opened = await readDocument(bytes);
      const restored = opened.annotations[0];
      assert.equal(restored.page, keepOutline ? 1 : 2);
      assert.deepEqual(restored.rects, figure.rects, 'The sticky is not the captured region');
      assert.equal(restored.screenshot, figure.screenshot);
      bytes = await writeDocument(opened.bytes, opened.documentId, opened.annotations);
      const output = await PDFDocument.load(bytes), pages = output.getPages();
      assert.equal(pages[0].node.Annots()?.size() || 0, keepOutline ? 1 : 0);
      assert.equal(pages[1].node.Annots().size(), 1);
      const comment = pages[1].node.Annots().lookup(0);
      closeRect(nativeRect(comment), [200, 300, 220, 320]);
      assert.equal(comment.get(PDFName.of('P')), pages[1].ref);
    }
  });
}

test('a figure sticky location is only taken from a sticky in the file, so a crafted one cannot block saving', async () => {
  const source = await PDFDocument.create(); source.addPage([400, 600]);
  const input = await source.save();
  const figure = { ...note, id: 'crafted-figure', source_type: 'screenshot', screenshot: 'data:image/png;base64,YQ==' };
  const pdf = await PDFDocument.load(await writeDocument(input, digest(input), [figure]));
  // Keep only the unpaired outline, carrying its own copy of the note with a sticky on a missing page.
  const marks = pdf.getPages()[0].node.Annots();
  const outline = marks.lookup(0);
  assert.equal(outline.lookup(PDFName.of('Subtype')).toString(), '/Square');
  marks.remove(1);
  outline.delete(PDFName.of('PairedXFigurePair'));
  outline.delete(PDFName.of('IRT'));
  const crafted = { ...figure, nativeFigureComment: { page: 99, rect: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } } };
  outline.set(PDFName.of('PairedXNoteData'), PDFString.of(deflateSync(JSON.stringify(crafted)).toString('base64')));
  pdf.catalog.delete(PDFName.of('Names')); pdf.catalog.delete(PDFName.of('PairedXWorkspace'));
  const opened = await readDocument(await pdf.save());
  assert.equal(opened.annotations[0].nativeFigureComment, undefined);
  const saved = await PDFDocument.load(await writeDocument(opened.bytes, opened.documentId, opened.annotations));
  assert.equal(saved.getPages()[0].node.Annots().size(), 2, 'the outline and a fresh sticky beside it');
});

test('a figure note with a full-size screenshot is recovered when an editor drops the embedded file', async () => {
  const source = await PDFDocument.create(); source.addPage([400, 600]);
  const input = await source.save();
  // About 300,000 characters, like a real capture. pdf-lib's decodeText() overflows on strings this long.
  const screenshot = 'data:image/png;base64,' + require('node:crypto').randomBytes(220 * 1024).toString('base64');
  const figure = { ...note, id: 'large-figure', source_type: 'screenshot', screenshot };
  const pdf = await PDFDocument.load(await writeDocument(input, digest(input), [figure]));
  pdf.catalog.delete(PDFName.of('Names')); pdf.catalog.delete(PDFName.of('PairedXWorkspace'));
  const opened = await readDocument(await pdf.save());
  assert.equal(opened.annotations.length, 1);
  assert.equal(opened.annotations[0].screenshot, screenshot);
});

test('a comment edited in another reader A, then B, then back to A ends as A, and rereading adds nothing', async () => {
  const source = await PDFDocument.create(); source.addPage([400, 600]);
  const input = await source.save();
  let bytes = await writeDocument(input, digest(input), [note]);
  const primary = async pdfBytes => {
    const pdf = await PDFDocument.load(pdfBytes);
    const ref = pdf.getPages()[0].node.Annots().asArray().find(r => pdf.context.lookup(r).lookup(PDFName.of('PairedXNoteID'))?.decodeText() === note.id);
    return { pdf, mark: pdf.context.lookup(ref) };
  };
  for (const text of ['A: original correction', 'B: revised correction', 'A: original correction']) {
    const { pdf, mark } = await primary(bytes);
    mark.set(PDFName.of('Contents'), PDFHexString.fromText(text));   // as another reader saves an edit
    const edited = await pdf.save();
    const first = await readDocument(edited), again = await readDocument(edited);
    assert.deepEqual(again.annotations[0].messages.map(m => m.id), first.annotations[0].messages.map(m => m.id));
    bytes = await writeDocument(first.bytes, first.documentId, first.annotations);
    assert.equal((await primary(bytes)).mark.lookup(PDFName.of('Contents')).decodeText(), text);
  }
  const reviews = (await readDocument(bytes)).annotations[0].messages.filter(m => m.actor === 'pdf_reviewer');
  assert.deepEqual(reviews.map(m => m.text), ['A: original correction', 'B: revised correction', 'A: original correction']);
});

test('notes are recovered when an editor rewrites their data as a UTF-16 or hex string', async () => {
  const source = await PDFDocument.create(); source.addPage([400, 600]);
  const input = await source.save();
  for (const rewrite of [
    text => PDFString.of('\u00FE\u00FF' + [...text].map(c => '\u0000' + c).join('')),   // UTF-16 literal
    text => PDFHexString.fromText(text),                                                // UTF-16 hex
  ]) {
    const pdf = await PDFDocument.load(await writeDocument(input, digest(input), [note]));
    pdf.catalog.delete(PDFName.of('Names')); pdf.catalog.delete(PDFName.of('PairedXWorkspace'));
    for (const ref of pdf.getPages()[0].node.Annots().asArray()) {
      const mark = pdf.context.lookup(ref);
      const data = mark.lookup(PDFName.of('PairedXNoteData'));
      if (data) mark.set(PDFName.of('PairedXNoteData'), rewrite(Buffer.from(data.asBytes()).toString('latin1')));
    }
    const opened = await readDocument(await pdf.save());
    assert.equal(opened.annotations?.length, 1);
    assert.equal(opened.annotations[0].id, note.id);
  }
});
