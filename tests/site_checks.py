"""Check the website in a real browser: the page policy, PDF rendering, math, what notes send, drag
selection, and that OCR behaves the same with and without the CSP. Written for Safari (safaridriver),
which Playwright cannot drive.

    sudo safaridriver --enable        # once per Mac
    python tests/site_checks.py --browser safari

Requires Selenium, ReportLab and Python Playwright (only for the sample PDF in pdf_selection.py).
The server below applies the headers from vercel.json, like Vercel does, and stands in for /api/ai.
"""

import argparse
import base64
import json
import re
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.request import urlopen

from selenium import webdriver
from selenium.webdriver.common.actions.action_builder import ActionBuilder
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.support.ui import WebDriverWait

from pdf_selection import paper


def serve(root):
    config = json.loads((root / "vercel.json").read_text())
    calls = []

    class Site(SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def translate_path(self, path):
            for rewrite in config.get("rewrites", []):
                if path.split("?")[0] == rewrite["source"]:
                    path = rewrite["destination"]
            return super().translate_path(path)

        def end_headers(self):
            for rule in config.get("headers", []):
                if re.fullmatch(rule["source"], self.path.split("?")[0]):
                    for header in rule["headers"]:
                        self.send_header(header["key"], header["value"])
            super().end_headers()

        def do_GET(self):
            if self.path.startswith("/_vercel/insights/"):
                return self.reply(b"", "text/javascript")
            super().do_GET()

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append(body)
            if body.get("maxTokens") == 220:  # the intent router
                answer = {"text": '{"intent":"answer","tags":[]}'}
            elif body.get("mode") == "agent":
                answer = {"content": "Stub answer with math \\(x^2\\).", "tool_calls": None}
            else:
                answer = {"text": "Stub answer with math \\(x^2\\)."}
            self.reply(json.dumps(answer).encode(), "application/json")

        def reply(self, data, kind):
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Site, directory=root))
    Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}", calls


def wait_for(driver, script, timeout=30):
    WebDriverWait(driver, timeout, poll_frequency=0.2).until(lambda d: d.execute_script(script))


def drag(driver, points):
    """Press at the first point, move through the rest, and keep the button down."""
    actions = ActionBuilder(driver)
    actions.pointer_action.move_to_location(*points[0]).pointer_down()
    for x, y in points[1:]:
        actions.pointer_action.move_to_location(x, y)
    actions.perform()


def release(driver):
    actions = ActionBuilder(driver)
    actions.pointer_action.pointer_up()
    actions.perform()


# Scroll the reader panel so arguments[0] sits in its middle. Unlike scrollIntoView(), this never
# scrolls the page itself, so any shift of the whole app comes from the app, not from the test.
CENTRE_IN_READER = """
  const reader = document.getElementById('rdScroll'), box = reader.getBoundingClientRect();
  const r = arguments[0].getBoundingClientRect();
  reader.scrollTop += r.top + r.height / 2 - (box.top + box.height / 2);
"""


def wide_line(driver, page):
    """Viewport points across a wide run of body text on a page, scrolled to the middle of the reader."""
    span = driver.execute_script("""
      const spans = [...document.querySelectorAll(`#contPages .pg[data-page="${arguments[0]}"] .textLayer span`)];
      return spans.find(s => s.getBoundingClientRect().width > 150);
    """, page)
    driver.execute_script(CENTRE_IN_READER, span)
    time.sleep(0.4)
    left, right, mid = driver.execute_script("const r = arguments[0].getBoundingClientRect(); return [r.left, r.right, r.top + r.height / 2];", span)
    return [(round(left + 3), round(mid)), (round(right - 3), round(mid))]


def page_offset(driver):
    """How far the page and the visible area have moved. The app lays out in the window, so both stay 0."""
    return driver.execute_script("""
      const s = document.scrollingElement, v = window.visualViewport;
      return [Math.round(s.scrollTop), Math.round(v ? v.offsetTop + v.pageTop : 0), s.scrollHeight, innerHeight];
    """)



def send_note(driver, text):
    driver.switch_to.active_element.send_keys(text + Keys.ENTER)
    time.sleep(1.5)


def placeholder_fits(driver):
    return driver.execute_script("""
      const el = document.activeElement, cs = getComputedStyle(el);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return [el.placeholder, Math.ceil(ctx.measureText(el.placeholder).width), Math.floor(room)];
    """)


