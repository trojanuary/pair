// PairedX notes inside a PDF: an embedded pairedx.notes.json with every note, plus standard
// annotations that other readers (Apple Preview, Acrobat) show and can edit.
// Shared by the Mac app (desktop/macos/documents.cjs) and the website (src/app.js), so both read
// and write the same files. It only uses pdf-lib and APIs that Node and browsers both provide.
function createPdfNotes({
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFHexString, PDFString,
  decodePDFRawStream,
}) {
const key = PDFName.of;
const text = value => PDFHexString.fromText(String(value || ''));
const utf8 = new TextEncoder(), fromUtf8 = new TextDecoder();
const MAX_DATA = 128 * 1024 * 1024;   // a compressed note must not expand past this
async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}
function latin1(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return binary;
}
// A PDF text string's characters: UTF-16 or UTF-8 when it starts with that byte order mark, otherwise
// one byte per character. (pdf-lib's decodeText() overflows on a note with a full-size screenshot.)
function pdfText(bytes) {
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return fromUtf8.decode(bytes.subarray(3));
  return latin1(bytes);
}
const toBase64 = bytes => btoa(latin1(bytes));
const fromBase64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
function compareBytes(a, b) {
  for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
// Decode a stream in 1 MB steps, so a compression bomb stops at MAX_DATA instead of filling memory.
function inflate(stream) {
  const decoder = decodePDFRawStream(stream);
  let size = 0;
  for (let chunk; (chunk = decoder.getBytes(1 << 20)).length;) {
    if ((size += chunk.length) > MAX_DATA) throw new Error('PairedX note data is too large.');
  }
  return decoder.decode();
}
const identity = /^[a-f0-9]{64}$/;
const manifestKey = key('PairedXWorkspace');
const markKey = key('PairedXDocument');
const noteIdKey = key('PairedXNoteID');
const noteDataKey = key('PairedXNoteData');
const figureCommentKey = key('PairedXFigureNoteID');
const figurePairKey = key('PairedXFigurePair');
const primaryPrefix = 'PairedX-';
const figurePrefix = 'PairedXFigure-';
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
  pairs.sort(([a], [b]) => compareBytes(a.asBytes(), b.asBytes()));
  tree.delete(key('Kids'));
  tree.delete(key('Limits'));
  tree.set(key('Names'), pdf.context.obj(pairs.flat()));
}

function readWorkspace(pdf, ref) {
  const file = pdf.context.lookup(ref, PDFDict);
  const streamRef = file.lookup(key('EF'), PDFDict).get(key('F'));
  const stream = pdf.context.lookup(streamRef, PDFRawStream);
  const data = JSON.parse(fromUtf8.decode(inflate(stream)));
  return { fileRef: ref, streamRef, data };
}

function findWorkspace(pdf) {
  const ref = pdf.catalog.get(manifestKey);
  if (ref) return readWorkspace(pdf, ref);
  // Some PDF editors preserve the standard attachment but drop the private catalog pointer.
  const tree = fileTree(pdf, false);
  if (tree) for (const [name, ref] of attachmentPairs(tree)) {
    if (!/^pairedx(?:-[0-9]+)?\.notes\.json$/.test(name.decodeText())) continue;
    try {
      const workspace = readWorkspace(pdf, ref);
      if (workspace.data?.format === 'PairedX') return workspace;
    } catch { /* A different attachment can have the same filename. */ }
  }
  return null;
}

