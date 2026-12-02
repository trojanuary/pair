// Loaded only by the desktop build, inside the sandboxed reader.
(() => {
  const files = window.pairedxFiles;
  if (!files) return;
  document.getElementById('btnShareHtml')?.remove();

  // PDF.js draws the glyphs on canvas and positions separate text spans over them.
  // Chromium hit-tests the page container between those spans. Its DOM offset can
  // be many lines away from the pointer, especially beside a hanging indent.
  function wireTextDragging(scroller) {
    let drag = null, frame = 0;

    function caretAt(layer, x, y) {
      const hit = document.elementFromPoint(x, y)?.closest('span');
      const caret = document.caretPositionFromPoint(x, y);
      if (caret?.offsetNode.nodeType === Node.TEXT_NODE && hit && layer.contains(hit) && hit.contains(caret.offsetNode)) return caret;

      const page = layer.getBoundingClientRect();
      let runs = drag.pages.get(layer);
      if (!runs) {
        runs = [];
        for (const span of layer.querySelectorAll('span:not(.markedContent)')) {
          if (!span.textContent.trim()) continue;
          const r = span.getBoundingClientRect();
          if (r.width && r.height) runs.push({ span, left: r.left - page.left, right: r.right - page.left,
            top: r.top - page.top, bottom: r.bottom - page.top });
        }
        drag.pages.set(layer, runs);
      }
      // Use page-relative boxes so scrolling during the drag does not invalidate them.
      const px = x - page.left, py = y - page.top;
      let nearest, bestY = Infinity, bestX = Infinity;
      for (const run of runs) {
        const dy = Math.max(run.top - py, 0, py - run.bottom);
        const dx = Math.max(run.left - px, 0, px - run.right);
        if (dy < bestY - 0.5 || (Math.abs(dy - bestY) <= 0.5 && dx < bestX)) {
          nearest = run; bestY = dy; bestX = dx;
        }
      }
      if (!nearest) return null;
      const { span, left, right, top, bottom } = nearest;
      // Ask Chromium for the character inside the chosen run. This also handles
      // scaled fonts, right-to-left text and the markup wrapped around search hits.
      const inset = Math.min(0.5, (right - left) / 2);
      const cx = Math.max(left + inset, Math.min(px, right - inset)) + page.left;
      const point = document.caretPositionFromPoint(cx, page.top + (top + bottom) / 2);
      return point?.offsetNode.nodeType === Node.TEXT_NODE && span.contains(point.offsetNode) ? point : null;
    }

    function update() {
      frame = 0;
      if (!drag?.moved || !drag.anchor.offsetNode.isConnected) return;
      const { anchor } = drag;
      const view = scroller.getBoundingClientRect();
      // Native edge autoscroll can continue with the pointer outside the viewport.
      const x = Math.max(view.left + 1, Math.min(drag.x, view.right - 1));
      const y = Math.max(view.top + 1, Math.min(drag.y, view.bottom - 1));
      const target = document.elementFromPoint(x, y);
      let paper = target?.closest('.pg, #pageWrap');
      if (!paper && scroller.contains(target)) {
        // The grey side margins still belong to the page at this height.
        paper = document.elementFromPoint((view.left + view.right) / 2, y)?.closest('.pg, #pageWrap');
      }
      const layer = paper?.querySelector('.textLayer');
      if (layer) drag.focus = caretAt(layer, x, y) || drag.focus;
      const focus = drag.focus;
      const sel = window.getSelection();
      if (!focus.offsetNode.isConnected) return;
      if (sel.anchorNode === anchor.offsetNode && sel.anchorOffset === anchor.offset &&
          sel.focusNode === focus.offsetNode && sel.focusOffset === focus.offset) return;
      sel.setBaseAndExtent(anchor.offsetNode, anchor.offset, focus.offsetNode, focus.offset);
    }
    function schedule() { if (drag?.moved && !frame) frame = requestAnimationFrame(update); }
    function clear() { cancelAnimationFrame(frame); frame = 0; drag = null; }

    scroller.addEventListener('mousedown', e => {
      clear();
      const layer = e.target.closest('.textLayer');
      if (!layer || e.button || e.detail !== 1 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey ||
          e.sourceCapabilities?.firesTouchEvents) return;
      drag = { pages: new Map(), startX: e.clientX, startY: e.clientY };
      drag.anchor = caretAt(layer, e.clientX, e.clientY);
      if (!drag.anchor) { clear(); return; }
      drag.focus = drag.anchor;
      document.getElementById('selPop').classList.add('hidden');
    });
    // Keep native word selection, copying and edge autoscroll. After each native
    // mouse move, correct the range before paint if it disagrees with the pointer.
    document.addEventListener('mousemove', e => {
      if (!drag) return;
      if (!(e.buttons & 1)) { clear(); return; }
      drag.x = e.clientX; drag.y = e.clientY;
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 3) drag.moved = true;
      schedule();
    });
    scroller.addEventListener('scroll', schedule, { passive: true });
    document.addEventListener('mouseup', e => {
      if (!drag || e.button !== 0) return;
      cancelAnimationFrame(frame);
      drag.x = e.clientX; drag.y = e.clientY;
      update();
      clear();
    }, true);
    scroller.addEventListener('dragstart', clear);
    window.addEventListener('blur', clear);
  }

  let reader;
  let keyStatus = { openrouter: false, compat: false };
  const savedKey = '••••••••';
  const keyFields = { openrouter: '#kOpenrouter', compat: '#kCompat' };
  let pending = Promise.resolve();
  function run(work) {
    pending = pending.then(work).catch(error => reader.toast(error.message || String(error), 'err'));
    return pending;
  }
  async function save(saveAs = false) {
    const doc = reader.current();
    if (!doc) { reader.toast('Open a PDF to save it.'); return; }
    const bytes = await reader.bytes(doc.id);
    if (!bytes) throw new Error('Open the PDF again before saving.');
    const { annotations } = await reader.notes(doc.id);
    const result = await files.save({ bytes, annotations, name: doc.name, token: doc.fileToken, documentId: doc.sha || null, saveAs });
    if (result) {
      doc.sha = result.documentId;
      doc.diskRevision = result.revision;
      doc.fileToken = result.token;
      doc.name = result.name;
      reader.didSave();
      reader.toast('Saved ' + result.name);
    }
  }
  window.PairedXMac = {
    open: files.open, drop: files.drop, requestAI: files.requestAI,
    async loadKeys() { keyStatus = await files.providerStatus(); },
    hasKey(provider) { return !!keyStatus[provider]; },
    async saveSettings(modal) {
      const changes = { compatBase: modal.querySelector('#cBase').value.trim() };
      for (const [provider, selector] of Object.entries(keyFields)) {
        const value = modal.querySelector(selector).value.trim();
        if (value !== savedKey) changes[provider] = value;
      }
      keyStatus = await files.storeKeys(changes);
    },
    save: () => run(() => save()),
    settings(modal) {
      modal.querySelector('[data-pane="storage"]').textContent = 'Choose File → Save to keep the paper, notes, screenshots, and AI conversations in one PDF. File → Save As creates a copy.';
      modal.querySelector('.set-lead').textContent = 'Read and annotate offline. To use AI, add your own API key. Your Mac sends requests directly to the provider you choose.';
      modal.querySelector('#kOpenrouter').placeholder = 'Your OpenRouter API key';
      for (const [provider, selector] of Object.entries(keyFields)) {
        const input = modal.querySelector(selector);
        input.value = keyStatus[provider] ? savedKey : '';
        input.autocomplete = 'off';
      }
      modal.querySelector('.set-foot').textContent = 'Choose Ask AI, ask about the document, or type @ai in a note to send a request to your default provider.';
      modal.querySelector('[data-pane="ai"] .hint').textContent = 'Saved keys are encrypted using the Mac keychain. Clear a key field and save to remove it.';
    },
    start(api) {
      reader = api;
      wireTextDragging(document.getElementById('rdScroll'));
      const open = document.getElementById('newBtn');
      open.lastChild.textContent = ' Open PDF';
      open.title = 'Open PDF';
      document.getElementById('fileInput').accept = 'application/pdf,.pdf';
      document.getElementById('btnSaveNotes').title = 'Save PDF';
      document.getElementById('btnImportNotes')?.remove();
      files.onCommand((action, value) => run(async () => {
        if (action === 'settings') return reader.openSettings();
        if (action === 'error') return reader.toast(value, 'err');
        if (action === 'open') return reader.openPdfFile(new File([value.bytes], value.name, { type: 'application/pdf' }), value);
        if (action === 'share-html') {
          const doc = reader.current();
          if (!doc) return reader.toast('Open a PDF to share it.');
          return reader.shareHTML(doc.id, files.saveHTML);
        }
        if (action === 'save' || action === 'save-as') await save(action === 'save-as');
      }));
      return files.ready();
    },
  };
})();
