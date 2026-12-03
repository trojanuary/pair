// Loaded only by the desktop build, inside the sandboxed reader.
(() => {
  const files = window.pairedxFiles;
  if (!files) return;
  document.getElementById('btnShareHtml')?.remove();
  document.getElementById('btnSavePdf')?.remove();   // File → Save does this on the Mac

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
      reader.wireTextDragging(document.getElementById('rdScroll'));
      const open = document.getElementById('newBtn');
      open.lastChild.textContent = ' Open PDF';
      open.title = 'Open a PDF, or a paper shared from the website (.html or .notes.json)';
      document.getElementById('fileInput').accept = 'application/pdf,.pdf';
      document.getElementById('btnSaveNotes').title = 'Save PDF';
      document.getElementById('btnImportNotes')?.remove();
      files.onCommand((action, value) => run(async () => {
        if (action === 'settings') return reader.openSettings();
        if (action === 'error') return reader.toast(value, 'err');
        if (action === 'open') return reader.openPdfFile(new File([value.bytes], value.name, { type: 'application/pdf' }), value);
        if (action === 'import') return reader.openFiles([new File([value.bytes], value.name)]);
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