// Apple PDFKit can discard the embedded-file tree and the standard /NM identifier when
// saving. It retains custom string values on surviving annotations, including their rich note.
function recoverFromMarks(pdf) {
  let documentId;
  const annotations = new Map(), figureNotes = new Set();
  for (const [index, page] of pdf.getPages().entries()) {
    for (const ref of page.node.Annots()?.asArray() || []) {
      const mark = pdf.context.lookupMaybe(ref, PDFDict);
      if (!mark?.has(noteDataKey)) continue;
      const owner = mark.lookup(markKey)?.decodeText?.();
      if (!identity.test(owner)) continue;
      // Pages assembled from different documents retain their independent native markup.
      if (documentId && documentId !== owner) return null;
      try {
        const deflated = fromBase64(pdfText(mark.lookup(noteDataKey).asBytes()));
        const note = JSON.parse(fromUtf8.decode(inflate(PDFRawStream.of(pdf.context.obj({ Filter: 'FlateDecode' }), deflated))));
        const figureId = mark.lookup(figureCommentKey)?.decodeText?.();
        if (typeof note.id !== 'string' || note.id !== (figureId || mark.lookup(noteIdKey)?.decodeText?.())) continue;
        documentId = owner;
        note.page = index + 1;
        if (!figureId || !annotations.has(note.id)) annotations.set(note.id, note);
        if (figureId || mark.has(figurePairKey)) figureNotes.add(note.id);
      } catch { /* Keep the original native mark if an editor damaged its private data. */ }
    }
  }
  return documentId ? { data: { format: 'PairedX', version: 1, documentId,
    annotations: [...annotations.values()], figureNotes: [...figureNotes] } } : null;
}

function nativeComment(note) {
  let content = null;
  for (const message of note.messages || []) {
    // Other PDF readers edit the entire plain-text comment. Keep its exact replacement and
    // retain the original structured conversation in the workspace.
    if (message.actor === 'pdf_reviewer') { content = message.text || ''; continue; }
    const speaker = message.actor === 'ai' ? 'PairedX AI' : 'Reader';
    const line = speaker + ': ' + (message.text || message.title || message.ascii || 'Generated visual');
    content = content ? content + '\n\n' + line : line;
  }
  return content ?? (note.caption || note.selected_text || 'PairedX note');
}

