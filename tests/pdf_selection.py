"""Exercise browser PDF highlighting. Requires Python Playwright and ReportLab."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from math import hypot
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from reportlab.pdfgen.canvas import Canvas


@contextmanager
def serve(root):
    class StaticFiles(SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticFiles, directory=root)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/app.html"
        finally:
            server.shutdown()


def paper():
    data = BytesIO()
    pdf = Canvas(data, pagesize=(550, 740), invariant=True)

    def text(x, y, value, font="Times-Roman"):
        pdf.setFont(font, 12)
        pdf.drawString(x, y, value)

    text(40, 700, "Previous section")
    text(40, 670, "Selected publications", "Times-Bold")
    for y, author, title, journal, date in [
        (645, "A. Author,", "First paper on acoustic waves.", "Proceedings,", "June 2022."),
        (605, "B. Author,", "Second paper on energy transport.", "Annual meeting,", "January 2017."),
    ]:
        text(40, y, "•")
        text(55, y, author, "Times-Bold")
        text(120, y, title)
        text(55, y - 20, journal, "Times-Italic")
        text(150, y - 20, date)
    text(40, 555, "REVIEW", "Times-Bold")
    text(55, 531, "Unrelated review text.")
    for x, angle, label in [(95, 90, "Vertical chart label"), (270, 45, "Diagonal chart label")]:
        pdf.saveState()
        pdf.translate(x, 310)
        pdf.rotate(angle)
        text(0, 0, label)
        pdf.restoreState()
    pdf.save()
    return {"name": "Selection proof.pdf", "mimeType": "application/pdf", "buffer": data.getvalue()}


def open_paper(page, url):
    host = urlsplit(url).netloc

    def local_only(route):
        target = urlsplit(route.request.url)
        if target.scheme in ("blob", "data") or target.netloc == host:
            route.continue_()
        else:
            route.abort()

    page.route("**/*", local_only)
    page.add_init_script("""
      window.eventLog = [];
      const log = entry => { eventLog.push(Math.round(performance.now()) + ' ' + entry); if (eventLog.length > 40) eventLog.shift(); };
      for (const type of ['mousedown', 'mouseup', 'click'])
        addEventListener(type, e => log(type + ' ' + (e.target.closest?.('[id]')?.id || '') + ':' + e.target.nodeName.toLowerCase()), true);
      addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
        const n = document.querySelectorAll('#notesList .card').length;
        if (n !== window.lastCards) { window.lastCards = n; log('cards ' + n); }
      }).observe(document.body, { childList: true, subtree: true }));
    """)
    page.goto(url, wait_until="domcontentloaded")
    layer = page.locator('#contPages .pg[data-page="1"] .textLayer')
    expect(layer).to_contain_text("BERT", timeout=25000)
    page.locator("#fileInput").set_input_files(paper())
    expect(layer).to_contain_text("June 2022.", timeout=15000)
    return layer


def expect_notes(page, count):
    """Like expect(cards).to_have_count, but a failure lists the notes and the recent mouse events."""
    try:
        expect(page.locator("#notesList .card")).to_have_count(count)
    except AssertionError:
        quotes = [" ".join(t.split())[:80] for t in page.locator("#notesList .card").all_inner_texts()]
        raise AssertionError(f"expected {count} notes, found {quotes}; events: {page.evaluate('eventLog')}") from None


def box(layer, text, index=0):
    r = layer.get_by_text(text, exact=True).nth(index).bounding_box()
    return r["x"], r["x"] + r["width"], r["y"] + r["height"] / 2, r["y"] + r["height"]


def move(page, x, y):
    page.mouse.move(x, y, steps=5)
    page.evaluate("() => new Promise(requestAnimationFrame)")


def selected(page):
    return " ".join(page.evaluate("() => getSelection().toString()").split())


def expect_selection(page, text):
    # WebKit can recalculate its native range after the mouse stops; a busy CI Mac may take a while.
    try:
        page.wait_for_function("text => getSelection().toString().split(/\\s+/).join(' ').trim() === text", arg=text, timeout=3000)
    except Exception:
        raise AssertionError(selected(page)) from None


def focus(page):
    return page.evaluate("() => [getSelection().focusNode?.textContent, getSelection().focusOffset]")


def check_mouse(page, url):
    layer = open_paper(page, url)
    cards = page.locator("#notesList .card")
    left, right, mid, bottom = box(layer, "June 2022.")
    heading, _, heading_y, heading_bottom = box(layer, "Selected publications")
    bullet, _, bullet_y, _ = box(layer, "•", 1)
    reader = page.locator("#rdScroll")
    initial_scroll = reader.evaluate("e => e.scrollTop")
    page.mouse.move(left + 0.8, mid)
    page.mouse.down()
    move(page, right + 24, mid)
    assert selected(page) == "June 2022.", selected(page)
    move(page, right + 24, bottom + 1)
    assert focus(page) == ["June 2022.", 10], focus(page)
    expect_selection(page, "June 2022.")
    move(page, bullet - 8, bullet_y)
    assert focus(page) == ["•", 0], focus(page)
    move(page, heading - 8, heading_y)
    assert focus(page) == ["Selected publications", 0], focus(page)
    reverse_quote = selected(page)
    assert reverse_quote.startswith("Selected publications") and reverse_quote.endswith("Proceedings,"), reverse_quote
    assert "REVIEW" not in reverse_quote and reader.evaluate("e => e.scrollTop") == initial_scroll
    page.mouse.up()
    expect(page.locator("#spHi")).to_be_visible()
    assert abs(page.locator("#selPop").bounding_box()["y"] - heading_bottom - 8) < 8
    page.locator("#spHi").click()
    expect_notes(page, 1)

    page.locator("#btnContinuous").click()
    layer = page.locator("#pageWrap .textLayer")
    page.locator("#toolHi").click()
    journal, _, journal_y, _ = box(layer, "Annual meeting,")
    _, january, january_y, _ = box(layer, "January 2017.")
    page.mouse.move(journal - 8, journal_y)
    page.mouse.down()
    move(page, january + 25, january_y)
    page.wait_for_timeout(450)  # Hold through the reader's selectionchange debounce.
    expect_notes(page, 1)
    expect_selection(page, "Annual meeting, January 2017.")
    quote = selected(page)
    page.mouse.up()
    expect(cards).to_have_count(2)
    notice = page.locator("#toasts .toast").filter(has_text="Highlighted").last
    expect(notice).to_be_visible()
    assert notice.evaluate("""el => {
      const b = el.getBoundingClientRect();
      return !document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('#toasts');
    }"""), "A status notification intercepted the next drag"
    page.wait_for_function("""() => {
      const s = JSON.parse(localStorage.getItem('srw_state_v1'));
      return s.annotations.filter(a => a.doc === s.ui.activeDoc).length === 2;
    }""")
    page.reload(wait_until="domcontentloaded")
    expect(layer).to_contain_text("June 2022.", timeout=15000)
    expect(cards).to_have_count(2)
    notes = page.evaluate("""() => {
      const s = JSON.parse(localStorage.getItem('srw_state_v1'));
      return s.annotations.filter(a => a.doc === s.ui.activeDoc);
    }""")
    assert [" ".join(a["selected_text"].split()) for a in notes] == [reverse_quote, quote]
    _, _, journal_y, _ = box(layer, "Annual meeting,")
    bounds = layer.bounding_box()
    y = (journal_y - bounds["y"]) / bounds["height"]
    assert notes[1]["rects"] and all(r["y"] <= y <= r["y"] + r["h"] for r in notes[1]["rects"])
    page.locator("#toolCursor").click()
    layer.get_by_text("REVIEW", exact=True).dblclick()
    assert selected(page) == "REVIEW", selected(page)
    for label in ("Vertical chart label", "Diagonal chart label"):
        run = layer.get_by_text(label, exact=True)
        run.scroll_into_view_if_needed()
        # Measure the first and last caret, then drag the real mouse beyond the last glyph.
        start, end = run.evaluate("""el => {
          const node = el.firstChild, r = document.createRange();
          return [0, node.length].map(i => {
            r.setStart(node, i); r.collapse(true);
            const b = r.getBoundingClientRect();
            return [b.left + b.width / 2, b.top + b.height / 2];
          });
        }""")
        dx, dy = end[0] - start[0], end[1] - start[1]
        length = hypot(dx, dy)
        ux, uy = dx / length, dy / length
        page.mouse.move(start[0] + ux, start[1] + uy)
        page.mouse.down()
        move(page, end[0] + 12 * ux, end[1] + 12 * uy)
        page.mouse.up()
        assert selected(page) == label, (label, selected(page))


def check_touch(browser, url):
    with browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True) as context:
        page = context.new_page()
        page.add_init_script("""for (const method of ['caretPositionFromPoint', 'caretRangeFromPoint']) {
          const original = document[method];
          if (original) document[method] = function (...args) {
            window.mouseCaretCalls++; return original.apply(this, args);
          };
        }
        window.mouseCaretCalls = 0;
        document.addEventListener('pointerdown', e => { window.lastPointer = e.pointerType; }, true);
        """)
        layer = open_paper(page, url)
        word = layer.get_by_text("REVIEW", exact=True)
        word.tap()
        assert page.evaluate("() => [window.lastPointer, window.mouseCaretCalls]") == ["touch", 0]
        # Phone selection handles are OS UI. Supply the selection they produce, then use the real toolbar.
        word.evaluate("""el => {
          const r = document.createRange(); r.selectNodeContents(el);
          getSelection().removeAllRanges(); getSelection().addRange(r);
        }""")
        expect(page.locator("#spHi")).to_be_visible()
        assert page.locator("#selPop").evaluate("el => [el.style.left, el.style.top]") == ["", ""]
        page.locator("#spHi").tap()
        expect(page.locator("#notesList .card")).to_have_count(1)


REVIEW_BOX = """() => {
  const span = [...document.querySelectorAll('#contPages .pg[data-page="1"] .textLayer span')].find(s => s.textContent === 'REVIEW');
  const r = span && span.getBoundingClientRect();
  return r && { x: r.x + r.width / 2, y: r.y + r.height / 2, height: r.height };
}"""

# Chrome, Firefox and the Mac app report a trackpad pinch as wheel events with ctrlKey, a few pixels each.
TRACKPAD_PINCH = """([x, y, steps, delta]) => {
  const target = document.elementFromPoint(x, y); let prevented = 0;
  for (let i = 0; i < steps; i++) {
    const e = new WheelEvent('wheel', { clientX: x, clientY: y, deltaY: delta, ctrlKey: true, bubbles: true, cancelable: true });
    target.dispatchEvent(e); prevented += e.defaultPrevented;
  }
  return prevented;
}"""

# Safari reports a trackpad pinch as gesture events carrying the scale.
SAFARI_PINCH = """([x, y, scale]) => {
  const target = document.elementFromPoint(x, y);
  for (const [type, s] of [['gesturestart', 1], ['gesturechange', scale], ['gestureend', scale]]) {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(e, { clientX: { value: x }, clientY: { value: y }, scale: { value: s } });
    target.dispatchEvent(e);
  }
}"""


# A slow trackpad pinch, one wheel step per frame, then the fingers lift. Every frame until the page is
# drawn sharp again is recorded: whether page 1 shows nothing (an empty canvas), and how far the spot
# that was under the pointer has moved from it, up or down.
PINCH_FRAMES = """([x, y]) => new Promise(done => {
  const canvas = () => document.querySelector('#contPages .pg[data-page="1"] canvas');
  const start = canvas().getBoundingClientRect(), at = (y - start.top) / start.height;
  const label = document.getElementById('zoomVal'), before = label.textContent, frames = [];
  let steps = 0, changed = 0;
  const look = time => {
    const c = canvas(), r = c.getBoundingClientRect();
    const empty = !c.width || c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] === 0;
    frames.push({ empty, off: Math.round(r.top + at * r.height - y) });
    if (steps < 6) {   // each step goes to what is under the pointer then: a pause may have redrawn the pages
      steps++;
      document.elementFromPoint(x, y).dispatchEvent(new WheelEvent('wheel', { clientX: x, clientY: y, deltaY: -4, ctrlKey: true, bubbles: true, cancelable: true }));
    }
    if (!changed && label.textContent !== before) changed = time;
    if (changed && time - changed > 1500) done(frames); else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})"""


# One Ctrl + wheel notch; when it ends and the pages start redrawing (the zoom label changes), a second
# notch arrives at once, while they are still being drawn.
NOTCH_DURING_REDRAW = """([x, y]) => new Promise(done => {
  const label = document.getElementById('zoomVal');   // each notch goes to what is under the pointer then, as a real one does
  const notch = () => document.elementFromPoint(x, y).dispatchEvent(new WheelEvent('wheel', { clientX: x, clientY: y, deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
  new MutationObserver((_, watch) => { watch.disconnect(); notch(); done(); })
    .observe(label, { childList: true, characterData: true, subtree: true });
  notch();
})"""


# Two fingers on a touch screen, moving from one gap to another. Only where the browser can make touches:
# WebKit on a Mac has Touch but refuses to construct one.
TOUCH_PINCH = """([x, y, from, to]) => {
  try { new Touch({ identifier: 0, target: document.body }); } catch (e) { return false; }
  const target = document.elementFromPoint(x, y);
  const fingers = gap => [1, 2].map(id => new Touch({ identifier: id, target, clientX: x + (id === 1 ? -gap : gap) / 2, clientY: y }));
  const fire = (type, touches) => target.dispatchEvent(new TouchEvent(type, { touches, changedTouches: touches, bubbles: true, cancelable: true }));
  fire('touchstart', fingers(from)); fire('touchmove', fingers(to)); fire('touchend', []);
  return true;
}"""


def check_zoom(browser, url):
    """Ctrl or ⌘ + wheel and trackpad pinches zoom the paper around the pointer, not the whole page."""
    with browser.new_context(viewport={"width": 1460, "height": 940}) as context:
        page = context.new_page()
        open_paper(page, url)
        reader = page.locator("#rdScroll")
        level = lambda: int(page.locator("#zoomVal").inner_text().rstrip("%"))

        def zoom(gesture, hold="both", at=None):
            """Zooms with the pointer on the word REVIEW (or at at(word)). hold: which way that spot must stay put."""
            word, before = page.evaluate(REVIEW_BOX), level()
            x, y = at(word) if at else (word["x"], word["y"])
            page.mouse.move(x, y)
            gesture(x, y)
            expect(page.locator("#zoomVal")).not_to_have_text(f"{before}%")
            after = level()
            # Drawn again at the new size, with the word that was under the pointer still under it, unless
            # the reader is scrolled to an edge of the page and can't move further.
            page.wait_for_function(f"""([x, y, height, hold]) => {{
              const r = ({REVIEW_BOX})(), rd = document.getElementById('rdScroll');
              const held = (moved, scroll, end) => Math.abs(moved) < 6 || scroll <= 0 || scroll >= end - 1;
              return !!r && Math.abs(r.height - height) < 2
                && (hold === 'none' || held(r.y - y, rd.scrollTop, rd.scrollHeight - rd.clientHeight))
                && (hold !== 'both' || held(r.x - x, rd.scrollLeft, rd.scrollWidth - rd.clientWidth));
            }}""", arg=[word["x"], word["y"], word["height"] * after / before, hold])
            return before, after

        def wheel_notches(key, count=1, down=False):
            def gesture(x, y):
                page.keyboard.down(key)
                for _ in range(count):
                    page.mouse.wheel(0, 100 if down else -100)
                page.keyboard.up(key)
            return gesture

        # A pinch and its end are seamless: no frame shows an empty page, and the spot under the pointer
        # stays there, also when the fingers lift and the sharp pages replace the preview.
        word = page.evaluate(REVIEW_BOX)
        page.mouse.move(word["x"], word["y"])
        recorded = page.evaluate(PINCH_FRAMES, [word["x"], word["y"]])
        assert level() > 115, level()
        assert not any(f["empty"] for f in recorded), [f["empty"] for f in recorded]
        assert max(abs(f["off"]) for f in recorded) <= 3, [f["off"] for f in recorded]
        page.wait_for_function(f"""h => {{ const r = ({REVIEW_BOX})(); return !!r && r.height > h * 1.2; }}""", arg=word["height"])

        # In the grey margin beside the page, the same height on the page stays under the pointer.
        margin = reader.bounding_box()["x"] + 3
        before, after = zoom(wheel_notches("Control"), hold="vertical", at=lambda word: (margin, word["y"]))
        assert abs(after - before * 1.284) <= 2, (before, after)   # one notch zooms in about 28%
        top, end = reader.evaluate("el => [el.scrollTop, el.scrollHeight - el.clientHeight]")
        assert 0 < top < end, (top, end)   # held by scrolling, not by an edge
        before, after = zoom(wheel_notches("Meta"))
        assert abs(after - before * 1.284) <= 2, (before, after)

        def trackpad_out(x, y):
            assert page.evaluate(TRACKPAD_PINCH, [x, y, 10, 3]) == 10   # the browser never zooms the whole page
        before, after = zoom(trackpad_out, hold="none")
        assert abs(after - before * 0.741) <= 2, (before, after)

        before, after = zoom(lambda x, y: page.evaluate(SAFARI_PINCH, [x, y, 1.5]))
        assert abs(after - before * 1.5) <= 2, (before, after)

        zoom(wheel_notches("Control", 8))
        expect(page.locator("#zoomVal")).to_have_text("300%")

        # Without Ctrl or ⌘ the wheel scrolls, as before.
        top = reader.evaluate("el => el.scrollTop")
        page.mouse.wheel(0, 300)
        page.wait_for_function("top => document.getElementById('rdScroll').scrollTop !== top", arg=top)
        expect(page.locator("#zoomVal")).to_have_text("300%")

        # Close to a limit, a whole gesture still reaches it, though only a sliver of it fits. 285% is
        # within 6% of 300%, the movement below which a gesture counts as a nudge rather than a zoom.
        def at_center(gesture, expected):
            box = reader.bounding_box()
            x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            page.mouse.move(x, y)
            gesture(x, y)
            expect(page.locator("#zoomVal")).to_have_text(expected)

        def from_285():
            page.locator("#zoomOut").click()
            expect(page.locator("#zoomVal")).to_have_text("285%")

        from_285()
        at_center(wheel_notches("Control"), "300%")
        from_285()
        at_center(lambda x, y: page.evaluate(SAFARI_PINCH, [x, y, 1.3]), "300%")
        from_285()
        at_center(lambda x, y: page.evaluate(TOUCH_PINCH, [x, y, 100, 130]) or page.locator("#zoomIn").click(), "300%")
        at_center(wheel_notches("Control", 7, down=True), "52%")
        at_center(wheel_notches("Control", down=True), "50%")

        # A notch that arrives while the pages are still redrawing from the last one counts too.
        page.locator("#zoomIn").click()
        expect(page.locator("#zoomVal")).to_have_text("65%")
        at_center(lambda x, y: page.evaluate(NOTCH_DURING_REDRAW, [x, y]), "107%")   # 65% * 1.284 * 1.284

        # A slow trackpad pinch, its small steps far enough apart to end up as separate gestures, zooms
        # by every step: only two barely moving fingers on a touch screen count as no zoom at all.
        def slow_pinch(x, y):
            for _ in range(3):
                page.evaluate(TRACKPAD_PINCH, [x, y, 1, -4])
                page.wait_for_timeout(300)
        at_center(slow_pinch, "121%")   # 107% * 1.041 * 1.041 * 1.041


def check_caret_fallbacks(browser, url):
    # Exercise the legacy WebKit caret API, then a browser exposing neither API.
    for legacy in (True, False):
        with browser.new_context(viewport={"width": 1460, "height": 940}) as context:
            page = context.new_page()
            page.add_init_script("Object.defineProperty(document, 'caretPositionFromPoint', {value: undefined})")
            if not legacy:
                page.add_init_script("Object.defineProperty(document, 'caretRangeFromPoint', {value: undefined})")
            layer = open_paper(page, url)
            if legacy:
                left, right, y, _ = box(layer, "June 2022.")
                page.mouse.move(left + 0.8, y)
                page.mouse.down()
                move(page, right + 24, y)
                page.mouse.up()
                assert selected(page) == "June 2022.", selected(page)
            else:
                layer.get_by_text("REVIEW", exact=True).dblclick()
                assert selected(page) == "REVIEW", selected(page)
            expect(page.locator("#spHi")).to_be_visible()


# Make the page behave as if it were busy: a zero-delay timer queued while a mouseup is handled
# runs 300 ms late, after the next mousedown and drag, which is what Chrome does under load.
LATE_RELEASE_TIMERS = """
  const realTimeout = window.setTimeout;
  let releasing = false;
  addEventListener('mouseup', () => { releasing = true; realTimeout(() => { releasing = false; }); }, true);
  window.setTimeout = (fn, ms, ...rest) => realTimeout(fn, releasing && !ms ? 300 : ms, ...rest);
"""


def check_busy_page(browser, url):
    """The selection check queued by clicking the highlighter can run after the next drag has begun.
    It must not turn the half-made selection into a highlight, or into a duplicate on release."""
    page = browser.new_page(viewport={"width": 1460, "height": 940})
    page.add_init_script(LATE_RELEASE_TIMERS)
    layer = open_paper(page, url)
    page.locator("#toolHi").click()
    journal, _, journal_y, _ = box(layer, "Annual meeting,")
    _, january, january_y, _ = box(layer, "January 2017.")
    page.mouse.move(journal - 8, journal_y)
    page.mouse.down()
    move(page, january + 25, january_y)
    page.wait_for_timeout(450)  # past the late timer
    expect_notes(page, 0)
    page.mouse.up()
    expect_notes(page, 1)
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", choices=["chromium", "firefox", "webkit", "all"], default="all")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--chromium-executable", help="Use an installed Chromium binary")
    args = parser.parse_args()
    names = ("chromium", "firefox", "webkit") if args.browser == "all" else [args.browser]
    with serve(args.root) as url, sync_playwright() as playwright:
        for name in names:
            executable = args.chromium_executable if name == "chromium" else None
            with getattr(playwright, name).launch(executable_path=executable) as browser:
                page = browser.new_page(viewport={"width": 1460, "height": 940})
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                check_mouse(page, url)
                assert not errors, errors
                print(f"{name} {browser.version} passed drag, reverse, save, reopen, double-click and rotated text", flush=True)
                check_busy_page(browser, url)
                print(f"{name} passed a late selection check during the next drag", flush=True)
                check_zoom(browser, url)
                print(f"{name} passed Ctrl and ⌘ wheel zoom and trackpad pinches, held under the pointer, from the margin and up to both limits", flush=True)
                if name in ("chromium", "webkit"):
                    check_touch(browser, url)
                    print(f"{name} passed touch input and the mobile highlight toolbar", flush=True)
                if name == "webkit":
                    check_caret_fallbacks(browser, url)
                    print("WebKit passed both caret API fallbacks", flush=True)


if __name__ == "__main__":
    main()
