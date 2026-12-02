# PairedX for Mac

Sign in to GitHub and open the latest successful Mac build. Under **Artifacts**, download **PairedX-mac-arm64** for an Apple M-series Mac or **PairedX-mac-x64** for an Intel Mac. Unzip both ZIPs and move **PairedX.app** to **Applications**. [Download PairedX for Mac](https://github.com/trojanuary/pair/actions/workflows/pairedx-mac.yml?query=branch%3Amac-app)

Open a PDF from Finder, the sidebar, or **File → Open PDF**. Use **⌘S** to save the paper and its notes together. **⇧⌘S** saves a copy. The bundled BERT sample asks for a destination on its first save.

Choose **File → Share as HTML…** to export a read-only copy of the paper, notes and math that opens offline in a browser.

## AI and updates

Reading, highlighting, notes, screenshots, English OCR, saving and sharing work offline. To enable AI, go to **PairedX → Settings… → AI & Tools**, enter your own OpenRouter key and select **Save**. Choose **Ask AI** on a selection, ask about the whole document, or type **@ai** in a note. Plain notes stay local, including questions.

Your Mac sends AI requests directly to OpenRouter using your key. Depending on what you ask, the model can receive the question, conversation, selected passage, screenshot or text from other pages. The app supports document tools, vision, diagrams and generated images. Turn on **Allow external web search** in Settings to let OpenRouter search. You can also configure your own compatible API endpoint and models. Capabilities depend on the chosen models and provider.

Saved keys are encrypted using the macOS Keychain. Clear a key field and save to remove it. The reader shows a masked placeholder for a stored key.

Choose **PairedX → Check for Updates…** to look up successful builds on GitHub. You can download the matching ZIP and replace the app yourself. Checking is manual. GitHub receives a build-list request without your paper, notes or provider key.

## Run locally

Use Node.js 22.12 or newer. Run these commands from the repository root.

```sh
cd desktop/macos
npm ci
npm start
```

The build copies the shared reader from `app.html`, `src/`, `vendor/`, and `assets/`. Electron, the native file bridge, dependencies, tests, and build output stay in this folder. The local app includes English OCR, fonts and MathJax.

## Build a Mac test app

Run this command on a Mac.

```sh
npm run package
```

The output is `dist/PairedX-darwin-<arch>/PairedX.app` and `dist/PairedX-mac-<arch>.zip`. The architecture defaults to the build Mac. Pass `-- arm64` or `-- x64` to choose it explicitly. The script signs development builds ad hoc. Public distribution needs a Developer ID signature and Apple notarization.

## How saving works

Each saved PDF carries standard page annotations and a versioned embedded file containing that paper’s editable PairedX notes, replies, tags, and images. The document ID stays stable across edits and renames. On open, the reader restores the workspace and draws its own editable marks. Standard comments carry a plain-text conversation. A screenshot note appears as a rectangle. Other readers can edit the comment text, delete a mark, or add their own notes. PairedX preserves those edits on the next save. Each native PairedX annotation also carries a compressed copy of its thread and images. This lets the app recover surviving notes after Apple PDFKit rewrites the PDF and drops the document-level attachment.

The app keeps a local working copy. Saving writes a temporary sibling file, checks the original for changes, and replaces it atomically. Use **Save As** if the original is read-only or has changed in another app. Open an unlocked copy of an encrypted PDF to edit it.

## Find your notes in Apple Preview

1. Save the PDF in PairedX with **⌘S**. Open the saved file in Preview.
2. Choose **View → Highlights and Notes**. Click a sidebar entry to jump to its page, even if the paper opened on its title page.
3. To read a figure discussion, click the sticky note beside its rectangle. For a PDF saved by an older PairedX build, choose **File → Save As…** in the current app and open the new copy in Preview.

Preview shows the plain-text conversation. Open the PDF in PairedX to see the captured image and formatted replies. [Apple’s Preview guide](https://support.apple.com/guide/preview/add-notes-and-speech-bubbles-to-a-pdf-prvw7450efd7/mac)

## Test

```sh
npm test
npm run stage
npm run test:app
node test/app.mjs review
```

The first command checks PDF structure and on-disk saves. The app test drives Electron with Playwright. It opens the BERT paper, creates a highlight, a conversation with a deterministic AI response, and a figure capture, then saves and opens the PDF under another name with a fresh profile. The test also renders math in the saved answer and runs OCR on a new scanned page with external networking blocked. Set `PAIREDX_EXECUTABLE` to the packaged executable to test a built app.

GitHub Actions builds and signs the Apple silicon app on an Intel Mac and exercises the same reader in a native Intel build. A second Mac runs the downloadable Apple silicon app, reopens the first Mac’s annotated PDF, and tests scrolling and HTML export. The run provides Apple silicon and Intel app ZIPs, annotated PDFs, and screenshots. Both architectures exercise personal-key AI flows with a simulated OpenRouter response, and the Intel runner checks the saved comments in Apple Preview and PDFKit.