async function readDocument(bytes) {
  const pdf = await load(bytes);
  const revision = await sha256(bytes);
  const workspace = findWorkspace(pdf) || recoverFromMarks(pdf);
  if (!workspace) return { bytes, documentId: revision, revision, annotations: null };
  const { fileRef, streamRef, data } = workspace;
  if (data.format !== 'PairedX' || data.version !== 1 || !identity.test(data.documentId) || !Array.isArray(data.annotations)) {
    throw new Error('This PairedX document needs a newer reader or its note data is damaged.');
  }

  const notes = new Map(data.annotations.map(note => [note.id, note]));
  const found = new Set(), removed = new Map(), sharedPayloads = new Set(), edits = new Map(), locations = new Map();
  const paired = new Set(Array.isArray(data.figureNotes) ? data.figureNotes : []);
  const pages = pdf.getPages();
  for (const [index, page] of pages.entries()) {
    const annots = page.node.Annots();
    for (let i = (annots?.size() || 0) - 1; i >= 0; i--) {
      const ref = annots.get(i);
      const mark = pdf.context.lookupMaybe(ref, PDFDict);
      if (!mark) continue;
      const name = mark.lookup(key('NM'))?.decodeText?.() || '';
      const figureId = mark.lookup(figureCommentKey)?.decodeText?.();
      const isComment = !!figureId || name.startsWith(figurePrefix);
      const prefix = isComment ? figurePrefix : primaryPrefix;
      const id = figureId || mark.lookup(noteIdKey)?.decodeText?.() || (name.startsWith(prefix) && name.slice(prefix.length));
      const note = notes.get(id);
      if (!note || (mark.has(markKey) && mark.lookup(markKey)?.decodeText?.() !== data.documentId)) continue;
      if (!locations.has(id)) locations.set(id, {});
      locations.get(id)[isComment ? 'comment' : 'primary'] = { page: index + 1, rects: readMarkRects(page, mark) };
      if (isComment || mark.has(figurePairKey)) paired.add(id);
      const contents = mark.lookup(key('Contents'))?.decodeText?.() || '';
      if (contents.replace(/\r\n?/g, '\n') !== nativeComment(note).replace(/\r\n?/g, '\n')) {
        if (!edits.has(id)) edits.set(id, {});
        edits.get(id)[isComment ? 'comment' : 'primary'] = contents;
      }
      const nativeName = prefix + id;
      found.add(nativeName);
      const payload = mark.get(noteDataKey);
      if (payload instanceof PDFRef) sharedPayloads.add(payload);
      annots.remove(i);
      if (ref instanceof PDFRef) { removed.set(ref, nativeName); pdf.context.delete(ref); }
    }
  }
  for (const ref of sharedPayloads) pdf.context.delete(ref);
  for (const [id, note] of notes) {
    const primary = found.has(primaryPrefix + id), comment = found.has(figurePrefix + id);
    if (primary || comment) delete note.nativeMarkRemoved;
    else note.nativeMarkRemoved = true;
    // The native mark, not the old workspace page number, follows page edits in other readers.
    // A figure's small sticky is independent of its captured region; never use it as that region.
    const location = locations.get(id);
    const anchor = location?.primary || location?.comment;
    if (anchor) note.page = anchor.page;
    if (location?.primary?.rects && !sameRects(location.primary.rects, noteRects(note))) {
      note.rects = location.primary.rects;
    }
    if (paired.has(id)) {
      const sticky = location?.comment;
      if (sticky?.rects) {
        const expected = rectFromPDF(pages[note.page - 1], figureCommentBounds(pages[note.page - 1], noteRects(note)));
        if (sticky.page !== note.page || !sameRects(sticky.rects, [expected])) {
          note.nativeFigureComment = { page: sticky.page, rect: sticky.rects[0] };
        } else delete note.nativeFigureComment;
      } else delete note.nativeFigureComment;
      if (primary && !comment) note.nativeFigurePart = 'outline';
      else if (!primary && comment) note.nativeFigurePart = 'comment';
      else delete note.nativeFigurePart;
    } else delete note.nativeFigureComment;   // only a sticky read from this file may place one
    // Compare both marks against the original thread before applying either edit.
    // An unchanged outline must not undo a change made in Preview's sidebar.
    const change = edits.get(id);
    if (change) for (const content of new Set([change.primary, change.comment])) {
      if (content === undefined) continue;
      const edited = new Date().toISOString();
      // Named by the note, the message it follows and the text: reading the same file again gives the same
      // message, not another one, while going back to an earlier text later is a new edit.
      const previous = note.messages?.length ? note.messages[note.messages.length - 1].id : '';
      const messageId = 'm_pdf_' + (await sha256(utf8.encode(id + '\n' + previous + '\n' + content))).slice(0, 24);
      if (!(note.messages ||= []).some(m => m.id === messageId)) {
        note.messages.push({ id: messageId, actor: 'pdf_reviewer', type: 'comment', text: content, created_at: edited });
      }
      note.updated_at = edited;
    }
  }
  // Remember which native replies and popups point to a mark that will be regenerated.
  for (const page of pdf.getPages()) for (const ref of page.node.Annots()?.asArray() || []) {
    const mark = pdf.context.lookupMaybe(ref, PDFDict);
    for (const link of ['IRT', 'Parent']) {
      const parent = removed.get(mark?.get(key(link)));
      if (parent) { mark.set(key('PairedXLink' + link), text(parent)); mark.delete(key(link)); }
    }
  }
  if (fileRef) {
    const tree = fileTree(pdf, false);
    if (tree) setPairs(pdf, tree, attachmentPairs(tree).filter(([, ref]) => ref !== fileRef));
    pdf.catalog.delete(manifestKey);
    pdf.context.delete(fileRef);
    pdf.context.delete(streamRef);
  }
  return { bytes: await pdf.save({ updateFieldAppearances: false }), documentId: data.documentId, revision, annotations: data.annotations };
}

