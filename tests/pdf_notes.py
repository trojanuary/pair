"""Notes saved inside a PDF move between the Mac app and the website. Requires Python Playwright and ReportLab."""

import argparse
import base64
import hashlib
import json
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from pdf_selection import paper, serve

# Saves a PDF the way the Mac app does: the Mac app runs this same src/pdf-notes.js with pdf-lib.
MAC_SAVE = """async original => {
  const { writeDocument, readDocument } = createPdfNotes(PDFLib);
  const bytes = Uint8Array.from(atob(original), c => c.charCodeAt(0));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const documentId = [...hash].map(b => b.toString(16).padStart(2, '0')).join('');
  const now = new Date().toISOString();
  const note = (id, text, fields) => ({ id, page: 1, created_at: now, updated_at: now,
    messages: [{ id: 'm_' + id, actor: 'you', type: 'comment', text, created_at: now }], ...fields });
  const saved = await writeDocument(bytes, documentId, [
    note('ann_mac1', 'Written on the Mac', { source_type: 'text', selected_text: 'Selected publications',
      rects: [{ x: 0.07, y: 0.08, w: 0.3, h: 0.025 }] }),
    note('ann_mac2', 'A Mac figure note', { source_type: 'screenshot', rects: [{ x: 0.1, y: 0.5, w: 0.4, h: 0.2 }],
      screenshot: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lhkAAAAASUVORK5CYII=' }),
  ]);
  // Apple Preview can drop the attached notes file when it saves. The notes then come back from the marks.
  const edited = await PDFLib.PDFDocument.load(saved);
  edited.catalog.delete(PDFLib.PDFName.of('Names'));
  edited.catalog.delete(PDFLib.PDFName.of('PairedXWorkspace'));
  // A later save of the same paper: a page was added in Preview, and a note written on it.
  const longer = await PDFLib.PDFDocument.load(bytes);
  const font = await longer.embedFont(PDFLib.StandardFonts.Helvetica);
  longer.addPage([550, 740]).drawText('A page added later', { x: 40, y: 700, size: 12, font });
  const longerBytes = await longer.save();
  const laterNotes = (await readDocument(saved)).annotations.concat(
    note('ann_mac3', 'On the added page', { page: 2, source_type: 'text', selected_text: 'A page added later',
      rects: [{ x: 0.07, y: 0.04, w: 0.25, h: 0.025 }] }));
  const later = await writeDocument(longerBytes, documentId, JSON.parse(JSON.stringify(laterNotes)));
  // The same two pages in the other order, each note moved along with its page.
  const swapped = await PDFLib.PDFDocument.create();
  for (const page of await swapped.copyPages(await PDFLib.PDFDocument.load(longerBytes), [1, 0])) swapped.addPage(page);
  const swappedBytes = await swapped.save();
  const reorderedNotes = JSON.parse(JSON.stringify(laterNotes)).map(n => ({ ...n, page: 3 - n.page }));
  const reordered = await writeDocument(swappedBytes, documentId, JSON.parse(JSON.stringify(reorderedNotes)));
  // The reordered version with its first page cropped.
  const smaller = await PDFLib.PDFDocument.load(swappedBytes);
  smaller.getPage(0).setCropBox(0, 100, 550, 540);
  const cropped = await writeDocument(await smaller.save(), documentId, reorderedNotes);
  // The later version with a comment added in another app, which PairedX doesn't read but must keep.
  const commented = await PDFLib.PDFDocument.load(later);
  commented.getPage(0).node.addAnnot(commented.context.register(commented.context.obj({ Type: 'Annot', Subtype: 'Text',
    Rect: [40, 40, 60, 60], T: PDFLib.PDFString.of('Reviewer'), Contents: PDFLib.PDFString.of('Comment from another app') })));
  // Editing a comment in Preview can also change its author.
  const authorChanged = await PDFLib.PDFDocument.load(await edited.save());
  for (const page of authorChanged.getPages()) for (const ref of page.node.Annots()?.asArray() || []) {
    authorChanged.context.lookup(ref).set(PDFLib.PDFName.of('T'), PDFLib.PDFString.of('Changed author'));
  }
  // A reply written on the Mac a minute later, to a note the website also replied to.
  const inAMinute = new Date(Date.now() + 60000).toISOString();
  const replied = await writeDocument(bytes, documentId, (await readDocument(saved)).annotations.map(n => n.id !== 'ann_mac1' ? n
    : { ...n, updated_at: inAMinute, messages: [...n.messages, { id: 'm_mac_reply', actor: 'you', type: 'comment', text: 'Reply from the Mac', created_at: inAMinute }] }));
  // Another paper: two pages draw a red and a blue picture through forms whose own content is the same,
  // and a version with the pages swapped, its note moved along.
  const nested = await PDFLib.PDFDocument.create();
  for (const color of ['red', 'blue']) {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
    const image = await nested.embedPng(canvas.toDataURL('image/png'));
    const form = nested.context.register(nested.context.stream('q 200 0 0 200 0 0 cm /Im0 Do Q',
      { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Resources: { XObject: { Im0: image.ref } } }));
    const page = nested.addPage([400, 400]);
    page.node.set(PDFLib.PDFName.of('Resources'), nested.context.obj({ XObject: { Fm0: form } }));
    page.node.set(PDFLib.PDFName.of('Contents'), nested.context.register(nested.context.stream('q 1 0 0 1 100 100 cm /Fm0 Do Q')));
  }
  const nestedBytes = await nested.save();
  const nestedId = [...new Uint8Array(await crypto.subtle.digest('SHA-256', nestedBytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  const figure = note('ann_fig', 'On the red picture', { source_type: 'text', rects: [{ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }] });
  const flipped = await PDFLib.PDFDocument.create();
  for (const page of await flipped.copyPages(await PDFLib.PDFDocument.load(nestedBytes), [1, 0])) flipped.addPage(page);
  // A comment edited in Preview: the mark's text changes, and the Mac app reads the edit as a reply.
  const previewEdited = await PDFLib.PDFDocument.load(saved);
  for (const ref of previewEdited.getPage(0).node.Annots().asArray()) {
    const mark = previewEdited.context.lookup(ref);
    if (mark.lookup(PDFLib.PDFName.of('PairedXNoteID'))?.decodeText() === 'ann_mac1') mark.set(PDFLib.PDFName.of('Contents'), PDFLib.PDFHexString.fromText('Edited in Preview'));
  }
  // The figure note saved with a different screenshot.
  const pixel = color => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 1, 1); return c.toDataURL('image/png'); };
  const resnapped = await writeDocument(bytes, documentId, (await readDocument(saved)).annotations.map(n => n.id === 'ann_mac2' ? { ...n, screenshot: pixel('green') } : n));
  // Two pages, with the figure note on page 1 and its sticky moved to page 2.
  const twoPages = await PDFLib.PDFDocument.load(await writeDocument(longerBytes, documentId,
    [note('ann_fig2', 'A figure with its sticky on page 2', { source_type: 'screenshot', rects: [{ x: 0.1, y: 0.5, w: 0.4, h: 0.2 }], screenshot: pixel('red') })]));
  const [one, two] = twoPages.getPages();
  for (const [i, ref] of one.node.Annots().asArray().entries()) {
    if (!twoPages.context.lookup(ref).has(PDFLib.PDFName.of('PairedXFigureNoteID'))) continue;
    one.node.Annots().remove(i); two.node.addAnnot(ref); twoPages.context.lookup(ref).set(PDFLib.PDFName.of('P'), two.ref);
    break;
  }
  const base64 = data => { let s = ''; for (const b of data) s += String.fromCharCode(b); return btoa(s); };
  return { documentId, saved: base64(saved), afterPreview: base64(await edited.save()), later: base64(later),
    previewEdited: base64(await previewEdited.save()), resnapped: base64(resnapped), figureOnTwoPages: base64(await twoPages.save()),
    commented: base64(await commented.save()), reordered: base64(reordered), cropped: base64(cropped),
    authorChanged: base64(await authorChanged.save()), replied: base64(replied), reorderedNotes: JSON.stringify(reorderedNotes),
    nested: base64(await writeDocument(nestedBytes, nestedId, [figure])),
    nestedFlipped: base64(await writeDocument(await flipped.save(), nestedId, [{ ...figure, page: 2 }])) };
}"""

