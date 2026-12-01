# PairedX for Mac

Open a PDF from Finder, the sidebar, or **File → Open PDF**. Use **⌘S** to save the paper and its notes together. **⇧⌘S** saves a copy. The bundled BERT sample asks for a destination on its first save.

Choose **File → Share as HTML…** to export a read-only copy of the paper and its notes that someone can open in a browser.

## Run locally

Use Node.js 22.12 or newer. Run these commands from the repository root.

```sh
cd desktop/macos
npm ci
npm start
```

The build copies the shared reader from `app.html`, `src/`, `vendor/`, and `assets/`. Electron, the native file bridge, dependencies, tests, and build output stay in this folder. The local app includes English OCR and MathJax. AI requests use the service at `https://pairedx.com`. An optional provider key is encrypted with Electron’s macOS Keychain-backed storage.

## Build a Mac test app

Run this command on a Mac.

```sh
npm run package
```

The output is `dist/PairedX-darwin-<arch>/PairedX.app` and `dist/PairedX-mac-<arch>.zip`. The architecture defaults to the build Mac. Pass `-- arm64` or `-- x64` to choose it explicitly. The script signs development builds ad hoc. Public distribution needs a Developer ID signature and Apple notarization.

## How saving works

Each saved PDF carries standard page annotations and a versioned embedded file containing that paper’s editable PairedX notes, replies, tags, and images. The document ID stays stable across edits and renames. On open, the reader restores the workspace and draws its own editable marks. On save, it regenerates those marks while retaining the paper’s existing annotations and attachments.

The app keeps a local working copy. Saving writes a temporary sibling file, checks the original for changes, and replaces it atomically. Use **Save As** if the original is read-only or has changed in another app. Open an unlocked copy of an encrypted PDF to edit it.

## Test

```sh
npm test
npm run stage
npm run test:app
```

The first command checks PDF structure and on-disk saves. The app test drives Electron with Playwright. It opens the BERT paper, creates a highlight, a conversation with a deterministic AI response, and a figure capture, then saves and opens the PDF under another name with a fresh profile. The test also renders math in the saved answer and runs OCR on a new scanned page with external networking blocked. Set `PAIREDX_EXECUTABLE` to the packaged executable to test a built app.

GitHub Actions builds and signs the Apple silicon app on an Intel Mac and exercises the same reader in a native Intel build. A second Mac runs the downloadable Apple silicon app, reopens the first Mac’s annotated PDF, and tests scrolling and HTML export. The run provides the Apple silicon app ZIP, annotated PDF, and screenshots.
