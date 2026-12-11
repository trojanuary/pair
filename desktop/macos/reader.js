// Loaded only by the desktop build, inside the sandboxed reader.
(() => {
  const files = window.pairedxFiles;
  if (!files) return;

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
  async function shareHTML() {
    const doc = reader.current();
    if (!doc) { reader.toast('Open a PDF to share it.'); return; }
    await reader.shareHTML(doc.id, files.saveHTML);
  }
  window.PairedXMac = {
    open: files.open, drop: files.drop, requestAI: files.requestAI,
    exportNotes: (name, pageSize) => run(async () => {
      const result = await files.exportNotes(name, pageSize);
      if (result.status === 'saved') reader.toast('Saved ' + result.name);
    }),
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
      modal.querySelector('[data-pane="ai"] .hint').textContent = 'Saved keys stay on this Mac, in a file only your account can read. Clear a key field and save to remove it.';
    },
    start(api) {
      reader = api;
      reader.wireTextDragging(document.getElementById('rdScroll'));
      // The website's sidebar, saving through the Mac's own dialogs. Share as HTML is in the File menu.
      const savePdf = document.getElementById('btnSavePdf');
      savePdf.title = 'Save the PDF with your notes inside (⌘S)';
      savePdf.onclick = () => run(() => save());
      document.getElementById('btnShareHtml').remove();
      files.onCommand((action, value) => run(async () => {
        if (action === 'settings') return reader.openSettings();
        if (action === 'error') return reader.toast(value, 'err');
        if (action === 'open-files') return reader.openFiles(value.map(item => item.token || item.failed   // a PDF the app opened, or couldn't
          ? Object.assign(new File(item.failed ? [] : [item.bytes], item.name, { type: 'application/pdf' }), { native: item.token && item, failed: item.failed })
          : new File([item.bytes], item.name)));
        if (action === 'share-html') return shareHTML();
        if (action === 'save' || action === 'save-as') await save(action === 'save-as');
      }));
      return files.ready();
    },
  };
})();