# Reads a PDF with the Mac app's code: the paper's identity and the notes the Mac app would open.
MAC_READ = """async pdf => {
  const bytes = Uint8Array.from(atob(pdf), c => c.charCodeAt(0));
  const { documentId, annotations } = await createPdfNotes(PDFLib).readDocument(bytes);
  return { documentId, notes: annotations ? annotations.length : 0 };
}"""

# The text of every comment in a PDF.
COMMENTS = """async pdf => {
  const doc = await PDFLib.PDFDocument.load(Uint8Array.from(atob(pdf), c => c.charCodeAt(0)));
  return doc.getPages().flatMap(page => (page.node.Annots()?.asArray() || [])
    .map(ref => doc.context.lookup(ref).lookup(PDFLib.PDFName.of('Contents'))?.decodeText()));
}"""

# What the website stored for the open paper: its identity, and the PairedX marks left in its PDF.
STORED = """async () => {
  const state = JSON.parse(localStorage.getItem('srw_state_v1'));
  const doc = state && state.docs.find(d => d.id === state.ui.activeDoc && d.kind === 'user');   // none until the first save
  const db = await new Promise(resolve => { const r = indexedDB.open('srw_assets', 1); r.onsuccess = () => resolve(r.result); });
  const bytes = doc && await new Promise(resolve => { const r = db.transaction('assets').objectStore('assets').get('pdf:' + doc.id); r.onsuccess = () => resolve(r.result); });
  if (!bytes) return null;
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const annotations = await (await pdf.getPage(1)).getAnnotations();
  const marks = annotations.filter(a => a.titleObj?.str === 'PairedX').length;
  return { sha: doc.sha, userDocs: state.docs.filter(d => d.kind === 'user' && !d.trashed).length, marks, comments: annotations.length - marks };
}"""

