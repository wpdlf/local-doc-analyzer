🌐 [한국어](DEVELOPMENT.ko.md) | **English**

# Local Doc Analyzer — Developer Guide

How the app is built: stack, structure, data flow, security design, and how it is tested. For installing and using the app, see the [README](../README.md).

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
| Build | electron-vite + electron-builder (Windows NSIS — only Windows builds are published) |
| Auto-update | electron-updater (GitHub Releases feed) — check on startup, download and install only on user consent, renderer flush before install |
| Testing | Vitest unit tests + Playwright E2E + `tsc --noEmit` type check + CI coverage gates — counts and scope under [Quality Assurance](#quality-assurance) |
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
    ├── App.tsx            # Root component (screens, tabs, settings, setup wizard)
    ├── components/        # UI components (21)
    ├── lib/
    │   ├── ai-client.ts       # AI client (requests summaries/Q&A from Main via IPC)
    │   ├── pdf-parser.ts      # PDF text + image extraction, chapter detection, OCR fallback
    │   ├── extract/           # Word · PowerPoint · HWPX · HWP readers (zip / compound-file containers)
    │   ├── chunker.ts         # Text chunking (auto-detects Korean ratio)
    │   ├── use-summarize.ts   # Summary pipeline hook (chunks, image analysis, integrated summary)
    │   ├── i18n.ts             # Translations (400+ keys, t() function, useT() hook)
    │   ├── use-qa.ts          # Q&A chat hook (RAG semantic search + keyword fallback, history)
    │   ├── vector-store.ts    # In-memory vector store (cosine similarity, dimension checks)
    │   ├── store.ts           # Zustand state (summary + Q&A + RAG index)
    │   └── __tests__/         # Unit tests
    └── types/
        └── index.ts       # Type definitions + provider model constants
```

## Architecture

For API key security, all AI API calls happen in the Main process. The renderer requests summaries over IPC and receives a token stream.

```
Electron Main Process                Renderer Process (React)
┌──────────────────────────┐        ┌──────────────────────────┐
│ OllamaManager            │        │ App.tsx                  │
│ AiService ──┐            │◄─IPC─► │ ├── PdfUploader          │
│   ├── Ollama (HTTP)      │        │ ├── SummaryViewer        │
│   ├── Claude (HTTPS)     │        │ │   └── QaChat (Q&A)     │
│   ├── OpenAI (HTTPS)     │        │ ├── SettingsPanel        │
│   └── Gemini (HTTPS)     │        │ └── lib/                 │
│ Embedding ──┐            │        │     ├── AiClient (IPC)   │
│   ├── Ollama /api/embed  │        │     ├── PdfParser        │
│   ├── OpenAI /v1/embed.  │        │     ├── extract/ readers │
│   └── Gemini batchEmbed  │        │     ├── VectorStore (RAG)│
│ Settings (JSON)          │        │     ├── useQa (Q&A hook) │
│ API Keys (safeStorage)   │        │     └── Zustand          │
│ File I/O                 │        │                          │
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

The journey from a PDF to a summary. Word, PowerPoint and Hangul documents are read by `src/renderer/lib/extract/` in place of step 1 and have no OCR step; from step 2 on they take the same path.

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
│    │   └── scale 2.0 (Ollama: any page count;        │
│    │       cloud only: 50p+ 1.5, 100p+ 1.0)          │
│    │       → 3000px cap, GPU memory freed eagerly    │
│    ├── Provider-aware parallel Vision OCR batches    │
│    │   └── Ollama·Gemini 3 / Claude·OpenAI 8 pages   │
│    │       → ai:ocr-page IPC → Main → Vision API     │
│    ├── Instant cancel via AbortSignal propagation    │
│    └── Extracted text rejoins the normal pipeline    │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 2. Image analysis (optional, enableImageAnalysis)    │
│    ├── Preflight Vision check with the first image   │
│    ├── Remaining images: batch sizes as in OCR       │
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
│    │   ├── OpenAI:  /v1/chat/completions (SSE)       │
│    │   └── Gemini:  streamGenerateContent (SSE)      │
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
│    │       Gemini: gemini-embedding-2                │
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
| `qa` | Document-grounded Q&A — summary + relevant source chunks as context, with conversation history |

**Prohibitions** (all summary types): greetings, praise, commentary, and conversational filler are strongly forbidden in the prompt. A `stripConversationalText` post-processing filter additionally removes conversational filler produced by local LLMs (not applied to Q&A answers).

### AI Summary IPC Flow

1. The renderer sends text + provider + model via the `ai:generate` IPC
2. The Main process decrypts the API key from `safeStorage` and calls the API directly
3. Streaming tokens are forwarded to the renderer as `ai:token` events
4. The renderer's `AiClient` yields tokens through an AsyncGenerator

To add a new provider, add a generator function in `src/main/ai-service.ts` and register it in the `generate()` switch.

## Security Design

The threat model and mitigations currently in place. For the detailed per-version fix history, see [HISTORY.md](./HISTORY.md) (Korean).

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

- **3910 unit tests / 162 files** — renderer·shared 2807 + main 1103. The main process is behavior-tested through an electron mocking harness covering IPC handlers, OllamaManager, the API key store, ai-service, and cross-session search; the renderer/preload layer (all 21 components, the app shell itself, and core libraries such as use-summarize/use-session/pdf-parser/safe-markdown and the preload bridge) is behavior-tested via happy-dom
- **Playwright E2E** — 18 CI-deterministic tests driving the real Electron build (cold-start wizard, PDF parse, picture extraction from PDFs by the real PDF engine (leaving out the full-page image of a scanned page that already has text), opening a Word document through to a citation jump, opening PowerPoint · HWPX · HWP documents, zoom and closing the source panel, a citation jump landing at the top of the cited page of a long PDF and staying there when the panel is resized, a mind map drawn from a summary that uses neither headings nor bold text, session/settings persistence across restart, upload-error paths, and the browser engine's mathematical layout that formula rendering depends on), all AI-independent; multi-tab restore and summarize/Q&A/collection flows are covered by local-only Ollama specs
- **CI gates** — `tsc --noEmit` (strict, incl. a separate e2e type-check project), enforced coverage thresholds (86/79/85/88), lockfile version sync check, tag ↔ `package.json` version match, two blocking `npm audit` gates (the whole production tree, plus a lockfile-closure check that covers the transitive dependencies of everything actually shipped), a build-time check that the math chunk never leaks into the eager bundle, Node 22/24 matrix plus a Windows unit-test leg
- **Packaged-app gate (release only)** — the release workflow launches the actual packaged binary before uploading any asset, and verifies that the renderer boots and parses a real PDF **from inside the asar alone**, plus an asar size ceiling. Every other E2E spec runs the source tree's `out/`, where the repo's `node_modules` is still visible — so none of them can catch a packaging regression
- **4-agent parallel QA** — after releases, a full-codebase QA round in which each of four agents takes a different axis (recent code, concurrency, persistence, packaging/CI, …). What the rounds surface now is mostly the quiet kind of defect — data that disappears without an error, and answers that look correct but aren't — and each fix lands with a test that reproduces the defect first. Findings and fixes are listed in the release notes
- Detailed improvement/fix history: [HISTORY.md](./HISTORY.md) (Korean)
