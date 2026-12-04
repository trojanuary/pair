# PairedX — a source-linked AI reading workspace

> **Not another chat‑with‑your‑PDF.** An AI reading workspace that stays **pinned to the source**: every highlight, note, screenshot, and answer anchors to the exact spot it came from, so nothing floats free of its evidence. Your PDF never leaves your machine, you bring your own model, and your notes are a portable file you own — open‑source and self‑hostable (AGPL).

**▶ Try the web app: [pairedx.com](https://pairedx.com)** — no signup, no install. Choose **Enter the web app** to load the bundled *BERT* sample paper (Devlin et al., 2019, [CC BY 4.0](https://aclanthology.org/N19-1423/)), or drop in your own PDF. · **[See every feature →](https://pairedx.com/features.html)**

**⬇ Download for macOS: [PairedX for Apple silicon (M-series)](https://github.com/trojanuary/pair/releases/latest/download/PairedX-mac-arm64.dmg)** — read and annotate offline, and save your notes directly in the PDF. On an Intel Mac, download the [Intel version](https://github.com/trojanuary/pair/releases/latest/download/PairedX-mac-x64.dmg) instead. macOS blocks the first launch until you click **Open Anyway** in **System Settings → Privacy & Security** ([first-launch steps](#pairedx-for-mac)).

<div align="center"><a href="https://pairedx.com/app"><img src="docs/screenshots/pairedx-walkthrough.gif" alt="PairedX walkthrough — highlight a passage, ask the AI, and the answer stays pinned to the source with a connector line" width="740"></a></div>

<div align="center"><sub>▶ <b><a href="https://pairedx.com">Watch the full walkthrough</a></b> — highlight → ask → source-pinned answer</sub></div>

- <a href="#what-it-is">What it is</a> · <a href="#why-its-different">Why it's different</a>
- <a href="#using-the-app">Using the app</a> · <a href="#pairedx-for-mac">PairedX for Mac</a> · <a href="#configure-the-ai">Configure the AI</a>
- <a href="#deploy-your-own-vercel"><b>Deploy your own →</b></a>
- <a href="#run-locally"><b>Run locally →</b></a>
- <a href="#how-it-works-codebase">How it works</a>
- <a href="#privacy--keys">Privacy &amp; keys</a> · <a href="#security">Security</a>

---

## What it is

PairedX is a reading workspace for papers and reports, available in a browser and as a Mac app. Open a PDF, highlight text or capture a figure, and ask an AI about it. The answer stays **linked to that exact passage or region**. Both save the notes inside the PDF, so a paper moves between the website and the Mac app with its notes. The web reader also keeps a local library.

- **Source-linked notes** — highlights, comments, screenshots, and AI answers all pin to their location in the document. When you drag through a bullet indent or past a line ending, the selection follows the nearest line of text.
- **A tool-using AI agent** — for questions it needs more context for, the AI can read other pages, search the whole document, pull the outline, and generate diagrams/images — you can watch every step under *“Show the agent’s work.”*
- **Renders math & code** — LaTeX (`\( … \)`, `\[ … \]`, `$$ … $$`) is typeset with MathJax; fenced code blocks render as code.
- **Screenshots of figures** — box any figure/equation and ask about it directly.
- **Share a whole annotated paper** — export the document + notes as one self-contained `.html` that opens anywhere (read-only) and re-opens in PairedX to keep editing.
- **Notes re-attach by content** — a PDF is identified by the SHA-256 of its bytes, so the same paper opened under a different name, folder, or machine picks its notes back up automatically.
- **Continuous or single-page** reading, with find-in-document, filters, and tags.
- **Scanned PDFs get OCR'd on-device** — an image-only PDF is auto-detected; one tap runs OCR **on your device** (nothing uploaded) and rebuilds a real text layer, so find, highlights, and the AI work like a normal text PDF. Results cache, so it runs once.
- **Bring your own model** — OpenRouter (default) or any OpenAI-compatible endpoint. The website stores your personal key in the browser. The Mac app keeps saved keys in a file only your Mac account can read.
- **Portable web notes** — notes stay in the browser and can auto-save to a folder as `<doc>.notes.json` (Chrome/Edge), so they travel with the PDF (great for Drive folders and other machines). In any browser, **Save PDF with notes** keeps them inside the paper.
- **Fully customizable prompts** — edit every system prompt and even the agent’s tool descriptions in **Settings → Templates**, and export/import them as JSON.

## Every note stays linked to its source

A connector line ties each note in the side panel to the exact spot it came from — a **highlighted passage** or a **captured figure** — so you can always trace a claim back to the page.

<div align="center"><img src="docs/screenshots/04-connector.framed.png" alt="A note in the side panel joined by a connector line to the exact highlighted sentence on the PDF" width="720"></div>

<div align="center"><img src="docs/screenshots/07-screenshot-note.framed.png" alt="A note built from a figure captured out of the PDF, with an AI answer about it" width="380"></div>

## Scanned PDFs read like real text — on your device

Open an image-only PDF and PairedX notices there's no selectable text, then offers **one-tap OCR on your device** using Tesseract. The Mac app bundles English OCR for offline use. It rebuilds a real, positioned text layer, so **find, highlights, source-anchored notes, and the AI all work like a normal PDF**. Results are cached (keyed by the file's SHA-256), so a document is OCR'd once.

<div align="center"><img src="docs/screenshots/feat-ocr-banner.framed.png" alt="PairedX detecting a scanned PDF and offering one-tap on-device OCR" width="720"></div>

## Why it's different

“Chat with your PDF” is a saturated, commodity category — ChatPDF, NotebookLM, SciSpace, Elicit, Adobe Acrobat AI, and a dozen others all do it. PairedX isn't trying to win that race. Its point is the **combination** the mainstream tools don't offer: notes pinned to an exact spot in the PDF, your file staying on your machine, your own model and prompts, an inspectable agent trace, notes as a portable file you keep, and the whole thing open-source and self-hostable.

Any one of these exists somewhere — having them **together** is the wedge. (We're not claiming to be the *only* open-source PDF reader; small self-hostable projects exist. The bet is being a *polished, mainstream* one that's pinned, private, and yours out of the box.)

| | **PairedX** | NotebookLM | ChatPDF | Beaver&nbsp;¹ | Readwise |
|---|:---:|:---:|:---:|:---:|:---:|
| Notes pin to an exact spot in the PDF | ✅ | — | — | ~ | — |
| Opens your local file — no full-file upload | ✅ | — | — | ✅ | — |
| Bring your own model / key | ✅ | — | — | — | ~ |
| Inspectable agent trace | ✅ | — | — | — | — |
| Notes are a portable file you own | ✅ | — | — | ~ | ~ |
| Open-source & self-hostable | ✅ | — | — | — | — |
| **Price** | **Free** | Free | Freemium | Free | ~$120/yr |

<sub>Compared with the mainstream tools we're most often asked about, to the best of our knowledge as of July 2026 — corrections welcome via a GitHub issue. **~** = partial. **¹ Beaver** is a free Zotero plugin (so it needs Zotero, and pins via Zotero's own annotations) but routes AI through its own cloud and isn't self-hostable. **Readwise Reader** lets you bring your own OpenAI key only (not other providers) and isn't self-hostable; portable-notes support varies by export.</sub>