# Stores a PDF the way the previous website version did: the file as it was, without reading its notes.
OLD_LIBRARY = """async pdf => {
  while (!localStorage.getItem('srw_state_v1')) await new Promise(resolve => setTimeout(resolve, 100));   // the first save
  const bytes = Uint8Array.from(atob(pdf), c => c.charCodeAt(0));
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  const db = await new Promise(resolve => { const r = indexedDB.open('srw_assets', 1); r.onsuccess = () => resolve(r.result); });
  await new Promise(resolve => { const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').put(bytes, 'pdf:doc_old'); t.oncomplete = resolve; });
  const state = JSON.parse(localStorage.getItem('srw_state_v1'));
  state.docs.push({ id: 'doc_old', name: 'Opened before.pdf', sha: hash, kind: 'user', addedAt: new Date().toISOString() });
  state.ui.activeDoc = 'doc_old';
  localStorage.setItem('srw_state_v1', JSON.stringify(state));
  Storage.prototype.setItem = () => {};   // keep this page from saving over it before the reload
}"""


# A library as the branch's earlier preview stored it: a note with a local ID whose screenshot was saved
# under the note's own ID.
PREVIEW_LIBRARY = """async ([pdf, documentId, screenshot]) => {
  while (!localStorage.getItem('srw_state_v1')) await new Promise(resolve => setTimeout(resolve, 100));   // the first save
  const db = await new Promise(resolve => { const r = indexedDB.open('srw_assets', 1); r.onsuccess = () => resolve(r.result); });
  const put = (key, value) => new Promise(resolve => { const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').put(value, key); t.oncomplete = resolve; });
  await put('pdf:doc_preview', Uint8Array.from(atob(pdf), c => c.charCodeAt(0)));
  await put('shot:ann_mac2', screenshot);
  const state = JSON.parse(localStorage.getItem('srw_state_v1'));
  state.docs.push({ id: 'doc_preview', name: 'Preview library.pdf', sha: documentId, kind: 'user', pdfNotesRead: true, addedAt: new Date().toISOString() });
  state.annotations.push({ id: 'ann_local1', pid: 'ann_mac2', doc: 'doc_preview', page: 1, source_type: 'screenshot', screenshot: '@idb',
    rects: [{ x: 0.1, y: 0.5, w: 0.4, h: 0.2 }], created_at: new Date().toISOString(), messages: [] });
  state.ui.activeDoc = 'doc_preview';
  localStorage.setItem('srw_state_v1', JSON.stringify(state));
  Storage.prototype.setItem = () => {};   // keep this page from saving over it before the reload
}"""

# The screenshot the Mac app's code reads for a note in a PDF.
MAC_SCREENSHOT = """async ([pdf, id]) => {
  const { annotations } = await createPdfNotes(PDFLib).readDocument(Uint8Array.from(atob(pdf), c => c.charCodeAt(0)));
  return annotations?.find(n => n.id === id)?.screenshot || null;
}"""


def run_mac_code(browser, base, script, pdf):
    """Runs the Mac app's PDF notes code (src/pdf-notes.js with pdf-lib) on a PDF in a blank page."""
    page = browser.new_page()
    page.route(base + "blank", lambda route: route.fulfill(body="<!doctype html>", content_type="text/html"))
    page.goto(base + "blank")
    page.add_script_tag(url="/vendor/pdf-lib.min.js")
    page.add_script_tag(url="/src/pdf-notes.js")
    result = page.evaluate(script, base64.b64encode(pdf).decode() if isinstance(pdf, bytes) else pdf)
    page.close()
    return result


def expect_stored(page, **expected):
    """The website saves its library a moment after a change, so wait for these values to be saved."""
    for _ in range(50):
        stored = page.evaluate(STORED)
        if stored and all(stored[key] == value for key, value in expected.items()):
            return
        page.wait_for_timeout(100)
    raise AssertionError(f"the library stored {stored}, expected {expected}")


def new_page(browser, url):
    page = browser.new_page(viewport={"width": 1460, "height": 940})
    # Every browser can download; only some have Save As. The one-time tip about where downloads go is seen.
    page.add_init_script("delete window.showSaveFilePicker; localStorage.setItem('srw_saveas_tip', '1')")
    page.goto(url)
    expect(page.locator('#contPages .pg[data-page="1"] .textLayer')).to_contain_text("BERT", timeout=25000)
    return page


def save_pdf(page):
    """Clicks Save PDF with notes. Returns the PDF and the number of notes the website says it saved."""
    with page.expect_download() as saved:
        page.locator("#btnSavePdf").click()
    message = page.locator("#toasts .toast").filter(has_text=re.compile(r"with \d+ notes? inside")).last.inner_text()
    assert saved.value.suggested_filename.endswith(".pdf"), saved.value.suggested_filename
    return Path(saved.value.path()).read_bytes(), int(re.search(r"with (\d+) notes? inside", message).group(1))