OCR = """
  const done = arguments[arguments.length - 1], steps = [];
  const finish = result => { clearTimeout(timer); done(result); };
  const timer = setTimeout(() => finish('stopped after 90 s at: ' + steps.join(' > ') + ' | CSP violations: ' + (window.violations || []).join(', ')), 90000);
  const step = name => { if (steps.at(-1) !== name) steps.push(name); };
  const s = document.createElement('script');
  s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  s.onerror = () => finish('Tesseract did not load');
  s.onload = async () => {
    step('script loaded');
    try {
      // The same CDN options as createTesseractWorker() in src/app.js.
      const worker = await Tesseract.createWorker('eng', 1, {
        workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
        corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
        langPath: 'https://tessdata.projectnaptha.com/4.0.0',
        logger: m => step(m.status), errorHandler: e => finish('worker error: ' + e),
      });
      const canvas = document.createElement('canvas'); canvas.width = 420; canvas.height = 90;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 420, 90);
      ctx.fillStyle = '#000'; ctx.font = '48px serif'; ctx.fillText('Scanned text', 20, 62);
      const { data } = await worker.recognize(canvas);
      await worker.terminate();
      finish(data.text.trim());
    } catch (e) { finish('OCR failed at ' + steps.join(' > ') + ': ' + e); }
  };
  document.head.appendChild(s);
"""


def run_ocr(driver):
    """OCR a drawn line of text with Tesseract from its CDN; returns the text or where it stopped."""
    driver.set_script_timeout(110)
    return driver.execute_async_script(OCR)


def check_page_policy(driver, url):
    header = urlopen(url + "/app").headers["Content-Security-Policy"]
    assert header and "'unsafe-eval'" not in header, header
    assert driver.execute_script("return typeof window.va") == "function", "the hashed analytics stub did not run"
    driver.execute_script("""
      window.violations = [];
      document.addEventListener('securitypolicyviolation', e => violations.push(e.violatedDirective + ' ' + e.blockedURI));
      setTimeout('window.evalRan = true', 0);
    """)
    time.sleep(0.5)
    assert driver.execute_script("return window.evalRan") is None, "string eval ran despite the CSP"



def check_ocr(driver, url):
    """OCR must work the same with and without the CSP. Returns a note when it fails in both."""
    text = run_ocr(driver)
    if "Scanned text" in text:
        return None
    # Tell a CSP problem from a browser or network one: repeat the OCR on a page without the CSP.
    driver.get(url + "/features.html")
    plain = run_ocr(driver)
    stage = lambda result: result.split("|")[0]
    assert "Scanned text" not in plain and stage(plain) == stage(text), \
        f"The CSP changes OCR. With it: {text!r}. Without it: {plain!r}"
    return f"OCR does not finish in this browser even without the CSP: {plain}"


# How long Safari took to download MathJax from its CDN, as the browser measured it.
MATHJAX_DOWNLOAD = """
  const entry = performance.getEntriesByType('resource').find(r => r.name.includes('/mathjax/'));
  return entry ? (entry.duration / 1000).toFixed(1) + ' s' : 'not finished';
"""


def check_notes(driver, calls):
    state = driver.execute_script("return JSON.parse(localStorage.getItem('srw_state_v1') || 'null')")
    assert state["settings"]["enableWeb"] is False, "web search should start off"
    drag(driver, wide_line(driver, 2))
    release(driver)
    wait_for(driver, "return !document.getElementById('selPop').classList.contains('hidden')", 5)
    driver.find_element(By.ID, "spNote").click()
    time.sleep(0.5)
    words, width, room = placeholder_fits(driver)
    assert words == "Write a note, or @ai to ask…" and width <= room, (words, width, room)
    for text in ("Why is the [CLS] token used?", "email bob@ai-lab.org about this"):
        send_note(driver, text)
    assert not calls, calls
    send_note(driver, "@ai why mask 15% of tokens?")
    started = time.time()
    # The stub answer contains math, so the app loads MathJax from its CDN under the CSP.
    try:
        wait_for(driver, "return document.querySelector('#notesList mjx-container svg')", 60)
    except TimeoutException:
        seen = driver.execute_script("""
          const replies = [...document.querySelectorAll('#notesList .reply')].map(r => r.innerText.replace(/\\s+/g, ' ').slice(0, 80));
          return { replies: replies.slice(-2), mathjax: window.MathJax?.version || (document.getElementById('mathjax-script') ? 'loading' : 'not loaded'),
                   focused: document.activeElement.id || document.activeElement.className, violations: window.violations };
        """)
        download = driver.execute_script(MATHJAX_DOWNLOAD)
        raise AssertionError(f"No typeset answer after 60 s. AI requests: {len(calls)}. MathJax download: {download}. Page: {seen}") from None
    typeset = f"{time.time() - started:.1f} s, of which the MathJax download took {driver.execute_script(MATHJAX_DOWNLOAD)}"
    assert calls[0]["maxTokens"] == 220 and 'why mask 15% of tokens?' in calls[0]["user"], calls[0]
    answer = calls[1]
    tools = [t["function"]["name"] for t in answer.get("tools", [])]
    assert "web_search" not in tools and not answer.get("web"), answer
    # Sending re-focuses the note's reply box again a moment later. That must not pull the cursor
    # out of the document question box if the reader has moved there in the meantime.
    driver.execute_script("""
      const reply = document.querySelector('.card.sel .tc-input');
      reply.value = 'one more plain note';
      reply.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      document.getElementById('composerInput').focus();
    """)
    time.sleep(0.3)
    focused = driver.execute_script("return document.activeElement.id || document.activeElement.className")
    assert focused == "composerInput", f"the cursor jumped back to the note: {focused}"
    return typeset