## Using the app

**1. Open a document.** The sample paper loads automatically. Choose **New** in the web sidebar or **File → Open…** on Mac to read your own paper.

**2. Pick a tool** (top toolbar):

- **Cursor** — select text to get a small popover: **Highlight · Note · Ask AI**.
- **Highlight (pen)** — drag to drop a yellow highlight instantly.
- **Comment** — click anywhere on the page to drop a point comment.
- **Screenshot** — box a figure or equation to capture it (works in single-page and continuous scroll).

**3. Ask the AI.** Select a passage and choose **Ask AI**, use the document question box, or type `@ai` in a note. The answer renders with math and code and stays linked to the source. Open **“Show the agent’s work”** to see which tools it used.

<div align="center"><img src="docs/screenshots/05-ai-answer.framed.png" alt="A source-linked AI answer with rendered LaTeX and a provenance panel" width="410"></div>

**4. Save your notes.** In the web reader, choose **Save PDF with notes** to keep the paper and its notes in one file. You can also choose a notes folder in **Settings → Storage** in a supported browser, or export and import notes as JSON. On Mac, choose **File → Save** (⌘S) to write the annotations into your PDF.

## PairedX for Mac

Download [PairedX for Apple silicon](https://github.com/trojanuary/pair/releases/latest/download/PairedX-mac-arm64.dmg) (M-series Macs) or [for Intel](https://github.com/trojanuary/pair/releases/latest/download/PairedX-mac-x64.dmg). **Apple menu → About This Mac** shows your chip. No GitHub account is needed. Open the downloaded file and drag **PairedX** to **Applications**.

**The first time you open it**, macOS blocks it, because the app is not yet signed with an Apple Developer ID. Click **Done**, then open **Apple menu → System Settings → Privacy & Security**, scroll down to **Security**, and click **Open Anyway** next to the PairedX message. Enter your Mac password and confirm with **Open Anyway**. You need to do this once for each new download, within about an hour of the first attempt. See [Apple’s guide](https://support.apple.com/102445).

Reading, highlighting, screenshots, English OCR and saving work offline. To use AI, enter your own OpenRouter key in **PairedX → Settings… → AI & Tools**. You can also configure a compatible provider. The Mac app sends AI requests directly to the provider you choose. **PairedX → Check for Updates…** checks the releases on GitHub on demand.

### Find your notes in Apple Preview

1. In PairedX, choose **File → Save** (⌘S), or **File → Save As…** (⇧⌘S) to keep an annotated copy.
2. Open that saved PDF in Preview and choose **View → Highlights and Notes**. Select an entry in the sidebar to jump to its page. A PDF can open on its title page with thumbnails or the table of contents showing.
3. For a figure discussion, click the sticky note beside its rectangle. If the PDF was saved by an older Mac build, use **Save As…** in the current app to add the figure sticky to a new copy.

The PDF carries the plain-text comments that other readers can display. Reopen it in PairedX for the captured images and formatted threads. **File → Share as HTML…** creates a read-only browser copy. [Mac guide](desktop/macos/README.md) · [Apple’s Preview guide](https://support.apple.com/guide/preview/add-notes-and-speech-bubbles-to-a-pdf-prvw7450efd7/mac)

### Move notes between the website and the Mac

The PDF carries the notes both ways:

- **Website to Mac:** choose **Save PDF with notes** in the website's sidebar, then open that PDF in the Mac app.
- **Mac to website:** open the PDF saved by the Mac app on the website. Its notes, figures and threads come with it, even after Preview has edited the file.

The Mac app also opens the website's `.annotated.html`, or a PDF together with its `.notes.json`. PairedX recognises a paper by its content, not its file name, so notes for the same paper are merged: replies from both sides are kept, and a note deleted on one side isn't deleted on the other. If the pages that hold your notes changed (removed, moved or cropped), the app asks before that version's pages and notes replace yours. Use **Share as HTML** to send a read-only copy to someone who doesn't use PairedX.

## Configure the AI

Open **Settings → AI & Tools**. Two providers, both OpenAI-compatible:

<div align="center"><img src="docs/screenshots/feat-settings-ai.framed.png" alt="Settings — two providers, recommended OpenRouter" width="410"></div>

- **OpenRouter** (recommended) — one key for hundreds of models; powers text, images, and the tool-using agent.
- **OpenAI-compatible API** — point it at any endpoint (OpenAI, Together, Groq, a local model…) with a base URL + key + text/image models.

> The public site runs on a **shared key with a small test quota** so you can try it instantly. For real use, paste your own key — it’s stored **only in your browser** and sent per-request as an override; it is **never saved on the server**.

Every prompt — including the 7 agent tool descriptions — is editable and exportable under **Settings → Templates**:

<div align="center"><img src="docs/screenshots/settings-templates.framed.png" alt="Settings — editable prompt templates" width="410"></div>

---

## Deploy your own (Vercel)

The site is static — a landing page (`index.html`), the app itself (`app.html`, served at `/app`), and two serverless functions in `api/`. No build step required.

1. **Fork** this repo (or “Use this template”).
2. Go to **[vercel.com/new](https://vercel.com/new)** → **Import** your fork.
3. Framework preset: **Other**. Leave Build Command empty and Output Directory as the repo root (there’s nothing to build).
4. Add **Environment Variables**:
   - `OPENROUTER_API_KEY` — your OpenRouter key (used as the default shared key).
   - `OPENAI_API_KEY` — *(optional)* used when the provider is “OpenAI-compatible” with the default OpenAI base URL.
5. **Deploy.** You’ll get a `*.vercel.app` URL.
6. *(Optional)* Add a custom domain (e.g. `pairedx.com`) in **Project → Settings → Domains**.

> Tip: keep the server key’s spending cap **low** — anyone using your public URL draws on it until they add their own key.

## Run locally

You need the [Vercel CLI](https://vercel.com/docs/cli) so the `api/` functions run alongside the static site:

```bash
npm i -g vercel
vercel dev          # serves index.html + /api on http://localhost:3000
```

Set your keys either via `vercel env` or a local `.env` (git-ignored):

```
OPENROUTER_API_KEY=sk-or-...
OPENAI_API_KEY=sk-...        # optional
```

You can also just open `index.html` directly to browse the reader UI, but the AI (`/api/*`) needs the serverless functions, i.e. `vercel dev` or a deploy.

## How it works (codebase)

```
index.html            # the landing page — self-contained: inlined fonts, CSS,
                       # SVG art, real screenshots, and the product reel video
app.html              # the app — a thin shell (~10 KB) that loads the files below
src/
  app.js              # the whole app — one vanilla-JS IIFE
  styles.css          # styles
vendor/
  pdf.min.js          # PDF.js library
  pdf.worker.b64.js   # PDF.js worker (base64 → turned into a blob at runtime)
assets/
  sample-pdf.js       # the bundled sample paper (base64)
  sample-notes.js     # the bundled sample notes
desktop/macos/        # Electron app, native PDF saving, Mac packaging and tests
api/
  ai.js               # serverless proxy: text/vision + one tool-calling agent step
  ai-image.js         # serverless proxy: image generation
vercel.json           # routing: /app → /app.html
make_sample_pdf.py    # generates the sample paper
```

- **Frontend:** vanilla JS + [PDF.js](https://mozilla.github.io/pdf.js/), no framework. State (notes, settings) persists in `localStorage`; large images offload to IndexedDB. Math via MathJax (loaded on demand).
- **AI proxy:** `api/ai.js` and `api/ai-image.js` are Vercel Node functions (no npm deps, global `fetch`). They call OpenRouter or any OpenAI-compatible endpoint, using the server env key by default or a per-request BYO key. Keys are never returned to the browser.
- **The agent:** for OpenRouter/OpenAI-compatible providers, questions run a short ReAct loop — the model can call `read_page`, `search_document`, `document_outline`, `read_full_document`, `create_visual`, and `web_search` before answering.

## Privacy & keys

- **Your library stays local.** The web reader stores papers and notes in your browser and any notes folder you choose. The Mac app keeps a local working copy and writes annotations into the PDF when you save.
- **Notes stay local until you ask the AI.** Plain notes never leave your device, even ones phrased as questions. Only **Ask AI**, the document question box, a screenshot capture, or an `@ai` mention sends your question *plus the passage or figure you selected* to your model provider. For a harder question the agent may also send text from other pages. The website uses its `/api` proxy, which doesn't store requests. The Mac app connects directly to your provider with your own key. The provider processes requests under its own policy — on OpenRouter you can tighten data retention in your account settings.
- **Web search is off by default.** Turn on **Settings → AI & Tools → Allow external web search** to let the model search the web while it answers.
- **Personal keys** stay in browser storage on the web and are sent per request as an override. On Mac, they stay in a file only your account can read. The app doesn't use the Keychain: it isn't signed with an Apple Developer ID, so macOS would ask for your login password after every update. Exported PDFs and shared HTML omit provider keys.
- **Website analytics** use cookieless Vercel Web Analytics. The Mac reader runs offline until you request AI or check GitHub for updates.

## Security

PairedX is local-first and single-user — there's no account system, no server-side database, and no user data sitting on a server to breach. The three places that handle untrusted input are hardened:

- **The AI proxy can't be turned into an SSRF vector or leak the server key.** The serverless functions in `api/` only call **OpenRouter** or an **allowlist of known OpenAI-compatible providers** (OpenAI, Groq, Together, Mistral, DeepInfra, Fireworks, Perplexity, xAI, DeepSeek, Google Gemini). Unknown providers are rejected, and the "OpenAI-compatible" option is bring-your-own-key — the shared demo key is never paired with a caller-supplied URL — so the proxy can't be pointed at an internal/private host or made to forward the server's key. Outbound calls are HTTPS-only, don't follow redirects, and time out. Self-hosters can allow any endpoint — including a local model — with `ALLOW_PRIVATE_ENDPOINTS=1`.
- **Shared files are sanitized on import.** A `.notes.json`, a shared `.annotated.html` or a PDF saved by the Mac app can come from anyone, so every imported note is validated before it renders: ids are constrained to a safe character set (they end up in HTML attributes and CSS selectors), and images may only be `data:` rasters (PNG/JPEG/WebP/GIF — never SVG) or `https:` URLs — nothing else reaches an `<img src>`. All note text is HTML-escaped at render. Together this stops a malicious shared file from executing script in your browser or reading your saved key.
- **A PDF can't run code in the page.** PDF.js renders with `isEvalSupported: false`, which closes the font flaw in PDF.js 3.x ([CVE-2024-4367](https://nvd.nist.gov/vuln/detail/CVE-2024-4367)). As a second layer, `vercel.json` serves the app with a Content-Security-Policy that blocks `eval` and only loads scripts from the site itself plus the MathJax and OCR CDNs. If you host the static files elsewhere, copy that header to your server.
- **Web API keys** are kept in the browser’s `localStorage` and sent per request as an override. The proxy does not persist keys, and exports omit them.

**Reporting a vulnerability.** Please report suspected security issues privately — use **Report a vulnerability** under the repository's *Security* tab — rather than opening a public issue.

## License

[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).

PairedX.com is free software — you can use, study, share, and modify it under the terms of the AGPL-3.0. Note the network clause (section 13): if you run a modified version as a network service, you must make the corresponding source available to its users. Copyright (C) 2026 PairedX.com.

**Bundled sample.** The sample paper that loads on first run is *“BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding”* by Jacob Devlin, Ming-Wei Chang, Kenton Lee, and Kristina Toutanova (NAACL-HLT 2019), used unmodified under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source: [aclanthology.org/N19-1423](https://aclanthology.org/N19-1423/). See [`NOTICE`](NOTICE). The AGPL applies to PairedX's code, not to the sample paper.