def open_on_web(browser, url, base, name, pdf, files, original):
    documentId = files["documentId"]
    page = new_page(browser, url)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    layer = page.locator('#contPages .pg[data-page="1"] .textLayer')
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": pdf})
    expect(page.locator("#toasts .toast").filter(has_text="with the 2 notes saved in it")).to_be_visible(timeout=15000)
    expect(layer).to_contain_text("June 2022.")
    expect(page.locator("#notesList .card")).to_have_count(2)
    expect(page.locator("#notesList")).to_contain_text("Written on the Mac")
    expect(page.locator("#notesList")).to_contain_text("A Mac figure note")
    expect_stored(page, sha=documentId, userDocs=1, marks=0)
    # The plain PDF is the same paper: it opens the same library entry, notes included.
    page.locator("#fileInput").set_input_files({"name": "Original.pdf", "mimeType": "application/pdf", "buffer": original})
    expect(page.locator("#toasts .toast").filter(has_text="same paper, your notes are here")).to_be_visible()
    expect_stored(page, userDocs=1)
    expect(page.locator("#notesList .card")).to_have_count(2)
    # A later save with a page added at the end: the notes still fit their pages, so no question. The
    # stored PDF is replaced, and the note on the new page has its page.
    later = base64.b64decode(files["later"])
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": later})
    expect(page.locator("#toasts .toast").filter(has_text="with the 3 notes saved in it")).to_be_visible(timeout=15000)
    expect(page.locator(".confirm-box")).to_have_count(0)
    expect(page.locator("#pageTotal")).to_have_text("/ 2")
    expect(page.locator('#contPages .pg[data-page="2"] .textLayer')).to_contain_text("A page added later", timeout=15000)
    expect(page.locator("#notesList .card")).to_have_count(3)
    # Same pages with a comment added in another app: no question, and the comment is kept.
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": base64.b64decode(files["commented"])})
    expect_stored(page, comments=1)
    expect(page.locator(".confirm-box")).to_have_count(0)
    saved, notes = save_pdf(page)
    assert notes == 3 and "Comment from another app" in run_mac_code(browser, base, COMMENTS, saved), notes
    # The same pages in another order are another version too: page 1 is now the added page.
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": base64.b64decode(files["reordered"])})
    expect(page.locator(".confirm-msg")).to_contain_text("is a different version of", timeout=15000)
    page.locator('.confirm-box [data-cd="1"]').click()
    expect(page.locator('#contPages .pg[data-page="1"] .textLayer')).to_contain_text("A page added later", timeout=15000)
    expect(page.locator("#notesList .card")).to_have_count(3)
    # A cropped page is another version too.
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": base64.b64decode(files["cropped"])})
    expect(page.locator(".confirm-msg")).to_contain_text("is a different version of", timeout=15000)
    page.locator('.confirm-box [data-cd="1"]').click()
    page.wait_for_function("""() => {
      const [one, two] = [1, 2].map(n => document.querySelector(`#contPages .pg[data-page="${n}"]`)?.getBoundingClientRect().height);
      return one && two && one < two * 0.8;
    }""", timeout=15000)
    saved, notes = save_pdf(page)
    assert notes == 3 and run_mac_code(browser, base, MAC_READ, saved) == {"documentId": documentId, "notes": 3}
    assert not errors, errors
    page.close()


def upgrade_old_library(browser, url, base, pdf, documentId):
    """A library from the previous website version holds a Mac-saved PDF whose notes it never read."""
    page = new_page(browser, url)
    page.evaluate(OLD_LIBRARY, base64.b64encode(pdf).decode())
    # The first read fails (say, offline). The entry stays unread, so the next visit reads it.
    page.route("**/vendor/pdf-lib.min.js", lambda route: route.abort())
    page.reload()
    expect(page.locator("#toasts .toast").filter(has_text="Could not read the notes saved in this PDF")).to_be_visible(timeout=25000)
    page.wait_for_timeout(1000)   # let the website save its library: it saves 250 ms after a change
    page.unroute("**/vendor/pdf-lib.min.js")
    page.reload()
    expect(page.locator("#notesList .card")).to_have_count(2, timeout=25000)
    expect(page.locator("#notesList")).to_contain_text("Written on the Mac")
    expect_stored(page, sha=documentId, userDocs=1, marks=0)
    saved, notes = save_pdf(page)
    assert notes == 2 and run_mac_code(browser, base, MAC_READ, saved) == {"documentId": documentId, "notes": 2}
    page.close()


# Every note in the saved library: its document, local ID, own ID (as files carry it) and message texts.
# None are saved yet until the app's first save, a quarter second after a fresh page's first change.
LIBRARY = """() => (JSON.parse(localStorage.getItem('srw_state_v1')) || { annotations: [] }).annotations
  .map(a => ({ doc: a.doc, id: a.id, own: a.pid || a.id, texts: (a.messages || []).map(m => m.text) }))"""


# The stored screenshot of every library copy of a note, by the note's own ID.
SCREENSHOTS = """async own => {
  const state = JSON.parse(localStorage.getItem('srw_state_v1'));
  const db = await new Promise(resolve => { const r = indexedDB.open('srw_assets', 1); r.onsuccess = () => resolve(r.result); });
  const get = key => new Promise(resolve => { const r = db.transaction('assets').objectStore('assets').get(key); r.onsuccess = () => resolve(r.result); });
  return Promise.all(state.annotations.filter(a => (a.pid || a.id) === own).map(a => get('shot:' + a.id)));
}"""


def wait_for_library(page, check, problem):
    """Waits until the saved library's notes pass check, and returns them."""
    for _ in range(50):
        notes = page.evaluate(LIBRARY)
        if check(notes):
            return notes
        page.wait_for_timeout(100)
    raise AssertionError(f"{problem}: {notes}")


def open_pdf(page, name, pdf):
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": pdf})


