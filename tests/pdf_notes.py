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
  const { writeDocument } = createPdfNotes(PDFLib);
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
  const base64 = data => { let s = ''; for (const b of data) s += String.fromCharCode(b); return btoa(s); };
  return { documentId, saved: base64(saved), afterPreview: base64(await edited.save()) };
}"""

# Reads a PDF with the Mac app's code: the paper's identity and the notes the Mac app would open.
MAC_READ = """async pdf => {
  const bytes = Uint8Array.from(atob(pdf), c => c.charCodeAt(0));
  const { documentId, annotations } = await createPdfNotes(PDFLib).readDocument(bytes);
  return { documentId, notes: annotations ? annotations.length : 0 };
}"""

# What the website stored for the open paper: its identity, and the PairedX marks left in its PDF.
STORED = """async () => {
  const state = JSON.parse(localStorage.getItem('srw_state_v1'));
  const doc = state.docs.find(d => d.id === state.ui.activeDoc);
  const db = await new Promise(resolve => { const r = indexedDB.open('srw_assets', 1); r.onsuccess = () => resolve(r.result); });
  const bytes = await new Promise(resolve => { const r = db.transaction('assets').objectStore('assets').get('pdf:' + doc.id); r.onsuccess = () => resolve(r.result); });
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const marks = (await (await pdf.getPage(1)).getAnnotations()).filter(a => a.titleObj?.str === 'PairedX').length;
  return { sha: doc.sha, userDocs: state.docs.filter(d => d.kind === 'user' && !d.trashed).length, marks };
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


def open_on_web(browser, url, name, pdf, original, documentId):
    page = browser.new_page(viewport={"width": 1460, "height": 940})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url)
    layer = page.locator('#contPages .pg[data-page="1"] .textLayer')
    expect(layer).to_contain_text("BERT", timeout=25000)
    page.locator("#fileInput").set_input_files({"name": name, "mimeType": "application/pdf", "buffer": pdf})
    expect(page.locator("#toasts .toast").filter(has_text="with the 2 notes saved in it")).to_be_visible(timeout=15000)
    expect(layer).to_contain_text("June 2022.")
    expect(page.locator("#notesList .card")).to_have_count(2)
    expect(page.locator("#notesList")).to_contain_text("Written on the Mac")
    expect(page.locator("#notesList")).to_contain_text("A Mac figure note")
    stored = page.evaluate(STORED)
    assert stored == {"sha": documentId, "userDocs": 1, "marks": 0}, stored
    # The plain PDF is the same paper: it opens the same library entry, notes included.
    page.locator("#fileInput").set_input_files({"name": "Original.pdf", "mimeType": "application/pdf", "buffer": original})
    expect(page.locator("#toasts .toast").filter(has_text="same paper, your notes are here")).to_be_visible()
    assert page.evaluate(STORED)["userDocs"] == 1
    expect(page.locator("#notesList .card")).to_have_count(2)
    assert not errors, errors
    page.close()


def save_on_web(browser, url, base, sample_id):
    """Saves the sample paper with its notes on the website, then opens that PDF with the Mac code and the website."""
    page = browser.new_page(viewport={"width": 1460, "height": 940})
    page.add_init_script("delete window.showSaveFilePicker")   # every browser can download; only some have Save As
    page.goto(url)
    expect(page.locator('#contPages .pg[data-page="1"] .textLayer')).to_contain_text("BERT", timeout=25000)
    cards = page.locator("#notesList .card").count()
    with page.expect_download() as saved:
        page.locator("#btnSavePdf").click()
    pdf = Path(saved.value.path()).read_bytes()
    message = page.locator("#toasts .toast").filter(has_text="notes inside").inner_text()
    notes = int(re.search(r"with (\d+) notes inside", message).group(1))
    assert saved.value.suggested_filename.endswith(".pdf") and notes >= cards > 0, (saved.value.suggested_filename, message, cards)
    page.close()

    assert run_mac_code(browser, base, MAC_READ, pdf) == {"documentId": sample_id, "notes": notes}

    page = browser.new_page(viewport={"width": 1460, "height": 940})
    page.goto(url)
    expect(page.locator('#contPages .pg[data-page="1"] .textLayer')).to_contain_text("BERT", timeout=25000)
    page.locator("#fileInput").set_input_files({"name": "Saved on the website.pdf", "mimeType": "application/pdf", "buffer": pdf})
    expect(page.locator("#toasts .toast").filter(has_text=f"with the {notes} notes saved in it")).to_be_visible(timeout=15000)
    expect(page.locator("#notesList .card")).to_have_count(cards)
    assert page.evaluate(STORED)["marks"] == 0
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
                    open_on_web(browser, url, label, base64.b64decode(files[key]), original, files["documentId"])
                print(f"{name} opened the Mac app's notes, with and without the attached notes file", flush=True)
                save_on_web(browser, url, base, sample_id)
                print(f"{name} saved a PDF with notes that the Mac code and the website both open", flush=True)


if __name__ == "__main__":
    main()
