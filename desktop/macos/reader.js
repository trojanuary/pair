// Loaded only by the desktop build, inside the sandboxed reader.
(() => {
  const files = window.pairedxFiles;
  if (!files) return;
  document.getElementById('btnShareHtml')?.remove();
  let reader;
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
    open: files.open, drop: files.drop, readKeys: files.readKeys, storeKeys: files.storeKeys,
    save: () => run(() => save()),
    settings(modal) {
      modal.querySelector('[data-pane="storage"]').textContent = 'Choose File → Save to keep the paper, notes, screenshots, and AI conversations in one PDF. File → Save As creates a copy.';
      modal.querySelector('.set-lead').textContent = 'PairedX uses its hosted AI service. You can use the shared trial quota or add a provider key.';
      modal.querySelector('[data-pane="ai"] .hint').textContent = 'Your provider keys are encrypted using the Mac keychain and sent to the PairedX AI service with each request.';
    },
    start(api) {
      reader = api;
      const open = document.getElementById('newBtn');
      open.lastChild.textContent = ' Open PDF';
      open.title = 'Open PDF';
      document.getElementById('fileInput').accept = 'application/pdf,.pdf';
      document.getElementById('btnSaveNotes').title = 'Save PDF';
      document.getElementById('btnImportNotes')?.remove();
      files.onCommand((action, value) => run(async () => {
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
