const { createHash } = require('node:crypto');
const {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFHexString, PDFString,
  decodePDFRawStream,
} = require('pdf-lib');

const key = PDFName.of;
const text = value => PDFHexString.fromText(String(value || ''));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = /^[a-f0-9]{64}$/;
const manifestKey = key('PairedXWorkspace');
const markKey = key('PairedXDocument');
const load = bytes => PDFDocument.load(bytes, { updateMetadata: false });

function fileTree(pdf, create) {
  const namesKey = key('Names');
  let names = pdf.catalog.lookupMaybe(namesKey, PDFDict);
  if (!names && create) { names = pdf.context.obj({}); pdf.catalog.set(namesKey, names); }
  if (!names) return null;
  let tree = names.lookupMaybe(key('EmbeddedFiles'), PDFDict);
  if (!tree && create) { tree = pdf.context.obj({}); names.set(key('EmbeddedFiles'), tree); }
  return tree;
}

// Existing PDFs may use a nested name tree. Retain every foreign attachment and its original key.
function attachmentPairs(node, seen = new Set()) {
  if (seen.has(node)) throw new Error('Invalid embedded-file list in this PDF.');
  seen.add(node);
  const list = node.lookupMaybe(key('Names'), PDFArray);
  const pairs = [];
  if (list) for (let i = 0; i < list.size(); i += 2) pairs.push([list.lookup(i), list.get(i + 1)]);
  const kids = node.lookupMaybe(key('Kids'), PDFArray);
  if (kids) for (let i = 0; i < kids.size(); i++) pairs.push(...attachmentPairs(kids.lookup(i, PDFDict), seen));
  return pairs;
}

function setPairs(pdf, tree, pairs) {
  pairs.sort(([a], [b]) => Buffer.compare(a.asBytes(), b.asBytes()));
  tree.delete(key('Kids'));
  tree.delete(key('Limits'));
  tree.set(key('Names'), pdf.context.obj(pairs.flat()));
}

async function readDocument(bytes) {
  const pdf = await load(bytes);
  const revision = digest(bytes);
  const fileRef = pdf.catalog.get(manifestKey);
  if (!fileRef) return { bytes, documentId: revision, revision, annotations: null };
  const file = pdf.context.lookup(fileRef, PDFDict);
  const streamRef = file.lookup(key('EF'), PDFDict).get(key('F'));
  const stream = pdf.context.lookup(streamRef, PDFRawStream);
  const data = JSON.parse(Buffer.from(decodePDFRawStream(stream).decode()).toString('utf8'));
  if (data.format !== 'PairedX' || data.version !== 1 || !identity.test(data.documentId) || !Array.isArray(data.annotations)) {
    throw new Error('This PairedX document needs a newer reader or its note data is damaged.');
  }

  // The shared reader draws editable overlays. Keep its working PDF free of our baked-in marks.
  // Drop only objects this writer owns, so subsequent saves also reflect edits and deletions.
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    for (let i = (annots?.size() || 0) - 1; i >= 0; i--) {
      const ref = annots.get(i);
      const owner = pdf.context.lookupMaybe(ref, PDFDict)?.get(markKey);
      if (owner?.decodeText?.() === data.documentId) {
        annots.remove(i);
        if (ref instanceof PDFRef) pdf.context.delete(ref);
      }
    }
  }
  const tree = fileTree(pdf, false);
  if (tree) setPairs(pdf, tree, attachmentPairs(tree).filter(([, ref]) => ref !== fileRef));
  pdf.catalog.delete(manifestKey);
  pdf.context.delete(fileRef);
  pdf.context.delete(streamRef);
  return { bytes: await pdf.save({ updateFieldAppearances: false }), documentId: data.documentId, revision, annotations: data.annotations };
}

// PairedX rectangles are fractions of the displayed PDF.js viewport, including page rotation.
function pointOnPage(page, u, v) {
  const c = page.getCropBox(), m = page.getMediaBox();
  const x = Math.max(c.x, m.x), y = Math.max(c.y, m.y);
  const right = Math.min(c.x + c.width, m.x + m.width), top = Math.min(c.y + c.height, m.y + m.height);
  const w = right - x, h = top - y;
  switch ((page.getRotation().angle % 360 + 360) % 360) {
    case 90: return [x + v * w, y + u * h];
    case 180: return [right - u * w, y + v * h];
    case 270: return [right - v * w, top - u * h];
    default: return [x + u * w, top - v * h];
  }
}

function addMark(pdf, page, note, documentId) {
  const rects = (note.rects || []).filter(r => r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0);
  const kind = note.source_type === 'screenshot' ? 'Square' : note.source_type === 'text' && rects.length ? 'Highlight' : 'Text';
  if (!rects.length) rects.push({ x: 0.035, y: 0.035, w: 0.025, h: 0.025 });
  const points = rects.flatMap(({ x, y, w, h }) => [pointOnPage(page, x, y), pointOnPage(page, x + w, y),
    pointOnPage(page, x, y + h), pointOnPage(page, x + w, y + h)]);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const transcript = (note.messages || []).map(m => (m.actor === 'ai' ? 'PairedX AI' : 'Reader') + ': ' +
    (m.text || m.title || m.ascii || 'Generated visual')).join('\n\n');
  const mark = pdf.context.obj({
    Type: 'Annot', Subtype: kind, P: page.ref, Rect: [x0, y0, x1, y1], F: 4,
    T: text('PairedX'), NM: text('PairedX-' + note.id), PairedXDocument: text(documentId),
    Contents: text(transcript || note.caption || note.selected_text || 'PairedX note'),
    C: kind === 'Square' ? [0.15, 0.47, 0.47] : [1, 0.85, 0.2],
  });
  if (kind === 'Highlight') mark.set(key('QuadPoints'), pdf.context.obj(points.flat()));
  if (kind === 'Square') mark.set(key('BS'), pdf.context.obj({ W: 1.5 }));
  page.node.addAnnot(pdf.context.register(mark));
}

async function writeDocument(bytes, documentId, annotations) {
  if (!identity.test(documentId) || !Array.isArray(annotations)) throw new Error('Invalid PairedX document.');
  const pdf = await load(bytes);
  if (pdf.catalog.has(manifestKey)) throw new Error('Expected the editable PDF before annotations were applied.');
  const tree = fileTree(pdf, true);
  const pairs = attachmentPairs(tree);
  const names = new Set(pairs.map(([name]) => name.decodeText()));
  let name = 'pairedx.notes.json';
  for (let i = 2; names.has(name); i++) name = 'pairedx-' + i + '.notes.json';
  const data = Buffer.from(JSON.stringify({ format: 'PairedX', version: 1, documentId, annotations }));
  const stream = pdf.context.register(pdf.context.flateStream(data, { Type: 'EmbeddedFile', Subtype: 'application/json', Params: { Size: data.length } }));
  const file = pdf.context.register(pdf.context.obj({ Type: 'Filespec', F: PDFString.of(name), UF: text(name), EF: { F: stream } }));
  pdf.catalog.set(manifestKey, file);
  setPairs(pdf, tree, [...pairs, [PDFString.of(name), file]]);
  const pages = pdf.getPages();
  for (const note of annotations) {
    if (!pages[note.page - 1]) throw new Error('A note refers to a missing PDF page.');
    addMark(pdf, pages[note.page - 1], note, documentId);
  }
  return pdf.save({ updateFieldAppearances: false });
}

module.exports = { readDocument, writeDocument, digest };