// PairedX rectangles are fractions of the displayed PDF.js viewport, including page rotation.
function pageBounds(page) {
  const c = page.getCropBox(), m = page.getMediaBox();
  const x = Math.max(c.x, m.x), y = Math.max(c.y, m.y);
  const right = Math.min(c.x + c.width, m.x + m.width), top = Math.min(c.y + c.height, m.y + m.height);
  const w = right - x, h = top - y;
  return { x, y, right, top, w, h };
}
function pointOnPage(page, u, v) {
  const { x, y, right, top, w, h } = pageBounds(page);
  switch ((page.getRotation().angle % 360 + 360) % 360) {
    case 90: return [x + v * w, y + u * h];
    case 180: return [right - u * w, y + v * h];
    case 270: return [right - v * w, top - u * h];
    default: return [x + u * w, top - v * h];
  }
}

function pointInViewport(page, px, py) {
  const { x, y, right, top, w, h } = pageBounds(page);
  switch ((page.getRotation().angle % 360 + 360) % 360) {
    case 90: return [(py - y) / h, (px - x) / w];
    case 180: return [(right - px) / w, (py - y) / h];
    case 270: return [(top - py) / h, (right - px) / w];
    default: return [(px - x) / w, (top - py) / h];
  }
}
function boundsOf(points) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}
function rectFromPDF(page, coordinates) {
  const points = [];
  for (let i = 0; i < coordinates.length; i += 2) points.push(pointInViewport(page, coordinates[i], coordinates[i + 1]));
  const [x, y, right, bottom] = boundsOf(points);
  return { x, y, w: right - x, h: bottom - y };
}
function readMarkRects(page, mark) {
  const numbers = name => {
    const array = mark.lookupMaybe(key(name), PDFArray);
    const values = array?.asArray().map(n => n.asNumber?.());
    return values?.every(Number.isFinite) ? values : null;
  };
  const quads = mark.lookup(key('Subtype')) === key('Highlight') && numbers('QuadPoints');
  let rects;
  if (quads?.length && quads.length % 8 === 0) {
    rects = [];
    for (let i = 0; i < quads.length; i += 8) rects.push(rectFromPDF(page, quads.slice(i, i + 8)));
  } else {
    const rect = numbers('Rect');
    if (rect?.length === 4) rects = [rectFromPDF(page, rect)];
  }
  return rects?.every(r => Object.values(r).every(Number.isFinite) && r.w > 0 && r.h > 0) ? rects : null;
}
const sameRects = (a, b) => a.length === b.length && a.every((r, i) =>
  ['x', 'y', 'w', 'h'].every(k => Math.abs(r[k] - b[i][k]) < 1e-8));
