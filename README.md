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

- **Nothing leaves your PC** — the default setup is fully local and keeps working offline once the model is downloaded. No account, no API key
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

This document has two parts — **[User Guide](#user-guide)** (install · usage · troubleshooting) | **[Developer Guide](#developer-guide)** (tech stack · architecture · security design)

---

# User Guide

## Download & Install

> **[Download the latest version](https://github.com/wpdlf/local-doc-analyzer/releases/latest)**

| Platform | File |
|---|---|
| **Windows** | `Local-Doc-Analyzer-Setup-x.x.x.exe` |
| **macOS** | _temporarily unavailable_ (will return once code signing/notarization credentials are in place — in the meantime, build from source with `npm run package`) |

> **Note**: Releases before v1.8.0 shipped the installer as `Local-PDF-Analyzer-Setup-x.x.x.exe` (pre-rename name). If you're verifying an older download, use that filename instead.

> **Upgrading from "PDF 자료 분석기" (v1.7.x or earlier)**: the app's identifier changed with the rename, so the new version installs **alongside** the old one rather than replacing it. From v1.8.1 on, your sessions, settings, collections and saved API keys are **copied over automatically on first launch** (the old data folder is left untouched). Once the new app looks right, uninstall the old "PDF 자료 분석기" entry.

1. Download the Windows installer from the link above
2. Run the downloaded file to install
3. Launch the app from the desktop shortcut or Start menu
4. On first run, the AI engine (Ollama), the base AI model (gemma4:e2b), and the RAG embedding model (nomic-embed-text) are installed automatically (~4.9GB) — just follow the prompts
5. The setup screen also offers **Also install the Korean-specialized model (exaone3.5, ~4.8GB)**. The base model handles Korean too, so this is optional. You can add it later in Settings → Model Management

<a id="smartscreen"></a>
> **Windows SmartScreen notice**: Because an EV code-signing certificate is not yet in use, the first install may show a **"Windows protected your PC"** / **"Unknown publisher"** SmartScreen warning. This is expected — proceed via **More info → Run anyway**. You can verify the installer's authenticity with the [integrity verification](#installer-integrity-verification) below.

> **Note**: Downloading the AI models requires about 4.9GB of disk space for the default setup (~9.7GB with the Korean-specialized model) and several minutes.

> **Upgrading from v1.12 or earlier**: the default local model changed from gemma3 to gemma4:e2b in v1.13.0. An existing install keeps using gemma3 and does not download the new model. To switch, install `gemma4:e2b` under Settings → Model Management and select it. gemma4 needs Ollama 0.30.9 or newer — if your Ollama is older, the download error shows that reason, and updating Ollama from [ollama.com](https://ollama.com) fixes it.

### Automatic updates

Once installed, the app checks GitHub Releases for a new version on startup and tells you on the main screen — no need to revisit this page for every release, and no need to go looking in Settings.

- **Check is automatic, download is not** — a notice says a new version exists and offers **Download**; the transfer (~100MB) starts only after you press it, so metered or tethered connections are never used without consent
- **You can follow the whole thing from the main screen** — the notice shows *available* → *downloading %* → *ready to install*, and if something fails it says so with a **Retry** button rather than disappearing. Dismissing a notice keeps it quiet, but you are still told once the update is downloaded and ready
- **Install on your terms** — when the download finishes, the notice offers **Restart and install**. Summaries, Q&A, and search indexes in progress are flushed to disk before the app closes; installing is blocked while a summary or indexing is running (downloading is not, since it happens in the background)
- Turn the startup check off under **Settings → App Updates**; the **Check now** button there always works regardless
- Only the installed Windows app self-updates — running from source (`npm run dev`) shows the section as unavailable

### Installer integrity verification

Each release ships with the installer's **SHA-256 hash** (`SHA256SUMS-windows.txt`) as a release asset, and a **Sigstore build provenance attestation** issued by GitHub Actions lets you verify the build origin.

```bash
# Windows (PowerShell) — compare the hash
Get-FileHash -Algorithm SHA256 .\Local-Doc-Analyzer-Setup-x.x.x.exe

# Verify the Sigstore attestation via GitHub CLI (optional)
gh attestation verify ./Local-Doc-Analyzer-Setup-x.x.x.exe --repo wpdlf/local-doc-analyzer
```

> For a release before v1.8.0, substitute `Local-PDF-Analyzer-Setup-x.x.x.exe` in the commands above.

## How to Use

### 1. Upload a Document
- **Drag & drop** a PDF, Word (.docx), PowerPoint (.pptx), or Hangul (한글, .hwpx or .hwp) file onto the app window, click **Select File**, or press **Ctrl+O**
- Previously analyzed documents appear in the **Recent Documents** list at the bottom of the upload screen; reopening the same document **automatically restores** its summary, Q&A, and search index
- **Search across saved documents** — the search bar on the upload screen finds a keyword across every saved session (page text, summaries, filenames); results show matching pages with highlighted snippets — click one to open
- **Multiple documents as tabs** — opening another document adds a tab at the top; click tabs to move between documents and continue each one's summary and Q&A (auto-saved and restored on switch). Use the `＋` button to add a document

### 2. Choose a Summary Type

| Type | Description |
|------|-------------|
| **Full Summary** | Summarizes the entire document in one pass |
| **Chapter Summary** | Splits the document into chapters/sections and summarizes each |
| **Keyword Extraction** | Extracts key terms with explanations in a table |
| **Custom Templates** | Define your own summary prompts in **Settings**; they appear here alongside the built-in types. Each template runs as a **single pass** (fast) or **chunk & integrate** across the whole document (covers long files), with page citations preserved |

### 3. View & Save Results
- The summary streams to the screen in real time
- Switch between **Text** and **Mind map** with the toggle in the summary header — the mind-map turns the summary's headings into a collapsible tree you can navigate, with a `[p.N]` badge on each node to jump to the source page. A short summary with no headings is mapped from its bold sub-headings instead, and one with no bold text either from its plain section names (`Key concepts:`) and `Label: …` list items
- **Formulas are typeset** — the summary prompts ask the AI to carry important formulas over from the source, and those come back as mathematical notation rather than raw LaTeX. If one arrives malformed, only that fragment is marked in its original text; the rest of the summary keeps its formatting. Summaries saved before this existed are typeset too, the next time you open them
- Save with **Export `.md`** or **Export PDF** (a formatted PDF with headings/tables/citations), or copy to clipboard with **Copy**
- Closing the summary is non-destructive — it collapses to the document screen, and **View summary / Continue Q&A** reopens it with the Q&A thread intact

### 4. Q&A Chat (RAG Semantic Search)
- A **RAG vector index** is built automatically when a document loads (progress in the header → **RAG** badge when ready). If the index no longer matches the embedding model in use — after installing or removing an Ollama embedding model while the app is open — the header reports it instead of quietly falling back to keyword search behind a green badge
- Ask a question and the AI answers using the most relevant parts of the document found via embedding similarity (up to 10 turns of conversation context)
- Without an embedding model, Q&A falls back to keyword search automatically (same feature, lower accuracy)
- **Automatic answer verification** — each sentence of the answer is checked against the document embeddings; if too many sentences lack grounding, the answer is automatically refined once more (can be disabled in Settings)
- **Cross-document Q&A (collection mode)** — with two or more documents open, toggle **"Ask across documents"** to search several documents at once. Pick members with checkboxes; the question is searched across each selected document's index and merged **without re-embedding**. Answers cite the source document (e.g. `[Service Discovery.pdf p.5]`); click a citation to switch to that document and jump to the page. Documents indexed with a different embedding model are automatically excluded with a reason. A citation that cannot be resolved to exactly one document (two open files sharing a filename) is shown as unavailable with the reason, instead of confidently jumping to the wrong one.
- **Cross-document summary / comparison** — in collection mode, the **Unified summary** and **Compare** buttons synthesize the selected documents. Each document's existing summary is reused, and any document not yet summarized is summarized on the fly and saved back to it (reused next time). The result appears in the Q&A thread, attributed by document.
- **Save & reopen collections** — **Save collection** stores the current document set with a name; on the upload screen, a **Saved collections** list lets you reopen the whole tab set at once (restored from sessions, no re-parsing).
- **Summary ↔ chat height** — drag the divider between the summary body and the Q&A chat, or use the keyboard (Tab focus then `↑`/`↓`, `Home`/`End`), to set the split between 20–80%; the ratio is saved across restarts. Collection-wide unified summaries and comparisons render into the chat, so widening it helps when the result is long
- `Enter`: send / `Shift+Enter`: new line

### 5. Page Citations + Document Viewer
- Every key fact in summaries and Q&A answers gets an automatic **`[p.12]`-style page citation**
- **Click** a citation to open the **document viewer panel** on the right at that exact location — a rendered page for PDFs, or a text panel scrolled to the matching section for Word/PowerPoint/Hangul documents — verify potential AI hallucinations with one click
- **Outline navigation (PDF only)** — when a PDF carries a built-in table of contents (bookmarks), a ☰ button in the viewer opens an outline sidebar; click any heading to jump to its page (re-clicking the current section re-scrolls to it)
- **Zoom** — `−` / `+` buttons in the viewer header (25% steps), `Ctrl`+mouse wheel (10% steps), or `Ctrl`+`=` / `Ctrl`+`-` / `Ctrl`+`0` while the viewer is open; 50–300%, click the percentage (or `Ctrl`+`0`) to return to fit-to-width (on very large pages such as engineering drawings the ceiling drops below 300% to protect memory, and the percentage shown is the scale actually rendered). The page you were reading stays in place when the scale changes, and the level is remembered across restarts — useful for small-print papers and scanned documents
- Drag the center divider (or use the keyboard: Tab focus then `←`/`→`, `Home`/`End`) to adjust the split between 20–80%; the ratio is saved across restarts
- Close the panel with `ESC` or the ✕ button

## AI Provider Selection

The app works with local AI (Ollama) by default; switch to a paid AI when you need higher-quality summaries.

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

Charts, diagrams, tables, and photos embedded in PDF, Word, PowerPoint, and Hangul (HWPX/HWP) documents are analyzed automatically by Vision AI and incorporated into the summary.

- Images are extracted from the document and semantically analyzed by a Vision model
- Analysis results are merged into the surrounding text, improving summary quality
- Image analysis can be toggled on/off in Settings (on by default)
- Up to 50 pictures per document are analyzed. With Claude, OpenAI, or Gemini each one is a separate, billed Vision request

| Provider | Vision model | Notes |
|----------|--------------|-------|
| **Ollama** | gemma4 (the default model), or a dedicated Vision model: llava, llama3.2-vision, bakllava, moondream | Runs locally. gemma4 is used when it is the model you selected; with any other model selected, an installed dedicated Vision model is used |
| **Claude** | claude-sonnet-4 | API costs apply |
| **OpenAI** | gpt-4o | API costs apply |
| **Gemini** | your selected Gemini model (all multimodal) | Free tier available |

> With Ollama, the default model (gemma4:e2b) reads images itself. If you selected a different local model (gemma3, qwen3.5, exaone3.5, …), either switch to gemma4:e2b or install a dedicated Vision model such as llava under Settings → Model Management; otherwise images are skipped and a notice says so. gemma3 and qwen3.5 are deliberately not used for images even though Ollama lists them as vision models — in our tests gemma3 invented what a chart was about, and qwen3.5 invented a value in one.

## Scanned PDF OCR

For image-based/scanned PDFs where text extraction fails, Vision AI recognizes the text page by page.

- OCR fallback kicks in automatically when text extraction fails (toggle in Settings)
- Batched parallel processing with a progress bar; cancel anytime
- Documents processed via OCR show an `OCR` badge
- Pages that yield no extractable text — and pages where OCR itself failed — are reported, so a mixed document (a scan whose cover page happens to carry a text layer) can't silently end up with blank pages in its summary, citations, and search
- If too many pages fail recognition, the result is discarded and the parse fails instead — so a run that died partway through is never saved as "complete", and never overwrites a copy of the same document that was recognized properly before

| Provider | OCR accuracy (Korean) | Notes |
|----------|----------------------|-------|
| **Claude** | 90–98% | Recognizes table/formula structure; API costs apply |
| **OpenAI (GPT-4o)** | 90–95% | Recognizes table/formula structure; API costs apply |
| **Gemini** | 90–97% | Recognizes table/formula structure; free tier available |
| **Ollama (gemma4:e2b, default)** | 97–99% on printed test pages¹ | Free, runs locally. Roughly 1–3 s per page on a desktop GPU, about 30 s per page on a desktop CPU alone |
| **Ollama (llava)** | 60–75% | Free; suited to simple English PDFs |

> Processing time and API cost grow with page count. For a 50-page scan: Claude ≈ $0.15–0.30, GPT-4o ≈ $0.25–0.50.

> ¹ Measured for this project on five synthetic printed pages (Korean body text, small print, a lightly degraded page, English, a table), two runs each: 0.6–2.5% of Korean characters were misread and every number came out right. A misread swaps a word for a similar one, so the text is close but not exact. Real scans (skew, stains, handwriting) were not measured, and the other rows were not measured in the same test, so the rows are not directly comparable.

## Key Features

**Analysis quality**
- Korean-optimized — improved Korean PDF text extraction, chunk sizing adapts to the Korean-text ratio across all supported formats
- Clean summaries — greetings, commentary, and conversational filler are removed via prompt constraints plus a post-processing filter
- Large document support — long documents are split, processed in parallel batches, and merged into a unified summary (up to 500 pages)
- Automatic answer verification — Q&A answers are checked sentence-by-sentence against document embeddings and refined when grounding is weak
- Word documents read the way the author wrote them — headings are recognized from the document's own styles (including the localized heading styles Korean Word uses), tables keep merged cells in their columns and are passed on as tables rather than run-on text, and the author's page and section breaks decide where a "page" ends
- PowerPoint and HWPX (한글) keep their own structure too — PowerPoint is read slide-by-slide (each slide title becomes a heading, speaker notes are included), and HWPX tables preserve merged cells and column layout as real tables rather than run-on text. Known limits: text that lives only in a PowerPoint slide layout or master (not the slide itself) isn't read; EMF/WMF and TIFF images aren't analyzed by Vision (they're simply skipped; animated GIFs are analyzed by their first frame); HWPX footnotes, endnotes, headers, and footers are excluded from the extracted text; HWPX equations are passed to the AI as their original equation script (e.g. `[수식: {a} over {b}]`) rather than converted to typeset math
- Hangul binary files (.hwp, HWP 5.x) are read like HWPX — body text, tables with merged cells, text boxes, page breaks, pictures, equations (as their original equation script), and outline headings, which split the document into chapters. Not opened: HWP 3.x and older (reported as unsupported rather than damaged), distribution documents (배포용 문서), and password-protected files. Equations, outline headings, and distribution documents have been verified with constructed test files only
- No time spent on hidden "thinking" — gemma4 and qwen3.5 think before answering by default on Ollama, and the app never shows that text, so it is turned off for those two. On real documents, summaries went from 723 s to 408 s with gemma4:e2b and from 1,972 s to 695 s with qwen3.5:4b, and neither setting produced a number that was not in the source

**Usability**
- Real-time streaming — summaries appear as they are generated, with auto-scroll (pauses when you scroll manually)
- Custom summary templates — define your own named prompts in Settings alongside the built-in types; choose per template whether to process the document in a single pass (fast) or chunk-and-integrate (covers long documents), with page citations preserved
- Every long-running task is cancellable — stop summarization/parsing/OCR, cancel Ollama setup midway and switch providers
- File swap during parsing — dropping another file cancels the previous job and switches immediately
- Export summaries — Markdown, formatted PDF (native, dependency-free), or clipboard; individual Q&A answers can be copied too
- Search across all saved documents — keyword search over page text, summaries, and filenames with highlighted snippets and one-click open
- Multi-document tabs — keep several documents open and switch between them; only the active document's heavy state stays in memory (instant restore on switch). Collection mode searches across the open documents in a single question, with source-attributed citations; save a set as a named collection and generate unified/comparison summaries across it
- PDF outline navigation — PDF documents with a built-in table of contents get a collapsible outline sidebar in the viewer for one-click jump to any section
- Viewer zoom — 50–300% via header buttons, `Ctrl`+wheel, or `Ctrl`+`=`/`-`/`0`; keeps your place while rescaling and remembers the level across restarts
- Summary mind-map — a Text/Mind-map toggle renders the summary's heading hierarchy as a collapsible tree (or, for short summaries that have no headings, its bold sub-headings — failing that, its plain section names and labels); each node carries its page citation as a `[p.N]` badge for one-click jump to the source page (keyboard- and screen-reader-friendly, no extra dependencies)
- Mathematical notation — formulas are typeset in summaries, Q&A answers, and exported PDFs via the browser engine's built-in mathematical layout, so no webfonts are downloaded and screen readers read an equation's structure rather than its source. Currency amounts such as `$100` are never mistaken for mathematics
- Dark mode, instant Korean/English switching — the UI language is auto-detected from your OS locale on first run, with a toggle on the setup screen; screen-reader and keyboard accessibility

**Reliability · Security**
- API keys encrypted in the OS keychain — decrypted only in the Main process, never exposed to the renderer
- Automatic session save & restore — restored by document content hash, LRU-pruned at 30 sessions/200MB (disable or clear in Settings)
- Per-page corruption resilience — one broken page doesn't stop the rest of the document
- Render error recovery — unexpected UI errors offer a "Try again" button, no restart needed
- Interrupted summaries can be kept — if the model goes away or the connection drops mid-generation, the text received so far can be saved with a "Save partial" action. It is never saved automatically: it is stored only when you ask, and marked as incomplete so it is never mistaken for a finished summary
- Self-updating — new versions are detected on startup and installed with one click; downloads never start without consent, and in-progress work is saved before the app restarts

**Quality assurance**
- 3612 unit tests + Playwright E2E + CI quality gates, plus a 4-agent parallel QA round on every release
- Build integrity — installer SHA-256 hashes + Sigstore attestation published automatically
- Detailed improvement/fix history: [docs/HISTORY.md](docs/HISTORY.md) (Korean)

## System Requirements

- **Windows 10 or later**, or **macOS 12 (Monterey) or later**
- At least 5GB free disk space (default AI models, when using Ollama — about 10GB with the Korean-specialized model)
- A GPU is not required, but without one local summaries and especially scanned-PDF OCR are much slower (OCR: about 30 s per page on a desktop CPU)
- Internet connection (first-time setup and paid API use)
- Document limits: max 100MB, max 500 pages (split larger documents)

## Troubleshooting

| Symptom | Solution |
|---------|----------|
| Ollama installation fails | Install manually from [ollama.com](https://ollama.com), or use the wizard's "Cancel and use another provider" button to switch to Claude/OpenAI/Gemini |
| The Summarize button is greyed out | Ollama isn't running or has no installed model — use the **Open settings** link next to the button to fix it, or switch to a cloud provider |
| Poor Korean summary quality | If you installed before v1.13.0 you are probably still on gemma3 — install and select gemma4:e2b (the current default) under Settings → Model Management. On six real documents it wrote no made-up acronym expansions and no repeated lines, where gemma3 repeated 40. The Korean-specialized model (exaone3.5, an optional install) and the cloud providers are further options |
| Summarization is slow | If you are still on gemma3 from an earlier install, switch to gemma4:e2b — it summarized the same six documents in less than half the time (408 s against 871 s). Otherwise switch to a lighter model (e.g. phi3) or reduce the chunk size in Settings |
| The summary ends mid-sentence | The model hit its output limit. A note is appended at the end of the summary when that happens, so a cut-off summary is never saved as if it were complete. Reduce the chunk size in Settings, or use a model with a larger output budget |
| Ollama summarization fails with an HTTP number | The real reason is now surfaced instead: a model that is configured but no longer installed (`ollama pull <model>`, or pick another under Settings → Model Management), or not enough memory to load it (choose a smaller model, or close other applications) |
| Text extraction fails | Make sure "Scanned PDF OCR" is enabled in Settings; a Vision model (gemma4, llava, Claude, GPT-4o, Gemini) is required |
| OCR results are inaccurate | With Ollama, use gemma4:e2b (the default) rather than a llava model — llava has low Korean accuracy. gemma4 still swaps the occasional word for a similar one, so for difficult scans switch to Claude, OpenAI, or Gemini |
| OCR takes too long | Use the "■ Cancel" button to stop; cloud providers offer faster throughput. Local OCR without a GPU takes about 30 s per page. If the Vision model stops responding altogether, the app gives up on its own rather than waiting out every remaining page |
| Document exceeds 500 pages | Split the document and upload again; the cap prevents resource exhaustion |
| Image analysis doesn't work | With Ollama, images are read by gemma4 when it is the selected model, or by an installed Vision model such as llava. With any other local model and no Vision model installed, the summary shows "Skipped image analysis and summarized text only" — switch the model to gemma4:e2b or install llava in Settings |
| Image analysis reports a failure instead of skipping | A Vision request that comes back empty, or that a provider's safety filter blocked, is now reported rather than dropped silently — previously those images vanished from the summary while you were still billed for them. Try another Vision model, or turn off image analysis in Settings |
| API usage on PDFs went up after updating to v1.13.0 | Earlier versions extracted no pictures from PDFs, so image analysis did nothing for them. It now works, and with Claude, OpenAI, or Gemini each picture is a billed Vision request (up to 50 per document). Scanned pages of up to 4 megapixels are also described as images, in addition to OCR. Turn off **Image Analysis** in Settings if you don't want this |
| I updated but the app still uses gemma3 | That is intended: an existing install keeps its model and is not made to download the new default (4.6GB). To switch, install `gemma4:e2b` under Settings → Model Management and select it |
| A model download fails | The error now includes the reason Ollama gave. gemma4 needs Ollama 0.30.9 or newer — if the reason says your Ollama is too old, update it from [ollama.com](https://ollama.com) and retry. Also check disk space (about 5GB for the default setup) and the network; a single model download is given up to 45 minutes |
| The mind map is empty | The mind map is built from the summary's headings; when there are fewer than two, from its bold sub-headings; and when there is no bold structure either, from plain section names (`Key concepts:` followed by a list) and `Label: …` list items. A summary written only as paragraphs or as a flat list of sentences has none of these — summarize again, or use a model that structures its output. Up to v1.13.1 the plain form was not read, so English summaries from gemma4:e2b — which writes its section names without bold or `#` — gave an empty or one-item map; update to a later version. gemma3 structured its output about half the time |
| API key error | Verify the key format in Settings. Claude: `sk-ant-...`, OpenAI: `sk-...`, Gemini: `AIza...` |
| Claude/OpenAI/Gemini unavailable | Save the API key first, then select the provider |
| Settings shows "Cannot verify key" | The key file could not be read at that moment — usually antivirus or a search indexer holding it briefly. The key has not been lost; reopen Settings in a moment. This is deliberately distinct from "no key saved" so a locked file never looks like a missing key |
| Gemini "response was blocked" error | Gemini's safety filter blocked the document content, or the output budget was exhausted. Try another model (e.g. gemini-2.5-pro) or split the document |
| Gemini "rate limit exceeded" | The free tier has a low per-minute request limit. The app automatically lowers concurrency and retries up to twice with backoff; if it persists, retry shortly or disable image analysis for image-heavy documents |
| Q&A can't answer | If the RAG badge is missing, install the embedding model with `ollama pull nomic-embed-text`. In keyword mode, include specific terms in your question |
| RAG indexing doesn't run | Make sure first-run setup completed (nomic-embed-text auto-install). Manual install: `ollama pull nomic-embed-text` |
| The header says the search index doesn't match the embedding model | The index was built with a different embedding model than the one now in use (typically an Ollama embedding model installed or removed while the app was open). Reopen the document to rebuild the index with the current model |
| Semantic search says some documents were skipped | Their search index is damaged or missing (an interrupted save, or files removed underneath the app). Those documents used to disappear from results with no notice at all, which read as "nothing relevant here" — reopen each one to rebuild its index |
| Some pages are missing from the summary/search | If the document is a scan whose cover page carries a text layer, the rest is skipped by text extraction; enable "Scanned PDF OCR" in Settings and reopen it. Pages with no extractable text are reported when this happens |
| The Ollama address is rejected when saving | The address must be a full URL including the scheme, e.g. `http://localhost:11434`. It is validated at save time — previously a malformed address appeared to save, then every request failed while the status bar still showed "connected" |
| Answers seem to generate twice | Answer verification triggers one extra LLM call when grounding is weak; you can turn off the "Answer verification" toggle in Settings |
| A formula looks wrong | The AI transcribes formulas from the extracted text, so it can get one wrong — click the `[p.N]` citation beside it to check the original page. A stronger model (or a cloud provider) transcribes mathematics more reliably. A fragment shown in red is notation the AI produced in a form that could not be read as mathematics |
| A very wide formula is cut off in the exported PDF | Print pages do not scroll sideways and mathematical notation does not wrap, so a formula wider than the page loses its right edge. Block formulas are already shrunk and pulled into the page margins to fit as much as possible; for the widest ones, view the summary on screen (where it scrolls) or check the source page via the `[p.N]` citation |
| Opened from Recent Documents but the PDF viewer is missing | The summary/Q&A analysis is restored, but if the original file was moved/deleted the viewer is disabled. Reopen the original file to restore it |
| Saved sessions use too much disk | At most 30 sessions/200MB are kept; older ones are pruned automatically. Check usage and "Clear all" under Settings → Session Data |
| App freezes on a screen error | Use the "Try again" button on the error screen to recover without restarting |
| Want to verify the installer wasn't tampered with | Compare against `SHA256SUMS-windows.txt` on the release page, or verify Sigstore provenance with `gh attestation verify` (see [integrity verification](#installer-integrity-verification)) |
| After upgrading from v1.7.x, my sessions, settings or API keys are missing | The rename installed the new version alongside the old one with a fresh data folder. Update to v1.8.1 or later — on first launch it copies everything from `%APPDATA%\summary-lecture-material`. The copy is skipped if you had already entered keys or changed settings in the new app, so nothing of yours is overwritten; in that case quit the app and copy the old folder's contents into `%APPDATA%\local-doc-analyzer` yourself |
| The update check fails or finds nothing | Press **Check now** under Settings → App Updates. A network error suggests a firewall/proxy blocking `github.com`; if it persists, install the latest version manually from the releases page. Versions installed before auto-update shipped need one manual update first |
| No macOS download | dmg releases are paused until code signing/notarization credentials are in place; meanwhile, build from source with `npm run package` |

> For the detailed history of issues fixed in past versions, see [docs/HISTORY.md](docs/HISTORY.md) (Korean) and [GitHub Releases](https://github.com/wpdlf/local-doc-analyzer/releases).

---

# Developer Guide

## Tech Stack

| Area | Technology |
|------|------------|
| Framework | Electron 44 + React 19 |
| Language | TypeScript (strict mode, incl. `noUncheckedIndexedAccess`) |
| AI generation | Ollama (local) / Claude API / OpenAI API / Gemini API — via Main-process IPC. Ollama models that think by default (gemma4, qwen3.5) are sent `think: false` |
| AI embeddings (RAG) | Ollama /api/embed / OpenAI /v1/embeddings / Gemini batchEmbedContents — in-memory vector store |
| PDF parsing | pdfjs-dist (position-based text extraction + image extraction, Korean-optimized) |
| Other formats | In-house readers for DOCX · PPTX · HWPX (zip, via fflate) and HWP 5.x (compound-file container) — no third-party document parser |
| State management | Zustand |
| Styling | Tailwind CSS v4 + @tailwindcss/typography |
| Markdown · math | react-markdown + remark-gfm; KaTeX in MathML-only output (no webfonts, no CSP relaxation) — shared by the on-screen renderer and PDF export |
| Build | electron-vite + electron-builder (Windows NSIS — macOS DMG paused until notarization credentials are in place) |
| Auto-update | electron-updater (GitHub Releases feed) — check on startup, download and install only on user consent, renderer flush before install |
| Testing | Vitest, 3612 unit tests / 160 files (renderer·shared 2590 + main 1022) + Playwright E2E (18 CI-deterministic tests) + `tsc --noEmit` type check + CI coverage gates (85/78/85/88) |
| i18n | In-house (i18n.ts) — 400+ keys, useT() hook, template substitution |
| API key security | Electron safeStorage (OS keychain encryption), decrypted only in the Main process |
| Shared constants | `src/shared/constants.ts` — shared between Main/Renderer (prevents drift of MAX_PDF_SIZE etc.) |

## Development Setup

```bash
# Install dependencies
npm install

# Development mode
npm run dev

# Production build
npm run build

# Package installer
npm run package

# Run tests
npm test

# Tests (watch mode)
npm run test:watch

# E2E smoke (builds, then drives the real Electron app — Playwright)
npm run test:e2e
```

## Project Structure

```
src/
├── main/                 # Electron main process
│   ├── index.ts          # App entry, IPC, settings/API key management
│   ├── ai-service.ts     # AI API calls (streaming summary + Vision image analysis + OCR)
│   ├── vision-model.ts   # Picks the Ollama model for image analysis / OCR
│   ├── session-store.ts  # Session persistence (atomic writes, manifest, LRU cleanup)
│   ├── updater.ts        # Auto-update (check / download / install on consent)
│   └── ollama-manager.ts # Ollama install/start/model management
├── preload/
│   └── index.ts          # contextBridge API (ai, settings, apiKey, ollama, file)
└── renderer/             # React UI
    ├── App.tsx            # Root component, summarization logic
    ├── components/        # UI components (21)
    ├── lib/
    │   ├── ai-client.ts       # AI client (requests summaries/Q&A from Main via IPC)
    │   ├── pdf-parser.ts      # PDF text + image extraction, chapter detection, OCR fallback
    │   ├── extract/           # Word · PowerPoint · HWPX · HWP readers (zip / compound-file containers)
    │   ├── chunker.ts         # Text chunking (auto-detects Korean ratio)
    │   ├── i18n.ts             # Translations (400+ keys, t() function, useT() hook)
    │   ├── use-qa.ts          # Q&A chat hook (RAG semantic search + keyword fallback, history)
    │   ├── vector-store.ts    # In-memory vector store (cosine similarity, dimension checks)
    │   ├── store.ts           # Zustand state (summary + Q&A + RAG index)
    │   └── __tests__/         # Unit tests (3612, 160 files)
    └── types/
        └── index.ts       # Type definitions + provider model constants
```

## Architecture

For API key security, all AI API calls happen in the Main process. The renderer requests summaries over IPC and receives a token stream.

```
Electron Main Process                Renderer Process (React)
┌──────────────────────────┐        ┌──────────────────────────┐
│ OllamaManager            │        │ App.tsx                  │
│ AiService ──┐            │◄─IPC─►│ ├── PdfUploader          │
│   ├── Ollama (HTTP)      │        │ ├── SummaryViewer        │
│   ├── Claude (HTTPS)     │        │ │   └── QaChat (Q&A)    │
│   └── OpenAI (HTTPS)     │        │ ├── SettingsPanel        │
│ Embedding ──┐            │        │ └── lib/                 │
│   ├── Ollama /api/embed  │        │     ├── AiClient (IPC)   │
│   └── OpenAI /v1/embed.  │        │     ├── PdfParser        │
│ Settings (JSON)          │        │     ├── VectorStore (RAG) │
│ API Keys (safeStorage)   │        │     ├── useQa (Q&A hook) │
│ File I/O                 │        │     └── Zustand           │
└──────────────────────────┘        └──────────────────────────┘
         │                                     │
         │  ai:generate ──► API call in Main   │
         │  ai:token    ◄── token streaming    │
         │  ai:done     ◄── completion signal  │
         │  ai:abort    ──► cancel request     │
         │  ai:embed    ──► embedding vectors  │
         │  ai:check-embed-model ──► model check│
```

## Data Processing Pipeline

The full journey from PDF file to summary.

```
PDF file
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 1. PDF parsing (pdf-parser.ts)                       │
│    ├── Per-page text extraction via pdfjs-dist       │
│    │   └── Position-based (x,y,fontSize) spacing     │
│    │       → handles per-character Korean splits     │
│    ├── Per-page image extraction (paintImageXObject) │
│    │   └── pdfjs bitmap, on white → JPEG base64      │
│    │       → resized to 1024px max, >4M pixels skip  │
│    └── Automatic chapter detection                   │
│        └── "제1장", "Chapter 1", "1장" patterns       │
│            → falls back to 10-page splits            │
│                                                      │
│    Batching: 10 pages in parallel, max 50 images     │
└─────────────────────────────────────────────────────┘
  │
  ▼ (when text < 50 chars + OCR enabled)
┌─────────────────────────────────────────────────────┐
│ 1-b. OCR fallback (pdf-parser.ts, scanned PDFs)      │
│    ├── Render each page to JPEG via OffscreenCanvas  │
│    │   └── auto scale (50p+: 1.5, 100p+: 1.0)        │
│    │       → 3000px cap, GPU memory freed eagerly    │
│    ├── Provider-aware parallel Vision OCR batches    │
│    │   └── Ollama: 3 pages / Claude·OpenAI: 8 pages  │
│    │       → ai:ocr-page IPC → Main → Vision API     │
│    ├── Instant cancel via AbortSignal propagation    │
│    └── Extracted text rejoins the normal pipeline    │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 2. Image analysis (optional, enableImageAnalysis)    │
│    ├── Preflight Vision check with the first image   │
│    ├── Remaining images analyzed in batches of 3     │
│    └── Results merged into the page text             │
│        → "[Image analysis: the chart shows...]"      │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 3. Text chunking (chunker.ts)                        │
│    ├── Korean ratio auto-detection (first 2000 chars)│
│    │   └── 100% Korean: 1.5 chars/token              │
│    │       0% Korean:   4.0 chars/token              │
│    ├── maxChunkSize (default 4000 tokens) ×          │
│    │   chars/token → splits by actual char count     │
│    └── Splits only at paragraph (\n\n) boundaries    │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 4. AI summary generation (ai-service.ts)             │
│    ├── Prompt: system instructions + prohibitions    │
│    ├── IPC: Renderer → Main (ai:generate)            │
│    ├── Main decrypts API key, streams over HTTP      │
│    │   ├── Ollama:  /api/generate (NDJSON)           │
│    │   ├── Claude:  /v1/messages  (SSE)              │
│    │   └── OpenAI:  /v1/chat/completions (SSE)       │
│    ├── Token streaming: Main → Renderer (ai:token)   │
│    └── Multi-chunk: per-chunk summaries + final merge│
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 5. Renderer display (SummaryViewer.tsx + store.ts)   │
│    ├── Token buffering (50ms batched flush)          │
│    ├── Markdown leading-edge throttle (150ms)        │
│    │   └── first token instant, then 150ms windows   │
│    ├── Auto-scroll (only within 100px of the bottom) │
│    ├── aria-live=polite screen-reader announcements  │
│    ├── stripConversationalText post-processing       │
│    └── .md export / clipboard copy                   │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 6-a. RAG vector index build (automatic on load)      │
│    ├── Embedding model availability check            │
│    │   └── Ollama: auto-detects nomic-embed-text etc.│
│    │       OpenAI: text-embedding-3-small            │
│    │       Claude: Ollama fallback → else keyword    │
│    ├── Overlapping chunking (500 tokens, 10% overlap)│
│    ├── Batched embedding, 50 at a time (2min timeout)│
│    │   └── ai:embed IPC → Main → embedding API       │
│    │       → NaN/Infinity validation at IPC boundary │
│    ├── Chunks + embeddings into in-memory store      │
│    │   └── dimensions locked to the first chunk      │
│    ├── buildId guard cancels on document switch      │
│    └── UI: indexing progress → RAG badge when done   │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 6-b. Q&A chat (use-qa.ts + QaChat.tsx)               │
│    ├── Question input (Enter sends, Shift+Enter LF)  │
│    ├── RAG semantic search (cosine Top-5)            │
│    │   ├── question embedding → vector store search  │
│    │   ├── results below minScore 0.3 excluded       │
│    │   └── 8000-char context cap                     │
│    ├── Keyword TF-scoring fallback if RAG fails      │
│    ├── Summary (3000 chars) + search (8000 chars)    │
│    ├── Prompt-injection defenses (RAG + keyword)     │
│    ├── Conversation history prompt (up to 10 turns)  │
│    ├── Streaming answer via ai:generate(type:'qa')   │
│    └── Summary/Q&A mutually exclusive — no overlap   │
└─────────────────────────────────────────────────────┘
```

Additionally, sessions are persisted to `userData/sessions/` keyed by document content hash (SHA-256) — summaries/Q&A/parsed text as JSON, embedding indexes as Float32 binary blobs (atomic tmp→rename, LRU capped at 30 sessions/200MB). Reopening the same PDF restores by hash match, and if the embedding model and dimensions match, the index is deserialized with zero re-embedding or re-summarization calls.

## AI Summary Prompt Design

Each summary type gets a prompt with system instructions plus prohibitions.

| Type | Core prompt instructions |
|------|--------------------------|
| `full` | Five-part structure: key concepts, main content, formulas, examples, key points |
| `chapter` | Per-section concepts/definitions, formulas, examples, 3–5 key points |
| `keywords` | Keyword/description/importance markdown table (10–30 entries) |
| `qa` | PDF-grounded Q&A — summary + relevant source chunks as context, with conversation history |

**Prohibitions** (all summary types): greetings, praise, commentary, and conversational filler are strongly forbidden in the prompt. A `stripConversationalText` post-processing filter additionally removes conversational filler produced by local LLMs (not applied to Q&A answers).

### AI Summary IPC Flow

1. The renderer sends text + provider + model via the `ai:generate` IPC
2. The Main process decrypts the API key from `safeStorage` and calls the API directly
3. Streaming tokens are forwarded to the renderer as `ai:token` events
4. The renderer's `AiClient` yields tokens through an AsyncGenerator

To add a new provider, add a generator function in `src/main/ai-service.ts` and register it in the `generate()` switch.

## Security Design

The threat model and mitigations currently in place. For the detailed per-version fix history, see [docs/HISTORY.md](docs/HISTORY.md) (Korean).

| Area | Mitigation |
|------|------------|
| API key protection | `safeStorage` (OS keychain) encryption, decrypted only in Main, never sent to the renderer, prototype-pollution hardened (`Object.create(null)` + provider whitelist) |
| SSRF | Ollama URLs restricted to localhost (`isLocalhostHost`, incl. IPv6 `[::1]` normalization); handlers like `ai:check-available` use the canonical URL from the settings store instead of renderer-supplied URLs, closing the port-probe oracle |
| IPC input validation | Type/range/length validation in every IPC handler; shared constants module (`src/shared/constants.ts`) prevents main/renderer drift |
| File access | Main accepts only the supported extensions (`.pdf`/`.docx`/`.pptx`/`.hwpx`/`.hwp`), rejects UNC (network) paths on drop and recent-file reopen, rejects symlinks (`lstat`) and non-regular files, and caps size at 100MB. The renderer then sniffs the content instead of trusting the extension: `%PDF-` magic → PDF pipeline; a zip container (`PK\x03\x04`) → per-format sniff of the package parts (DOCX/PPTX/HWPX); a compound-file (CFB) container → HWP, only if it carries the HWP 5.x file header. Rejected: password-protected or distribution (DRM) HWP, password-protected OOXML (also a CFB container), and encrypted HWPX. Decompression caps: zip entry count and total inflated bytes (300MB), checked before inflating; HWP streams inflate against the same 300MB budget, with caps on directory entries and nesting depth. Session directories are keyed by content hash (`/^[a-f0-9]{64}$/` whitelist), blocking path traversal |
| Navigation/permissions | `will-navigate` + `will-redirect` blocked (only the packaged renderer URL allowed), permission requests/checks denied by default (`clipboard-sanitized-write` excepted), DevTools disabled in production, external URLs matched against an exact-hostname whitelist |
| Markdown/XSS | URL scheme allowlist (`https/http/mailto/#`), `javascript:`/`data:` etc. blocked, control characters and bidi overrides blocked, external images blocked |
| PDF export | Summary HTML rendered through the same Markdown sanitization (no raw HTML/scripts, scheme allowlist) and printed in a locked offscreen window (Node disabled, sandbox, JavaScript disabled) |
| CSP | `unsafe-inline` removed from `script-src` (only the FOUC-prevention script whitelisted by sha256), `frame-src/child-src/base-uri/form-action` locked down |
| Prompt injection | `sanitizePromptInput` applied to user questions, RAG chunks, summary text, and conversation history; OCR/Vision prompts explicitly instruct ignoring in-image instructions |
| Hallucination mitigation | Q&A answers split into sentences → cosine-scored against RAG embeddings → refined by the LLM when too many sentences are weak (multilingual sentence boundaries + Latin/CJK mixed-boundary handling) |
| Resource caps | Streaming 50MB / Vision 10MB / error bodies 64KB / PDF 100MB·500 pages / 50-image cap / 4 concurrent embeddings / history 4000 chars·10 turns / URLs 2048 chars |
| RAG integrity | NaN/Infinity validation at the IPC boundary, vector dimensions locked to the first chunk, AbortController cancels stale builds on document switch + final docId check |
| Process reliability | `requestSingleInstanceLock` against double instances, Ollama child-process tracking and teardown (taskkill + SIGKILL fallback), immediate stream-`close` detection on network loss |
| Installer/supply chain | Authenticode signature verification of the Ollama installer, SHA-pinned third-party GitHub Actions, `npm ci` + lockfile sync gates, installer SHA-256 + Sigstore attestation, sourcemaps excluded from asar |

## Quality Assurance

- **3612 unit tests / 160 files** — renderer·shared 2590 + main 1022. The main process is behavior-tested through an electron mocking harness covering IPC handlers, OllamaManager, the API key store, ai-service, and cross-session search; the renderer/preload layer (all 21 components, the app shell itself, and core libraries such as use-summarize/use-session/pdf-parser/safe-markdown and the preload bridge) is behavior-tested via happy-dom
- **Playwright E2E** — 18 CI-deterministic tests driving the real Electron build (cold-start wizard, PDF parse, picture extraction from PDFs by the real PDF engine, opening a Word document through to a citation jump, opening PowerPoint · HWPX · HWP documents, zoom and closing the source panel, a citation jump landing at the top of the cited page of a long PDF and staying there when the panel is resized, a mind map drawn from a summary that uses neither headings nor bold text, session/settings persistence across restart, upload-error paths, and the browser engine's mathematical layout that formula rendering depends on), all AI-independent; multi-tab restore and summarize/Q&A/collection flows are covered by local-only Ollama specs
- **CI gates** — `tsc --noEmit` (strict, incl. a separate e2e type-check project), enforced coverage thresholds (85/78/85/88), lockfile version sync check, tag ↔ `package.json` version match, two blocking `npm audit` gates (the whole production tree, plus a lockfile-closure check that covers the transitive dependencies of everything actually shipped), a build-time check that the math chunk never leaks into the eager bundle, Node 22/24 matrix plus a Windows unit-test leg
- **Packaged-app gate (release only)** — the release workflow launches the actual packaged binary before uploading any asset, and verifies that the renderer boots and parses a real PDF **from inside the asar alone**, plus an asar size ceiling. Every other E2E spec runs the source tree's `out/`, where the repo's `node_modules` is still visible — so none of them can catch a packaging regression
- **4-agent parallel QA** — a full-codebase QA round on every release, each agent taking a different axis (recent code, concurrency, persistence, packaging/CI, …). Zero blocking findings for 50+ consecutive rounds; what the rounds actually surface now is the expensive-but-quiet class — data that disappears without an error, and answers that look correct but aren't. Two examples fixed in v0.31.42: on documents whose first pages are a table of contents, those contents lines consumed the chapter numbers and every real chapter after them was suppressed — chapter summaries lost all but one; and opening a document while Ollama was not running deleted its stored search index, so reopening meant re-embedding the whole file. The rounds are also, by design, where regressions introduced by earlier fixes surface: of the findings in that round, five traced back to fixes shipped in the two rounds before it — which is why each fix now lands with a test that reproduces the defect first
- Detailed improvement/fix history: [docs/HISTORY.md](docs/HISTORY.md) (Korean)

## License

MIT License. See [LICENSE](LICENSE) for details.
