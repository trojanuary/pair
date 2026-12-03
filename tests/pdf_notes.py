"""Notes saved inside a PDF move between the Mac app and the website. Requires Python Playwright and ReportLab."""

import argparse
import base64
import hashlib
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
  const base64 = data => { let s = ''; for (const b of data) s += String.fromCharCode(b); return btoa(s); };
  return { documentId, saved: base64(saved), afterPreview: base64(await edited.save()), later: base64(later),
    commented: base64(await commented.save()), reordered: base64(reordered), cropped: base64(cropped) };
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
  const doc = state.docs.find(d => d.id === state.ui.activeDoc && d.kind === 'user');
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


def run_mac_code(browser, base, script, pdf):
    """Runs the Mac app's PDF notes code (src/pdf-notes.js with pdf-lib) on a PDF in a blank page."""
    page = browser.new_page()
    page.route(base + "blank", lambda route: route.fulfill(body="<!doctype html>", content_type="text/html"))
    page.goto(base + "blank")
    page.add_script_tag(url="/vendor/pdf-lib.min.js")
    page.add_script_tag(url="/src/pdf-notes.js")
    result = page.evaluate(script, base64.b64encode(pdf).decode())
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
    message = page.locator("#toasts .toast").filter(has_text="notes inside").last.inner_text()
    assert saved.value.suggested_filename.endswith(".pdf"), saved.value.suggested_filename
    return Path(saved.value.path()).read_bytes(), int(re.search(r"with (\d+) notes inside", message).group(1))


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
    # A later save with a page added replaces the stored PDF and its notes together, after asking,
    # so the note on the new page has its page.
    later = base64.b64decode(files["later"])
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": later})
    expect(page.locator(".confirm-msg")).to_contain_text("is a different version of", timeout=15000)
    page.locator('.confirm-box [data-cd="1"]').click()
    expect(page.locator("#toasts .toast").filter(has_text="with the 3 notes saved in it")).to_be_visible(timeout=15000)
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
                for label, key in (("Mac saved.pdf", "saved"), ("Mac after Preview.pdf", "afterPreview")):
                    open_on_web(browser, url, base, label, base64.b64decode(files[key]), files, original)
                print(f"{name} opened the Mac app's notes, with and without the attached notes file, and later saves with pages added, moved or cropped or a comment added", flush=True)
                upgrade_old_library(browser, url, base, base64.b64decode(files["saved"]), files["documentId"])
                print(f"{name} read the notes inside a PDF stored by the previous website version", flush=True)
                save_on_web(browser, url, base, sample_id)
                print(f"{name} saved a PDF with notes that the Mac code and the website both open", flush=True)


if __name__ == "__main__":
    main()