def check_selection(driver):
    pdf = paper()
    driver.execute_script("""
      const bytes = Uint8Array.from(atob(arguments[0]), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], arguments[1], { type: 'application/pdf' }));
      const input = document.getElementById('fileInput');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    """, base64.b64encode(pdf["buffer"]).decode(), pdf["name"])
    layer = '#contPages .pg[data-page="1"] .textLayer'
    wait_for(driver, f"return document.querySelector('{layer}')?.textContent.includes('June 2022.')")
    span = driver.execute_script(f"return [...document.querySelectorAll('{layer} span')].find(s => s.textContent === 'June 2022.')")
    driver.execute_script(CENTRE_IN_READER, span)
    time.sleep(0.4)
    left, right, mid, bottom = driver.execute_script("const r = arguments[0].getBoundingClientRect(); return [r.left, r.right, r.top + r.height / 2, r.bottom];", span)
    # Past the end of the line and just below it: the selection must stay on "June 2022.".
    drag(driver, [(round(left + 1), round(mid)), (round(right + 24), round(mid)), (round(right + 24), round(bottom + 1))])
    time.sleep(0.3)
    held = " ".join(driver.execute_script("return getSelection().toString()").split())
    release(driver)
    assert held == "June 2022.", held
    wait_for(driver, "return !document.getElementById('selPop').classList.contains('hidden')", 5)
    driver.find_element(By.ID, "spHi").click()
    wait_for(driver, "return document.querySelectorAll('#notesList .card').length === 1", 5)


def check_find(driver):
    driver.find_element(By.ID, "btnSearch").click()
    query = driver.find_element(By.ID, "findInput")
    query.send_keys("Transformer")
    # The search reads every page's text, so it can take a moment on a slow machine.
    wait_for(driver, "return document.querySelectorAll('#rdScroll mark').length > 0", 15)
    query.send_keys(Keys.ENTER)  # the next match scrolls into view inside the reader
    time.sleep(0.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--browser", choices=["safari", "chrome"], default="safari")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    url, calls = serve(args.root.resolve())
    if args.browser == "safari":
        driver = webdriver.Safari()
    else:
        options = webdriver.ChromeOptions()
        options.add_argument("--headless=new")
        driver = webdriver.Chrome(options=options)
    try:
        # Small enough to fit a CI Mac's 1024x768 screen. Safari there lays out and handles input normally
        # but does not draw text, so its screenshots come out blank; these checks do not rely on them.
        driver.set_window_size(1000, 700)
        driver.get(url + "/app")
        wait_for(driver, "return document.querySelector('.textLayer span')")
        print(f"{args.browser} {driver.capabilities.get('browserVersion')}", flush=True)
        offsets = [("loaded", page_offset(driver))]
        check_page_policy(driver, url)
        offsets.append(("page policy", page_offset(driver)))
        print("Page policy: CSP served and enforced, analytics stub allowed, PDF rendered", flush=True)
        typeset = check_notes(driver, calls)
        offsets.append(("notes", page_offset(driver)))
        print(f"Notes: plain notes sent nothing, @ai sent without web search, MathJax typeset the answer in {typeset}, placeholder fits", flush=True)
        check_find(driver)
        offsets.append(("find", page_offset(driver)))
        print("Find: matches highlighted", flush=True)
        check_selection(driver)
        offsets.append(("selection", page_offset(driver)))
        print("Selection: a drag past the line end stayed on its line and became a highlight", flush=True)
        # [page scrollTop, visible-area offset, page height, window height] after each step.
        print("Offsets:", offsets, flush=True)
        assert all(offset[0] == 0 and offset[1] == 0 for _, offset in offsets), f"The whole app moved out of place: {offsets}"
        print("Layout: the app stayed in the window throughout", flush=True)
        violations = [v for v in driver.execute_script("return window.violations") if not v.startswith("script-src eval")]
        assert not violations, violations
        print("No CSP violations other than the deliberate eval probe", flush=True)
        problem = check_ocr(driver, url)
        if problem:
            print(f"::warning title=OCR in {args.browser}::{problem}", flush=True)
        else:
            print("OCR: Tesseract loaded from its CDN under the CSP and read the test line", flush=True)
    finally:
        driver.quit()


if __name__ == "__main__":
    main()