def reply(page, note_text, text):
    # The notes list can redraw just after a paper opens and drop a click; select the note until it shows as selected.
    selected = page.locator(".card.sel").filter(has_text=note_text)
    for _ in range(5):
        page.locator("#notesList .card").filter(has_text=note_text).first.click()
        try:
            expect(selected).to_be_visible(timeout=2000)
            break
        except AssertionError:
            pass
    selected.locator(".tc-input").fill(text)
    selected.locator(".tc-send").click()


def local_edits(browser, url, files):
    """What happens to the notes the website already has when another copy of the paper arrives."""
    page = new_page(browser, url)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    saved = base64.b64decode(files["saved"])
    open_pdf(page, "Mac saved.pdf", saved)
    expect(page.locator("#notesList .card")).to_have_count(2, timeout=15000)

    # A reply written here and a later one written on the Mac to the same note are both kept.
    reply(page, "Written on the Mac", "Reply on the website")
    wait_for_library(page, lambda notes: any("Reply on the website" in n["texts"] for n in notes), "the reply was not saved")
    open_pdf(page, "Mac saved.pdf", base64.b64decode(files["replied"]))
    wait_for_library(page, lambda notes: any({"Reply on the website", "Reply from the Mac"} <= set(n["texts"]) for n in notes),
                     "a reply was lost when the notes merged")

    # A shared .html whose PDF can't be read changes nothing.
    bundle = {"name": "Mac saved.pdf", "sha": files["documentId"], "pdfB64": files["saved"][:400], "notes": {"annotations": []}}
    html = "<!doctype html><script>window.__PAIR_BUNDLE__=" + json.dumps(bundle) + ";</script>"
    page.locator("#fileInput").set_input_files({"name": "Damaged.annotated.html", "mimeType": "text/html", "buffer": html.encode()})
    expect(page.locator("#toasts .toast.err").filter(has_text="Could not read")).to_be_visible(timeout=15000)
    expect(page.locator(".confirm-box")).to_have_count(0)
    expect(page.locator("#notesList .card")).to_have_count(2)
    expect_stored(page, sha=files["documentId"], userDocs=1, marks=0)

    # A revised PDF (its pages moved) chosen together with its notes: cancelling the PDF skips its notes too.
    sidecar = {"app": "PairedX", "schema": 1, "document": {"sha256": files["documentId"]}, "annotations": json.loads(files["reorderedNotes"])}
    page.locator("#fileInput").set_input_files([
        {"name": "Later.pdf", "mimeType": "application/pdf", "buffer": base64.b64decode(files["reordered"])},
        {"name": "Later.notes.json", "mimeType": "application/json", "buffer": json.dumps(sidecar).encode()}])
    expect(page.locator(".confirm-msg")).to_contain_text("is a different version of", timeout=15000)
    page.locator('.confirm-box [data-cd="0"]').click()
    expect(page.locator("#toasts .toast").filter(has_text="Skipped “Later.notes.json”")).to_be_visible(timeout=15000)
    expect(page.locator("#pageTotal")).to_have_text("/ 1")
    expect(page.locator("#notesList .card")).to_have_count(2)

    # The paper opened again while its first copy is in the Trash: the two copies share no note.
    first = page.evaluate("JSON.parse(localStorage.getItem('srw_state_v1')).ui.activeDoc")
    page.locator(".doc-row.active [data-trash]").dispatch_event("click")
    open_pdf(page, "Mac saved.pdf", base64.b64decode(files["resnapped"]))   # its figure note has another screenshot
    expect(page.locator("#toasts .toast").filter(has_text="with the 2 notes saved in it").last).to_be_visible(timeout=15000)
    for _ in range(50):   # each copy keeps its own screenshot
        shots = page.evaluate(SCREENSHOTS, "ann_mac2")
        if len(shots) == 2 and all(shots) and shots[0] != shots[1]:
            break
        page.wait_for_timeout(100)
    else:
        raise AssertionError(f"the two copies' screenshots: {[s and s[:40] for s in shots]}")
    reply(page, "Written on the Mac", "Reply in the reopened copy")
    notes = wait_for_library(page, lambda notes: any("Reply in the reopened copy" in n["texts"] for n in notes), "the reply was not saved")
    assert len({n["id"] for n in notes}) == len(notes), notes
    assert [n["doc"] != first for n in notes if "Reply in the reopened copy" in n["texts"]] == [True], notes
    # Opening it once more merges into the same notes instead of adding copies.
    open_pdf(page, "Mac saved.pdf", saved)
    expect(page.locator("#toasts .toast").filter(has_text="same paper").last.or_(
        page.locator("#toasts .toast").filter(has_text="with the 2 notes saved in it").last)).to_be_visible(timeout=15000)
    page.wait_for_timeout(500)
    expect(page.locator("#notesList .card")).to_have_count(2)
    assert len(page.evaluate(LIBRARY)) == len(notes)

    # Pages that look different are another version, even when the content drawing them is the same.
    open_pdf(page, "Pictures.pdf", base64.b64decode(files["nested"]))
    expect(page.locator("#notesList .card")).to_have_count(1, timeout=15000)
    open_pdf(page, "Pictures.pdf", base64.b64decode(files["nestedFlipped"]))
    expect(page.locator(".confirm-msg")).to_contain_text("is a different version of", timeout=15000)
    page.close()