const validRects = note => (note.rects || []).filter(r => r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0);
function noteRects(note) {
  const rects = validRects(note);
  if (!rects.length) rects.push({ x: 0.035, y: 0.035, w: 0.025, h: 0.025 });
  return rects;
}
function pointsOnPage(page, rects) {
  return rects.flatMap(({ x, y, w, h }) => [pointOnPage(page, x, y), pointOnPage(page, x + w, y),
    pointOnPage(page, x, y + h), pointOnPage(page, x + w, y + h)]);
}
function figureCommentBounds(page, rects) {
  const [x0, y0, x1, y1] = boundsOf(pointsOnPage(page, rects));
  return [x0, Math.max(y0, y1 - 16), Math.min(x1, x0 + 16), y1];
}
function addMark(pdf, page, note, documentId, parents, paired) {
  const rects = noteRects(note);
  const kind = note.source_type === 'screenshot' ? 'Square' : note.source_type === 'text' && validRects(note).length ? 'Highlight' : 'Text';
  const points = pointsOnPage(page, rects);
  const [x0, y0, x1, y1] = boundsOf(points);
  const payload = PDFString.of(toBase64(pdf.context.flateStream(utf8.encode(JSON.stringify(note))).getContents()));
  const shared = { Type: 'Annot', P: page.ref, F: 4, T: text('PairedX'), PairedXDocument: text(documentId),
    Contents: text(nativeComment(note)), PairedXNoteData: paired ? pdf.context.register(payload) : payload };
  // Preview lists text notes in its sidebar. Keep the editable rectangle on the
  // page, and share one copy of the rich payload between the two standard marks.
  let sticky, stickyPage = page;
  if (paired && note.nativeFigurePart !== 'outline') {
    let stickyRect = figureCommentBounds(page, rects);
    if (note.nativeFigureComment) {
      stickyPage = pdf.getPages()[note.nativeFigureComment.page - 1];
      if (!stickyPage) throw new Error('A figure comment refers to a missing PDF page.');
      stickyRect = boundsOf(pointsOnPage(stickyPage, noteRects({ rects: [note.nativeFigureComment.rect] })));
    }
    sticky = pdf.context.register(pdf.context.obj({ ...shared, P: stickyPage.ref, Subtype: 'Text', Name: 'Note',
      NM: text(figurePrefix + note.id), PairedXFigureNoteID: text(note.id), C: [1, 0.85, 0.2],
      Rect: stickyRect }));
  }
  if (!paired || note.nativeFigurePart !== 'comment') {
    const mark = pdf.context.obj({ ...shared, Subtype: kind, Rect: [x0, y0, x1, y1],
      NM: text(primaryPrefix + note.id), PairedXNoteID: text(note.id),
      C: kind === 'Square' ? [0.15, 0.47, 0.47] : [1, 0.85, 0.2] });
    if (kind === 'Highlight') mark.set(key('QuadPoints'), pdf.context.obj(points.flat()));
    if (kind === 'Square') mark.set(key('BS'), pdf.context.obj({ W: 1.5 }));
    if (paired) mark.set(figurePairKey, text('1'));
    if (sticky) { mark.set(key('IRT'), sticky); mark.set(key('RT'), key('Group')); }
    const ref = pdf.context.register(mark);
    page.node.addAnnot(ref);
    parents.set(primaryPrefix + note.id, ref);
  }
  if (sticky) { stickyPage.node.addAnnot(sticky); parents.set(figurePrefix + note.id, sticky); }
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
  const figures = new Set(annotations.filter(note => note.source_type === 'screenshot' && !note.nativeMarkRemoved &&
    (note.messages?.length || note.caption?.trim() || note.nativeFigurePart)).map(note => note.id));
  const data = utf8.encode(JSON.stringify({ format: 'PairedX', version: 1, documentId, annotations, figureNotes: [...figures] }));
  const stream = pdf.context.register(pdf.context.flateStream(data, { Type: 'EmbeddedFile', Subtype: 'application/json', Params: { Size: data.length } }));
  const file = pdf.context.register(pdf.context.obj({ Type: 'Filespec', F: PDFString.of(name), UF: text(name), EF: { F: stream } }));
  pdf.catalog.set(manifestKey, file);
  setPairs(pdf, tree, [...pairs, [PDFString.of(name), file]]);
  const pages = pdf.getPages();
  const parents = new Map();
  for (const note of annotations) {
    // Keep the rich thread of a deleted mark in the workspace, even if its page was deleted too.
    if (note.nativeMarkRemoved) continue;
    if (!pages[note.page - 1]) throw new Error('A note refers to a missing PDF page.');
    addMark(pdf, pages[note.page - 1], note, documentId, parents, figures.has(note.id));
  }
  for (const page of pages) for (const ref of page.node.Annots()?.asArray() || []) {
    const mark = pdf.context.lookupMaybe(ref, PDFDict);
    for (const link of ['IRT', 'Parent']) {
      const savedLink = key('PairedXLink' + link);
      if (!mark?.has(savedLink)) continue;
      const parent = parents.get(mark.lookup(savedLink)?.decodeText?.());
      mark.delete(savedLink);
      if (parent) {
        mark.set(key(link), parent);
        if (link === 'Parent' && mark.get(key('Subtype')) === key('Popup')) pdf.context.lookup(parent).set(key('Popup'), ref);
      }
    }
  }
  return pdf.save({ updateFieldAppearances: false });
}

return { readDocument, writeDocument };
}

if (typeof module === 'object') module.exports = createPdfNotes;
