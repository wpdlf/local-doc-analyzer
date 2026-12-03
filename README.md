🌐 [한국어](README.ko.md) | **English**

<div align="center">

<img src="resources/icon.png" width="88" alt="">

# Local Doc Analyzer

**Summarize and question your documents with an AI that runs on your own PC — nothing is uploaded.**

PDF · Word · PowerPoint · Hangul (HWP / HWPX)

[![Latest release](https://img.shields.io/github/v/release/wpdlf/local-doc-analyzer?label=release)](https://github.com/wpdlf/local-doc-analyzer/releases/latest)
[![Tests](https://img.shields.io/github/actions/workflow/status/wpdlf/local-doc-analyzer/test.yml?branch=main&label=tests)](https://github.com/wpdlf/local-doc-analyzer/actions/workflows/test.yml)
[![License](https://img.shields.io/github/license/wpdlf/local-doc-analyzer)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2B-0078D4)

**[⬇ Download for Windows](https://github.com/wpdlf/local-doc-analyzer/releases/latest)** · [Install guide](#download--install)

<img src="docs/images/screenshot-en.png" width="900" alt="The app showing a summary with page citations, a question answered below it, and the cited source page open on the right">

</div>

Most AI summarizers make you upload the file. This app runs the model on your own machine (through [Ollama](https://ollama.com)), so exam papers, internal documents, and paper drafts stay where they are. Cloud models (Claude, OpenAI, Gemini) are used only if you choose them.

- **Your documents never leave your PC** — the default setup is fully local and keeps working offline once the model is downloaded. From then on, the only connection the app makes on its own is a startup update check on GitHub, which you can [turn off](#automatic-updates). No account, no API key
- **Every claim can be checked** — summaries and answers carry `[p.12]` citations; click one and the source opens at that page, so you can verify instead of trusting
- **Reads Korean office documents** — Hangul (한글) files, both HWP 5.x and HWPX, alongside PDF, Word, and PowerPoint, with tables kept as tables
- **Reads what isn't text** — charts, diagrams, and scanned pages are read by the same local model (image analysis and OCR); there is no separate Vision model to install
- **Ask across documents** — RAG-based Q&A whose answers are checked against the source, multi-document tabs, saved collections, and search across everything you have analyzed

<div align="center">

<img src="docs/images/demo-en.gif" width="900" alt="Demo: opening a PDF, summarizing it, clicking a citation to open the source page, and asking a question">

<sub>A real run with the default local model (gemma4:e2b) on a fictional sample report. The waiting is sped up — on a PC with a GPU the summary took about 20 seconds.</sub>

</div>

Also included: a summary mind map, formulas typeset as formulas, custom summary templates, Markdown/PDF export, and a Korean/English UI — see [Key Features](#key-features).

If the app is useful to you, please give it a ⭐ — it helps other people find it on GitHub.

**Contents** — [Download & Install](#download--install) · [How to Use](#how-to-use) · [AI Providers](#ai-provider-selection) · [Images and Scans](#document-image-analysis) · [Key Features](#key-features) · [Troubleshooting](#troubleshooting) · for developers: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)

---

## Download & Install

**[Download the latest version](https://github.com/wpdlf/local-doc-analyzer/releases/latest)** — `Local-Doc-Analyzer-Setup-x.x.x.exe`, for Windows 10 or later. Only Windows builds are published.

1. Download the Windows installer from the link above
2. Run the downloaded file to install
3. Launch the app from the desktop shortcut or Start menu
4. On first run, the AI engine (Ollama), the base AI model (gemma4:e2b), and the RAG embedding model (nomic-embed-text) are installed automatically (~4.9GB, several minutes) — just follow the prompts
5. The setup screen also offers **Also install the Korean-specialized model (exaone3.5, ~4.8GB)**. The base model handles Korean too, so this is optional. You can add it later in Settings → Model Management

<a id="smartscreen"></a>
> **Windows SmartScreen notice**: The installer is not code-signed, so the first install may show a **"Windows protected your PC"** / **"Unknown publisher"** warning. This is expected — proceed via **More info → Run anyway**. You can check that the installer is genuine with the [integrity verification](#installer-integrity-verification) below.

<a id="upgrading"></a>
<details>
<summary><b>Upgrading from an older version</b></summary>

- **From v1.12 or earlier** — the default local model changed from gemma3 to gemma4:e2b in v1.13.0. An existing install keeps gemma3 and is not made to download the new model (4.6GB). To switch, install `gemma4:e2b` under Settings → Model Management and select it. gemma4 needs Ollama 0.30.9 or newer — if yours is older, the download error says so, and updating Ollama from [ollama.com](https://ollama.com) fixes it. On six real documents, gemma4:e2b summarized in less than half the time of gemma3 (408 s against 871 s) and repeated no lines, where gemma3 repeated 40
- **PDF API usage went up after v1.13.0** — earlier versions extracted no pictures from PDFs, so image analysis did nothing for them. It now works, and with Claude, OpenAI, or Gemini each picture is a billed Vision request (up to 50 per document); scanned pages of up to 4 megapixels are also described as images, in addition to OCR. Turn off **Image Analysis** in Settings if you don't want this
- **From "PDF 자료 분석기" (v1.7.x or earlier)** — the app's identifier changed with the rename, so the new version installs **alongside** the old one. From v1.8.1 on, sessions, settings, collections and saved API keys are **copied over on first launch** from `%APPDATA%\summary-lecture-material` (the old folder is left untouched). The copy is skipped if you had already entered keys or changed settings in the new app; in that case quit the app and copy the old folder's contents into `%APPDATA%\local-doc-analyzer` yourself. Once the new app looks right, uninstall the old entry
- **From v0.31.29 or earlier** — automatic updates arrived in v0.31.30, so install the latest version manually once
- **Verifying an installer from before v1.8.0** — those were named `Local-PDF-Analyzer-Setup-x.x.x.exe`; use that name in the commands below

</details>

### Automatic updates

Once installed, the app checks GitHub Releases for a new version on startup and shows a notice on the main screen.

- **Checking is automatic, downloading is not** — the ~100MB download starts only after you press **Download**. The notice shows the progress, and offers **Retry** if something fails
- **Install when you choose** — **Restart and install** appears when the download is done. Work in progress is saved before the app closes, and installing waits while a summary or indexing is running
- Turn the startup check off under **Settings → App Updates**; the **Check now** button there always works
- Only the installed Windows app updates itself — running from source (`npm run dev`) does not

### Installer integrity verification

Each release ships the installer's **SHA-256 hash** (`SHA256SUMS-windows.txt`) and a **Sigstore build provenance attestation** issued by GitHub Actions.

```bash
# Windows (PowerShell) — compare the hash
Get-FileHash -Algorithm SHA256 .\Local-Doc-Analyzer-Setup-x.x.x.exe

# Verify the Sigstore attestation via GitHub CLI (optional)
gh attestation verify ./Local-Doc-Analyzer-Setup-x.x.x.exe --repo wpdlf/local-doc-analyzer
```

## How to Use

### 1. Open a Document
- **Drag & drop** a PDF, Word (.docx), PowerPoint (.pptx), or Hangul (한글, .hwpx or .hwp) file onto the window, click **Select File**, or press **Ctrl+O**
- **Recent Documents** at the bottom of the upload screen reopens a document with its summary, Q&A, and search index restored
- **Search across saved documents** — the search bar on the upload screen finds a keyword in every saved document's text, summaries, and filenames; click a result to open it
- **Tabs** — opening another document adds a tab; each tab keeps its own summary and Q&A. Use `＋` to add a document

### 2. Choose a Summary Type

| Type | Description |
|------|-------------|
| **Full Summary** | Summarizes the entire document in one pass |
| **Chapter Summary** | Splits the document into chapters/sections and summarizes each |
| **Keyword Extraction** | Extracts key terms with explanations in a table |
| **Custom Templates** | Your own summary prompts, defined in **Settings**. Each runs as a **single pass** (fast) or **chunk & integrate** (covers long files), with page citations kept |

### 3. View & Save Results
- The summary streams to the screen as it is written
- **Text / Mind map** toggle in the summary header — the mind map turns the summary's structure into a collapsible tree, with a `[p.N]` badge on each node that jumps to the source page
- **Formulas are typeset** as mathematical notation rather than raw LaTeX. A formula that arrives malformed is shown as its original text, and the rest of the summary keeps its formatting
- **Export `.md`**, **Export PDF** (with headings, tables and citations), or **Copy**
- Closing the summary only collapses it — **View summary / Continue Q&A** reopens it with the Q&A thread intact

### 4. Q&A Chat (RAG Semantic Search)
- A **RAG search index** is built automatically when a document opens (progress in the header, then a **RAG** badge)
- Ask a question and the AI answers from the most relevant parts of the document, keeping up to 10 turns of conversation
- Without an embedding model, Q&A uses keyword search instead (same feature, lower accuracy)
- **Answer verification** — each sentence of an answer is checked against the document; if too many lack support, the answer is refined once more (can be turned off in Settings)
- **Ask across documents** — with two or more documents open, turn on **"Ask across documents"** and pick documents with the checkboxes. Answers cite the source document (e.g. `[Service Discovery.pdf p.5]`), and clicking a citation switches to that document's page. **Unified summary** and **Compare** combine the selected documents, and **Save collection** keeps the set to reopen later from the upload screen
- Drag the divider between the summary and the chat (or Tab to it and use `↑`/`↓`) to resize them; the split is remembered
- `Enter`: send / `Shift+Enter`: new line

### 5. Page Citations + Document Viewer
- Key facts in summaries and answers carry **`[p.12]`-style page citations**
- **Click** a citation to open the **document viewer** on the right at that place — the rendered page for PDFs, or the matching section of the text for Word, PowerPoint and Hangul documents — so you can check the AI against the source
- **Outline (PDF only)** — if the PDF has a table of contents, the ☰ button in the viewer lists it; click a heading to jump there
- **Zoom** — `−` / `+` in the viewer header, `Ctrl`+mouse wheel, or `Ctrl`+`=` / `Ctrl`+`-` / `Ctrl`+`0`; 50–300%, and the level is remembered. Click the percentage to return to fit-to-width
- Drag the center divider (or Tab to it and use `←`/`→`) to change the split; close the viewer with `ESC` or ✕

## AI Provider Selection

The app uses local AI (Ollama) by default; switch to a paid AI when you need higher-quality summaries.

| Provider | Strengths | Cost |
|----------|-----------|------|
| **Ollama (default)** | Offline use, privacy for personal documents | Free |
| **Claude API** | High summary quality, strong with long documents | Paid (per token) |
| **OpenAI API** | GPT-4o based, general-purpose summarization | Paid (per token) |
| **Google Gemini API** | Summaries · Vision · embeddings with a single key | Free tier available (paid beyond limits) |

To use an external AI:
1. Settings (⚙️) → select Claude, OpenAI, or Gemini under AI Provider
2. Enter your API key and **Save** (keys are encrypted and stored locally)
3. Choose a model and **Save Settings**

### Q&A Embedding Models (RAG)

| Provider | Embedding model | Dimensions | Notes |
|----------|----------------|------------|-------|
| **Ollama** | nomic-embed-text (274MB) | 768 | Runs locally, installed automatically during first-run setup |
| **OpenAI** | text-embedding-3-small | 1536 | Used automatically with your API key, no extra install |
| **Gemini** | gemini-embedding-2 | — | Used automatically with your API key, no extra install |
| **Claude** | Ollama fallback | — | No native embedding API; tries the Ollama model → falls back to keyword search |

> Q&A still works without an embedding model via keyword search. RAG is an optional accuracy booster.

## Document Image Analysis

Charts, diagrams, tables, and photos in PDF, Word, PowerPoint, and Hangul documents are read by a Vision model and folded into the summary.

- On by default; turn it off in Settings
- Up to 50 pictures per document. With Claude, OpenAI, or Gemini each one is a separate, billed Vision request

| Provider | Vision model | Notes |
|----------|--------------|-------|
| **Ollama** | gemma4 (the default model), or a dedicated Vision model: llava, llama3.2-vision, bakllava, moondream | Runs locally. gemma4 is used when it is the model you selected; with any other model selected, an installed dedicated Vision model is used |
| **Claude** | claude-sonnet-4 | API costs apply |
| **OpenAI** | gpt-4o | API costs apply |
| **Gemini** | your selected Gemini model (all multimodal) | Free tier available |

> With another local model selected (gemma3, qwen3.5, exaone3.5, …) and no dedicated Vision model installed, images are skipped and a notice says so. gemma3 and qwen3.5 are deliberately not used for images even though Ollama lists them as vision models — in our tests gemma3 invented what a chart was about, and qwen3.5 invented a value in one.

## Scanned PDF OCR

For scanned PDFs whose text cannot be extracted, a Vision model reads each page.

- Starts automatically when text extraction fails (toggle in Settings), with a progress bar and a cancel button; such documents show an `OCR` badge
- Pages with no text, and pages where OCR failed, are listed. If too many pages fail, the result is discarded rather than saved as complete

| Provider | Korean accuracy | Notes |
|----------|-----------------|-------|
| **Ollama (gemma4:e2b, default)** | 97–99% on printed test pages¹ | Free, runs locally. Roughly 1–3 s per page on a desktop GPU, about 30 s per page on a desktop CPU alone |
| **Claude · OpenAI · Gemini** | not measured | API costs apply per page (Gemini has a free tier) |
| **Ollama (llava)** | not measured | Free; an older Vision model — prefer gemma4:e2b for Korean |

> ¹ Measured for this project on five synthetic printed pages (Korean body text, small print, a lightly degraded page, English, a table), two runs each: 0.6–2.5% of Korean characters were misread and every number came out right. A misread swaps a word for a similar one, so the text is close but not exact. Real scans (skew, stains, handwriting) were not measured.

## Key Features

**Documents**
- **Word** — headings come from the document's own styles (including the localized heading styles Korean Word uses), tables keep merged cells in their columns, and the author's page and section breaks decide where a "page" ends
- **PowerPoint** — read slide by slide; each slide title becomes a heading and speaker notes are included
- **Hangul (HWPX and HWP 5.x)** — body text, tables with merged cells, text boxes, page breaks, pictures, equations (as their original equation script, e.g. `[수식: {a} over {b}]`), and outline headings that split the document into chapters
- **Known limits** — text that exists only in a PowerPoint layout or master is not read; EMF/WMF and TIFF pictures are skipped (animated GIFs are read by their first frame); HWPX footnotes, endnotes, headers and footers are left out; HWP 3.x and older, distribution documents (배포용 문서) and password-protected files are not opened. HWP equations, outline headings and distribution documents have been checked with constructed test files only

**Summaries**
- Korean-aware chunk sizing for every format, and summaries without greetings or commentary (prompt rules plus a filter)
- Long documents are split, processed in batches, and merged into one summary (up to 500 pages)
- No time spent on hidden "thinking" — gemma4 and qwen3.5 think before answering by default on Ollama, and the app never shows that text, so it is turned off for those two. On real documents, summaries went from 723 s to 408 s with gemma4:e2b and from 1,972 s to 695 s with qwen3.5:4b, and neither setting produced a number that was not in the source

**Everyday use**
- Every long-running task can be cancelled, including Ollama setup; dropping another file while one is being read switches to it
- Sessions are saved and restored automatically (up to 30 sessions / 200MB, oldest removed first; turn off or clear in Settings)
- An interrupted summary can be kept with **Save partial** — only when you ask, and marked as incomplete
- One broken page does not stop the rest of the document; an unexpected screen error offers **Try again** instead of a restart
- Dark mode, Korean/English UI (detected from your OS on first run), screen-reader and keyboard support

**Security and quality**
- API keys are encrypted in the OS keychain and decrypted only in the main process
- Unit and end-to-end tests run in CI on every change; installers ship with SHA-256 hashes and a Sigstore attestation — see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)

## System Requirements

- **Windows 10 or later**
- About 5GB of free disk space for the default AI models when using Ollama (about 10GB with the Korean-specialized model)
- A GPU is optional, but without one local summaries — and especially scanned-PDF OCR (about 30 s per page) — are much slower
- An internet connection for first-time setup and for cloud providers
- Documents up to 100MB and 500 pages

## Troubleshooting

| Symptom | Solution |
|---------|----------|
| Ollama installation fails | Install it from [ollama.com](https://ollama.com), or use the wizard's "Cancel and use another provider" button to switch to Claude, OpenAI, or Gemini |
| The Summarize button is greyed out | Ollama isn't running or has no installed model — use the **Open settings** link next to the button, or switch to a cloud provider |
| Summaries are poor or slow | Check the model under Settings → Model Management: the default is gemma4:e2b, and an install from before v1.13.0 may still be on gemma3 (see [Upgrading](#upgrading)). For speed, try a lighter model (e.g. phi3) or a smaller chunk size; for Korean, the Korean-specialized exaone3.5 or a cloud provider |
| The summary ends mid-sentence | The model hit its output limit; a note is added at the end, so a cut-off summary is never saved as complete. Reduce the chunk size in Settings, or use a model with a larger output budget |
| Summarization fails because the model is missing or memory is short | Install the model again (`ollama pull <model>`) or pick another under Settings → Model Management; for memory, choose a smaller model or close other applications |
| A model download fails | The error includes Ollama's reason. gemma4 needs Ollama 0.30.9 or newer — if Ollama is too old, update it from [ollama.com](https://ollama.com). Also check disk space (about 5GB) and the network; a download is given up to 45 minutes |
| No text comes out, or some pages are missing | Turn on "Scanned PDF OCR" in Settings and reopen the document — a scan whose cover page has a text layer otherwise leaves the rest blank. OCR needs a Vision-capable model (gemma4, llava, Claude, GPT-4o, Gemini) |
| OCR is inaccurate or slow | With Ollama, use gemma4:e2b rather than llava. For difficult scans or for speed, switch to Claude, OpenAI, or Gemini. Without a GPU, local OCR takes about 30 s per page; **■ Cancel** stops it |
| The document has more than 500 pages | Split it and open the parts |
| Image analysis is skipped | With Ollama, pictures are read by gemma4 when it is the selected model, or by an installed Vision model such as llava — switch to gemma4:e2b or install llava in Settings |
| Image analysis reports a failure | The Vision response was empty or blocked by the provider's safety filter. Try another Vision model, or turn off image analysis in Settings |
| The mind map is empty | The mind map needs structure in the summary — headings, bold sub-headings, or plain section names followed by a list. A summary written only as paragraphs has none: summarize again, or use a model that structures its output |
| API key errors | Check the key format in Settings (Claude `sk-ant-...`, OpenAI `sk-...`, Gemini `AIza...`), and save the key before selecting the provider |
| Settings shows "Cannot verify key" | The key file could not be read at that moment — usually antivirus or a search indexer holding it briefly. The key is not lost; reopen Settings in a moment |
| Gemini says the response was blocked, or the rate limit was exceeded | Blocked: the safety filter or the output budget — try another model (e.g. gemini-2.5-pro) or split the document. Rate limit: the free tier allows few requests per minute; the app slows down and retries twice, so retry later or turn off image analysis for picture-heavy documents |
| Q&A can't answer, or there is no RAG badge | Install the embedding model with `ollama pull nomic-embed-text` (first-run setup normally does this). In keyword mode, use specific terms in your question |
| The search index doesn't match the embedding model, or semantic search skipped some documents | The index was built with another embedding model, or is damaged or missing. Reopen the document to rebuild it |
| The Ollama address is rejected | Enter a full URL including the scheme, e.g. `http://localhost:11434` |
| Answers seem to generate twice | Answer verification refines a weakly supported answer with one extra call; turn off "Answer verification" in Settings |
| A formula looks wrong, or is cut off in an exported PDF | The AI copies formulas from the extracted text and can get one wrong — compare with the page through its `[p.N]` citation; a stronger model does better. Red fragments could not be read as mathematics. A formula wider than the page loses its right edge on paper; view it on screen instead |
| The viewer is missing for a recent document | The original file was moved or deleted; open it again to bring back the viewer (the summary and Q&A are restored either way) |
| Saved sessions take too much disk | At most 30 sessions / 200MB are kept; check usage or **Clear all** under Settings → Session Data |
| A screen error stops the app | Press **Try again** on the error screen — no restart needed |
| The update check fails or finds nothing | Press **Check now** under Settings → App Updates. A network error suggests a firewall or proxy blocking `github.com`; otherwise install the latest version from the releases page |

> Problems fixed in earlier versions are described in the [release notes](https://github.com/wpdlf/local-doc-analyzer/releases) and in [docs/HISTORY.md](docs/HISTORY.md) (Korean).

## For Developers

Building from source needs Node.js 22.13 or newer (below 25).

```bash
npm install
npm run dev        # run in development mode
npm test           # unit tests
npm run package    # build the Windows installer
```

Tech stack, architecture, data flow, security design, and how the app is tested: **[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)**.

## License

MIT License. See [LICENSE](LICENSE) for details.