def external_edits(browser, url, files, original):
    """A comment edited in Preview, opened three times; and a figure whose sticky sits on another page."""
    page = new_page(browser, url)
    for _ in range(3):
        open_pdf(page, "Edited in Preview.pdf", base64.b64decode(files["previewEdited"]))
        toast = page.locator("#toasts .toast").filter(has_text="saved in it")
        expect(toast).to_have_count(1, timeout=15000)
        expect(toast).to_have_count(0, timeout=10000)   # gone before the next open, so every open is counted
    notes = wait_for_library(page, lambda notes: any("Edited in Preview" in n["texts"] for n in notes), "the Preview edit was not read")
    assert sum(text == "Edited in Preview" for n in notes for text in n["texts"]) == 1, notes
    page.close()

    page = new_page(browser, url)
    open_pdf(page, "Figure.pdf", base64.b64decode(files["figureOnTwoPages"]))
    expect(page.locator("#notesList .card")).to_have_count(1, timeout=15000)
    open_pdf(page, "Original.pdf", original)   # one page: the page with the figure's sticky is gone
    expect(page.locator(".confirm-msg")).to_contain_text("is a different version of", timeout=15000)
    page.close()

    page = new_page(browser, url)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    open_pdf(page, "Mac saved.pdf", base64.b64decode(files["saved"]))
    expect(page.locator("#notesList .card")).to_have_count(2, timeout=15000)
    # A shared .html with broken note data: only what the app can show is kept, and the library still loads.
    broken = [{"id": "bad_shapes", "page": "x", "rects": "nope", "messages": "nope"},
              {"id": "bad_items", "rects": [None, {"x": "a"}], "messages": [None, 5, {"text": "A message that survives"}]}]
    bundle = {"name": "Mac saved.pdf", "sha": files["documentId"], "pdfB64": files["saved"], "notes": {"annotations": broken}}
    html = "<!doctype html><script>window.__PAIR_BUNDLE__=" + json.dumps(bundle) + ";</script>"
    page.locator("#fileInput").set_input_files({"name": "Broken notes.annotated.html", "mimeType": "text/html", "buffer": html.encode()})
    wait_for_library(page, lambda notes: any("A message that survives" in n["texts"] for n in notes), "the .html was not imported")
    page.reload()
    expect(page.locator("#notesList")).to_contain_text("Written on the Mac", timeout=25000)
    assert not errors, errors

    # Another version whose notes have fields of the wrong type: accepting it replaces the notes with what
    # the app can show, and the library still loads.
    broken = [{"id": "ann_broken", "page": 1, "rects": [{"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.05}], "messages": [
        {"id": "m_broken", "type": "comment", "text": {"bad": "not text"}},
        {"id": "m_answer", "type": "ai_answer", "actor": "ai", "text": "An answer that survives", "trace": "nope", "chips": 5, "takeaways": [1, "ok"]}]}]
    bundle = {"name": "Mac saved.pdf", "sha": files["documentId"], "pdfB64": files["reordered"], "notes": {"annotations": broken}}
    html = "<!doctype html><script>window.__PAIR_BUNDLE__=" + json.dumps(bundle) + ";</script>"
    page.locator("#fileInput").set_input_files({"name": "Wrong types.annotated.html", "mimeType": "text/html", "buffer": html.encode()})
    expect(page.locator(".confirm-msg")).to_contain_text("has a different version of", timeout=15000)
    page.locator('.confirm-box [data-cd="1"]').click()
    wait_for_library(page, lambda notes: any("An answer that survives" in n["texts"] for n in notes), "the .html was not imported")
    page.reload()
    expect(page.locator("#notesList .card").first).to_be_visible(timeout=25000)
    assert not errors, errors
    assert all(isinstance(text, str) for n in page.evaluate(LIBRARY) for text in n["texts"] if text is not None)

    page.close()


def preview_library(browser, url, base, files, original):
    """A screenshot saved by the branch's earlier preview is still found, and saved into the PDF."""
    screenshot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lhkAAAAASUVORK5CYII="
    page = new_page(browser, url)
    page.evaluate(PREVIEW_LIBRARY, [base64.b64encode(original).decode(), files["documentId"], screenshot])
    page.reload()
    expect(page.locator("#notesList .card")).to_have_count(1, timeout=25000)
    pdf, notes = save_pdf(page)
    assert notes == 1 and run_mac_code(browser, base, MAC_SCREENSHOT, [base64.b64encode(pdf).decode(), "ann_mac2"]) == screenshot
    page.close()


def save_on_web(browser, url, base, sample_id):
    """Saves the sample paper with its notes on the website, then opens that PDF with the Mac code and the website."""
    page = new_page(browser, url)
    cards = page.locator("#notesList .card").count()
    pdf, notes = save_pdf(page)
    assert notes >= cards > 0, (notes, cards)
    page.close()

    assert run_mac_code(browser, base, MAC_READ, pdf) == {"documentId": sample_id, "notes": notes}

    page = new_page(browser, url)
    page.locator("#fileInput").set_input_files({"name": "Saved on the website.pdf", "mimeType": "application/pdf", "buffer": pdf})
    expect(page.locator("#toasts .toast").filter(has_text=f"with the {notes} notes saved in it")).to_be_visible(timeout=15000)
    expect(page.locator("#notesList .card")).to_have_count(cards)
    expect_stored(page, marks=0)
    page.close()


ANSWER = """Steps:
1. First step
   - detail a
   - detail b
     - deeper
2. Second step

3. Third step
   continued line

Then:
4. Fourth step"""
NOTE = """Shopping:
- eggs
  - brown
- milk

total_cost *maybe*"""

# How a note's message renders: its lists, nested as markup, and the text around them.
RENDERED = """text => {
  const msg = [...document.querySelectorAll('.card.sel .msg')].find(m => m.textContent.includes(text));
  if (!msg) return null;
  const items = list => [...list.children].map(li => ({
    text: [...li.childNodes].filter(n => !(n.nodeType === 1 && /^(UL|OL)$/.test(n.nodeName))).map(n => n.textContent).join('').trim(),
    lists: [...li.children].filter(c => /^(UL|OL)$/.test(c.nodeName)).map(l => ({ tag: l.nodeName, start: l.getAttribute('start'), style: getComputedStyle(l).listStyleType, items: items(l) })),
  }));
  return { html: msg.innerHTML, top: [...msg.querySelectorAll(':scope > ul, :scope > ol')].map(l => ({ tag: l.nodeName, start: l.getAttribute('start'), items: items(l) })) };
}"""


def markdown_lists(browser, url, original):
    """AI answers and the reader's own notes show lists nested by indenting, numbered on across sub-lists and blank lines."""
    page = new_page(browser, url)
    messages = [{"id": "m_note", "actor": "you", "type": "comment", "text": NOTE},
                {"id": "m_answer", "actor": "openrouter", "type": "ai_answer", "text": ANSWER}]
    notes = [{"id": "ann_lists", "page": 1, "rects": [{"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.03}], "selected_text": "Lists", "messages": messages}]
    bundle = {"name": "Lists.pdf", "sha": hashlib.sha256(original).hexdigest(), "pdfB64": base64.b64encode(original).decode(), "notes": {"annotations": notes}}
    html = "<!doctype html><script>window.__PAIR_BUNDLE__=" + json.dumps(bundle) + ";</script>"
    page.locator("#fileInput").set_input_files({"name": "Lists.annotated.html", "mimeType": "text/html", "buffer": html.encode()})
    page.locator("#notesList .card").filter(has_text="Shopping").first.click()
    expect(page.locator(".card.sel .msg").filter(has_text="First step")).to_be_visible(timeout=15000)

    answer = page.evaluate(RENDERED, "First step")
    step = lambda text, lists=(): {"text": text, "lists": list(lists)}
    assert answer["top"] == [
        {"tag": "OL", "start": None, "items": [
            step("First step", [{"tag": "UL", "start": None, "style": "disc", "items": [
                step("detail a"),
                step("detail b", [{"tag": "UL", "start": None, "style": "circle", "items": [step("deeper")]}])]}]),
            step("Second step"),
            step("Third stepcontinued line")]},   # the indented line goes on with its item
        {"tag": "OL", "start": "4", "items": [step("Fourth step")]},   # numbered on after the paragraph
    ], answer
    assert "<p" in answer["html"].split("<ol")[0] and "Then:" in answer["html"], answer["html"]

    note = page.evaluate(RENDERED, "Shopping")
    assert note["top"] == [{"tag": "UL", "start": None, "items": [
        step("eggs", [{"tag": "UL", "start": None, "style": "circle", "items": [step("brown")]}]),
        step("milk")]}], note
    assert note["html"].startswith("Shopping:<ul") and note["html"].endswith("</ul>total_cost *maybe*"), note["html"]   # no other formatting
    page.close()


# The export as a reader sees it: the title, the page headings, and per note what it shows.
EXPORTED = """() => ({
  title: document.querySelector('#exSheet .ex-head h1').textContent,
  meta: document.querySelector('#exSheet .ex-meta').textContent,
  pages: [...document.querySelectorAll('#exSheet .ex-page h2')].map(h => h.textContent),
  notes: [...document.querySelectorAll('#exSheet .ex-note')].map(n => ({
    num: n.querySelector('.ex-num').textContent,
    quote: n.querySelector('.ex-quote')?.textContent || null,
    highlight: !!n.querySelector('.ex-quote.hl'),
    yours: [...n.querySelectorAll('.ex-own')].map(o => o.textContent),
    ai: [...n.querySelectorAll('.ex-ai')].map(o => o.textContent),
  })),
})"""


def notes_export(browser, url, original):
    """Exported notes keep what each note's card keeps, read as a document page by page."""
    page = new_page(browser, url)
    passage = ("Second paper on energy transport. " * 12).strip()
    question = {"id": "m_q", "actor": "you", "type": "comment", "text": "What does this cover?"}
    answer = {"id": "m_a", "actor": "openrouter", "type": "ai_answer", "text": "- Energy transport\n  - in two papers"}
    notes = [
        # A highlight, as is: words split at a line end are joined when the paper has them whole.
        {"id": "ann_hl", "anchor": 1, "page": 1, "hlColor": "yellow", "section": "85747 Garching", "messages": [],
         "selected_text": "Second paper on energy trans-\nport, acoustic-\nwaves, tube-\nor sheet-like."},
        # Nothing ticked: the passage, shortened, with every note under it.
        {"id": "ann_all", "anchor": 2, "page": 1, "hlColor": "text", "section": "2 Methods", "selected_text": passage,
         "messages": [{"id": "m_note", "actor": "you", "type": "comment", "text": "My own note"}, dict(answer, id="m_a2")]},
        # The AI answer ticked: only that, as on the note's card.
        {"id": "ann_ticked", "anchor": 3, "page": 2, "hlColor": "text", "selected_text": "First paper on acoustic waves.",
         "messages": [question, dict(answer, showOnCard=True)]},
    ]
    for n in notes:
        n.update(source_type="text", rects=[{"x": 0.1, "y": 0.1 * n["anchor"], "w": 0.3, "h": 0.03}])
    bundle = {"name": "Export proof.pdf", "sha": hashlib.sha256(original).hexdigest(), "pdfB64": base64.b64encode(original).decode(), "notes": {"annotations": notes}}
    html = "<!doctype html><script>window.__PAIR_BUNDLE__=" + json.dumps(bundle) + ";</script>"
    page.locator("#fileInput").set_input_files({"name": "Export proof.annotated.html", "mimeType": "text/html", "buffer": html.encode()})
    expect(page.locator("#notesList .card")).to_have_count(3, timeout=15000)
    # An old section label that is not a heading is no longer shown; a real one still is.
    expect(page.locator("#notesList .card").filter(has_text="acoustic").locator(".loc-line")).to_have_text("Page 1")
    expect(page.locator("#notesList .card").filter(has_text="My own note").locator(".loc-line")).to_have_text("Page 1 · 2 Methods")

    page.locator("#btnExportPdf").click()
    expect(page.locator("#exSheet .ex-note")).to_have_count(3)
    page.wait_for_function("() => !document.querySelector('#exSheet .ex-quote')?.textContent.includes('trans-')")   # the paper's words are read
    sheet = page.evaluate(EXPORTED)
    assert sheet["title"] == "Export proof" and sheet["meta"].startswith("Export proof.pdf · 3 notes · Exported "), sheet
    assert sheet["pages"] == ["Page 1", "Page 2"], sheet["pages"]
    hl, everything, ticked = sheet["notes"]
    assert hl == {"num": "1", "quote": "Second paper on energy transport, acoustic-waves, tube- or sheet-like.", "highlight": True,
                  "yours": [], "ai": []}, hl
    assert everything["quote"].endswith(" …") and len(everything["quote"]) < 260 and not everything["highlight"], everything
    assert everything["yours"] == ["YouMy own note"] and everything["ai"] == ["AIEnergy transportin two papers"], everything
    assert ticked == {"num": "3", "quote": None, "highlight": False, "yours": [], "ai": ["AIEnergy transportin two papers"]}, ticked
    assert not page.locator("[data-lay]").count(), "one layout only"
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=["chromium", "firefox", "webkit", "all"], default="all")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--chromium-executable", help="Use an installed Chromium binary")
    args = parser.parse_args()
    names = ("chromium", "firefox", "webkit") if args.browser == "all" else [args.browser]
    original = paper()["buffer"]
    sample = re.search(r'SAMPLE_PDF_B64\s*=\s*"([A-Za-z0-9+/=]+)"', (args.root / "assets/sample-pdf.js").read_text())
    sample_id = hashlib.sha256(base64.b64decode(sample.group(1))).hexdigest()
    with serve(args.root) as url, sync_playwright() as playwright:
        base = url.removesuffix("app.html")
        for name in names:
            executable = args.chromium_executable if name == "chromium" else None
            with getattr(playwright, name).launch(executable_path=executable) as browser:
                files = run_mac_code(browser, base, MAC_SAVE, original)
                for label, key in (("Mac saved.pdf", "saved"), ("Mac after Preview.pdf", "afterPreview"),
                                   ("Mac after Preview, author changed.pdf", "authorChanged")):
                    open_on_web(browser, url, base, label, base64.b64decode(files[key]), files, original)
                print(f"{name} opened the Mac app's notes, with and without the attached notes file, and later saves with pages added, moved or cropped or a comment added", flush=True)
                upgrade_old_library(browser, url, base, base64.b64decode(files["saved"]), files["documentId"])
                print(f"{name} read the notes inside a PDF stored by the previous website version", flush=True)
                local_edits(browser, url, files)
                print(f"{name} kept replies from both sides, skipped a damaged .html and a cancelled PDF's notes, "
                      "kept a reopened copy's notes apart and told different-looking pages apart", flush=True)
                external_edits(browser, url, files, original)
                preview_library(browser, url, base, files, original)
                print(f"{name} read a Preview edit once over three opens, saw a figure sticky's page go, survived broken note data "
                      "and kept a screenshot from the earlier preview", flush=True)
                save_on_web(browser, url, base, sample_id)
                print(f"{name} saved a PDF with notes that the Mac code and the website both open", flush=True)
                markdown_lists(browser, url, original)
                print(f"{name} showed nested lists in an AI answer and in the reader's own note", flush=True)
                notes_export(browser, url, original)
                print(f"{name} exported notes page by page, each keeping what its card keeps", flush=True)


if __name__ == "__main__":
    main()
