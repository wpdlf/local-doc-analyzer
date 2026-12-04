🌐 **한국어** | [English](DEVELOPMENT.md)

# 로컬 문서 분석기 — 개발자 가이드

앱이 어떻게 만들어졌는지(기술 스택 · 구조 · 데이터 흐름 · 보안 설계 · 테스트)를 정리한 문서입니다. 설치와 사용법은 [README](../README.ko.md)를 보세요.

## 기술 스택

| 항목 | 기술 |
|------|------|
| 프레임워크 | Electron 44 + React 19 |
| 언어 | TypeScript (strict mode, `noUncheckedIndexedAccess` 등 활성) |
| AI 생성 | Ollama (로컬) / Claude API / OpenAI API / Gemini API — Main 프로세스 IPC 기반. 기본으로 생각하는 Ollama 모델(gemma4 · qwen3.5)에는 `think: false` 를 보냄 |
| AI 임베딩 (RAG) | Ollama /api/embed / OpenAI /v1/embeddings / Gemini batchEmbedContents — 인메모리 벡터 스토어 |
| PDF 파싱 | pdfjs-dist (위치 기반 텍스트 추출 + 이미지 추출, 한글 최적화) |
| 그 밖의 포맷 | DOCX · PPTX · HWPX(zip, fflate)와 HWP 5.x(복합 파일 컨테이너)를 읽는 자체 구현 리더 — 서드파티 문서 파서 없음 |
| 상태 관리 | Zustand |
| 스타일링 | Tailwind CSS v4 + @tailwindcss/typography |
| 마크다운·수식 | react-markdown + remark-gfm, KaTeX(MathML 단독 출력 — 웹폰트 없음, CSP 완화 없음) — 화면 렌더와 PDF 내보내기가 공유 |
| 빌드 | electron-vite + electron-builder (Windows NSIS — Windows 빌드만 배포) |
| 자동 업데이트 | electron-updater (GitHub Releases 피드) — 시작 시 확인, 다운로드·설치는 사용자 승인 후, 설치 직전 렌더러 flush |
| 테스트 | Vitest 단위 테스트 + Playwright E2E + `tsc --noEmit` 타입 체크 + CI 커버리지 게이트 — 건수와 범위는 [품질 보증](#품질-보증) 참고 |
| 다국어 (i18n) | 자체 구현 (i18n.ts) — 400+ 키, useT() 훅, 템플릿 치환 |
| API 키 보안 | Electron safeStorage (OS 키체인 암호화), Main 프로세스에서만 복호화 |
| 공유 상수 | `src/shared/constants.ts` — Main/Renderer 공유 (MAX_PDF_SIZE 등 drift 방지) |

## 개발 환경 설정

```bash
# 의존성 설치
npm install

# 개발 모드 실행
npm run dev

# 프로덕션 빌드
npm run build

# 인스톨러 패키징
npm run package

# 테스트 실행
npm test

# 테스트 (watch 모드)
npm run test:watch

# E2E 스모크 (빌드 후 실제 Electron 기동 — Playwright)
npm run test:e2e
```

## 프로젝트 구조

```
src/
├── main/                 # Electron main process
│   ├── index.ts          # 앱 엔트리, IPC, 설정/API키 관리
│   ├── ai-service.ts     # AI API 호출 (스트리밍 요약 + Vision 이미지 분석 + OCR)
│   ├── vision-model.ts   # 이미지 분석 · OCR 에 쓸 Ollama 모델 고르기
│   ├── session-store.ts  # 세션 영속화 (원자적 쓰기·manifest·LRU 정리)
│   ├── updater.ts        # 자동 업데이트 (확인 / 승인 후 다운로드·설치)
│   └── ollama-manager.ts # Ollama 설치/시작/모델 관리
├── preload/
│   └── index.ts          # contextBridge API (ai, settings, apiKey, ollama, file)
└── renderer/             # React UI
    ├── App.tsx            # 루트 컴포넌트 (화면 · 탭 · 설정 · 설치 마법사)
    ├── components/        # UI 컴포넌트 (21개)
    ├── lib/
    │   ├── ai-client.ts       # AI Client (IPC를 통해 Main에 요약/Q&A 요청)
    │   ├── pdf-parser.ts      # PDF 텍스트 + 이미지 추출, 챕터 감지, OCR fallback
    │   ├── extract/           # Word · PowerPoint · HWPX · HWP 리더 (zip / 복합 파일 컨테이너)
    │   ├── chunker.ts         # 텍스트 청크 분할 (한글 비율 자동 감지)
    │   ├── use-summarize.ts   # 요약 파이프라인 훅 (청크 · 이미지 분석 · 통합 요약)
    │   ├── i18n.ts             # 다국어 번역 (400+ 키, t() 함수, useT() 훅)
    │   ├── use-qa.ts          # Q&A 채팅 훅 (RAG 시맨틱 검색 + 키워드 fallback, 대화 이력)
    │   ├── vector-store.ts    # 인메모리 벡터 스토어 (코사인 유사도 검색, 차원 검증)
    │   ├── store.ts           # Zustand 상태 관리 (요약 + Q&A + RAG 인덱스)
    │   └── __tests__/         # 단위 테스트
    └── types/
        └── index.ts       # 타입 정의 + Provider 모델 상수
```

## 아키텍처

API 키 보안을 위해 AI API 호출은 Main 프로세스에서 수행됩니다. Renderer는 IPC를 통해 요약을 요청하고 토큰 스트림을 수신합니다.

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
│ Settings (JSON)          │        │     ├── useQa (Q&A 훅)   │
│ API Keys (safeStorage)   │        │     └── Zustand          │
│ File I/O                 │        │                          │
└──────────────────────────┘        └──────────────────────────┘
         │                                     │
         │  ai:generate ──► Main에서 API 호출   │
         │  ai:token    ◄── 토큰 스트리밍        │
         │  ai:done     ◄── 완료 신호           │
         │  ai:abort    ──► 요청 중단           │
         │  ai:embed    ──► 임베딩 벡터 생성     │
         │  ai:check-embed-model ──► 모델 확인  │
```

## 데이터 처리 파이프라인

PDF 가 요약이 되기까지의 과정입니다. Word · PowerPoint · 한글 문서는 1단계 대신 `src/renderer/lib/extract/` 의 리더가 읽고 OCR 단계는 없으며, 2단계부터는 같은 길을 갑니다.

```
PDF 파일
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 1. PDF 파싱 (pdf-parser.ts)                          │
│    ├── pdfjs-dist로 페이지별 텍스트 추출              │
│    │   └── 위치 기반(x,y,fontSize) 공백/줄바꿈 삽입   │
│    │       → 한글 글자 단위 분할 대응                  │
│    ├── 페이지별 이미지 추출 (paintImageXObject)        │
│    │   └── pdfjs bitmap, 흰 바탕 → JPEG base64 변환   │
│    │       → 최대 1024px 리사이즈, 4M 픽셀 초과 스킵  │
│    └── 챕터 자동 감지                                 │
│        └── "제1장", "Chapter 1", "1장" 패턴 매칭      │
│            → 미감지 시 10페이지 단위 분할              │
│                                                      │
│    배치 처리: 10페이지씩 병렬, 이미지 최대 50장       │
└─────────────────────────────────────────────────────┘
  │
  ▼ (텍스트 50자 미만 + OCR 활성화 시)
┌─────────────────────────────────────────────────────┐
│ 1-b. OCR Fallback (pdf-parser.ts, 스캔 PDF 전용)     │
│    ├── 각 페이지를 OffscreenCanvas로 JPEG 렌더링     │
│    │   └── scale 2.0 (Ollama 는 쪽수와 무관)        │
│    │       클라우드만 50p+: 1.5, 100p+: 1.0         │
│    │       → 최대 3000px, GPU 메모리 즉시 해제        │
│    ├── Provider-aware 배치 병렬로 Vision OCR 요청    │
│    │   └── Ollama·Gemini 3쪽 / Claude·OpenAI 8쪽     │
│    │       → ai:ocr-page IPC → Main → Vision API    │
│    ├── AbortSignal 전파로 즉시 취소 (사용자 취소 버튼)│
│    └── 추출된 텍스트로 정상 파이프라인에 합류          │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 2. 이미지 분석 (선택적, enableImageAnalysis=true)     │
│    ├── 첫 이미지로 Vision 모델 사전 확인 (preflight)  │
│    ├── 나머지 이미지 배치 분석 (크기는 OCR 과 같음)   │
│    └── 분석 결과를 해당 페이지 텍스트에 삽입           │
│        → "[이미지 분석: 차트는 매출 상승을...]"        │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 3. 텍스트 청크 분할 (chunker.ts)                      │
│    ├── 한글 비율 자동 감지 (처음 2000자 샘플링)        │
│    │   └── 100% 한글: 1.5 chars/token                │
│    │       0% 한글:   4.0 chars/token                │
│    ├── maxChunkSize(기본 4000 토큰) × chars/token     │
│    │   → 실제 문자 수 기준 분할                       │
│    └── 문단(\n\n) 경계에서만 분할 (문장 중간 절단 방지)│
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 4. AI 요약 생성 (ai-service.ts)                       │
│    ├── 프롬프트 구성: 시스템 지시 + 금지 사항 + 본문   │
│    ├── IPC: Renderer → Main (ai:generate)             │
│    ├── Main에서 API 키 복호화 후 HTTP 스트리밍 요청    │
│    │   ├── Ollama:  /api/generate (NDJSON)            │
│    │   ├── Claude:  /v1/messages  (SSE)               │
│    │   ├── OpenAI:  /v1/chat/completions (SSE)        │
│    │   └── Gemini:  streamGenerateContent (SSE)       │
│    ├── 토큰 스트리밍: Main → Renderer (ai:token)       │
│    └── 다중 청크 시 개별 요약 후 통합 요약 추가 생성   │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 5. Renderer 표시 (SummaryViewer.tsx + store.ts)       │
│    ├── 토큰 버퍼링 (50ms 간격 배치 flush)             │
│    ├── Markdown 렌더링 leading-edge throttle (150ms) │
│    │   └── 첫 토큰 즉시 표시, 이후 150ms 윈도우 제한  │
│    ├── 자동 스크롤 (하단 100px 이내일 때만)            │
│    ├── aria-live=polite 로 스크린 리더 알림           │
│    ├── stripConversationalText 후처리 (대화형 멘트 제거)│
│    └── .md 내보내기 / 클립보드 복사                    │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 6-a. RAG 벡터 인덱스 빌드 (문서 로드 시 자동)        │
│    ├── 임베딩 모델 사용 가능 여부 확인                │
│    │   └── Ollama: nomic-embed-text 등 자동 감지     │
│    │       OpenAI: text-embedding-3-small             │
│    │       Gemini: gemini-embedding-2                 │
│    │       Claude: Ollama fallback → 불가 시 키워드   │
│    ├── 오버랩 청킹 (500토큰, 10% 오버랩)             │
│    ├── 50건씩 배치 임베딩 (배치당 2분 타임아웃)       │
│    │   └── ai:embed IPC → Main → 임베딩 API          │
│    │       → IPC 경계에서 NaN/Infinity 검증           │
│    ├── 인메모리 벡터 스토어에 청크+임베딩 저장         │
│    │   └── 차원 고정: 첫 청크 차원으로 lock           │
│    ├── 문서 전환 시 buildId 가드로 즉시 취소          │
│    └── UI: 인덱싱 진행률 → 완료 시 RAG 배지          │
└─────────────────────────────────────────────────────┘
  │
  ▼
┌─────────────────────────────────────────────────────┐
│ 6-b. Q&A 채팅 (use-qa.ts + QaChat.tsx)               │
│    ├── 사용자 질문 입력 (Enter 전송, Shift+Enter 줄바꿈)│
│    ├── RAG 시맨틱 검색 (코사인 유사도 Top-5)          │
│    │   ├── 질문 임베딩 → 벡터 스토어 검색             │
│    │   ├── minScore 0.3 미만 결과 제외                │
│    │   └── 8000자 컨텍스트 크기 제한 적용             │
│    ├── RAG 실패 시 키워드 TF 스코어링 fallback        │
│    ├── 요약 결과(3000자) + 검색 결과(8000자) 결합     │
│    ├── 프롬프트 인젝션 방어 (RAG/키워드 양쪽 적용)    │
│    ├── 대화 이력 포함 프롬프트 조립 (최대 10턴)       │
│    ├── ai:generate(type:'qa')로 스트리밍 답변 생성     │
│    └── 요약/Q&A 상호 배제 — 동시 실행 불가            │
└─────────────────────────────────────────────────────┘
```

추가로, 문서 콘텐츠 해시(SHA-256) 기준으로 요약·Q&A·파싱 텍스트는 JSON, 임베딩 인덱스는 Float32 바이너리 블롭으로 `userData/sessions/`에 영속화됩니다(원자적 tmp→rename, LRU 최대 30개/200MB). 같은 PDF 재오픈 시 해시 매칭으로 복원하고, 임베딩 모델·차원이 일치하면 인덱스를 역직렬화해 재임베딩·재요약 호출이 발생하지 않습니다.

## AI 요약 프롬프트 설계

각 요약 유형별로 시스템 지시 + 금지 사항이 포함된 프롬프트가 구성됩니다.

| 유형 | 프롬프트 핵심 지시 |
|------|-------------------|
| `full` | 핵심 개념, 주요 내용, 수식/공식, 예제, 핵심 포인트 5개 항목 구조 |
| `chapter` | 해당 섹션의 개념/정의, 수식, 예제, 3~5개 핵심 포인트 |
| `keywords` | 키워드/설명/중요도 마크다운 테이블 (10~30개) |
| `qa` | 문서 내용 기반 Q&A — 요약 + 원문 관련 청크를 컨텍스트로 제공, 대화 이력 포함 |

**금지 사항** (요약 유형 공통): 인사말, 칭찬, 감상평, 대화형 멘트를 "절대 금지 사항"으로 강하게 지시합니다. 추가로 `stripConversationalText` 후처리 필터가 로컬 LLM이 생성한 대화형 멘트를 자동 제거합니다 (Q&A 답변에는 적용되지 않음).

### AI 요약 IPC 흐름

1. Renderer에서 `ai:generate` IPC로 텍스트 + provider + model 전달
2. Main 프로세스가 `safeStorage`에서 API 키를 복호화하여 직접 API 호출
3. 스트리밍 토큰을 `ai:token` 이벤트로 Renderer에 전달
4. Renderer의 `AiClient`가 AsyncGenerator로 토큰을 yield

새 Provider를 추가하려면 `src/main/ai-service.ts`에 생성 함수를 추가하고 `generate()` switch문에 등록합니다.

## 보안 설계

현재 적용 중인 위협 모델과 대응입니다. 버전별 상세 수정 이력은 [HISTORY.md](./HISTORY.md)를 참고하세요.

| 영역 | 대응 |
|------|------|
| API 키 보호 | `safeStorage`(OS 키체인) 암호화, Main 프로세스에서만 복호화, Renderer에 키 미전달, prototype pollution 차단(`Object.create(null)` + provider 화이트리스트) |
| SSRF | Ollama URL은 localhost만 허용(`isLocalhostHost` — IPv6 `[::1]` 정규화 포함), `ai:check-available` 등은 renderer 전달 URL 대신 설정 store의 정규 URL만 사용해 포트 프로브 오라클 차단 |
| IPC 입력 검증 | 모든 IPC 핸들러에서 타입/범위/길이 검증, 공유 상수 모듈(`src/shared/constants.ts`)로 main/renderer drift 방지 |
| 파일 접근 | Main 은 지원 확장자(`.pdf`/`.docx`/`.pptx`/`.hwpx`/`.hwp`)만 받고, 드롭·최근 파일 재열기에서 UNC(네트워크) 경로를 거부하고, 심볼릭링크(`lstat`)·일반 파일이 아닌 경로를 거부하며 100MB 캡을 건다. 이어서 렌더러가 확장자를 믿지 않고 내용으로 판별한다: `%PDF-` 매직 → PDF 파이프라인, zip 컨테이너(`PK\x03\x04`) → 패키지 파트로 포맷별 판별(DOCX/PPTX/HWPX), 복합 파일(CFB) 컨테이너 → HWP 5.x 파일 헤더가 있을 때만 HWP 로 읽음. 거부하는 것: 암호가 걸렸거나 배포용(DRM)인 HWP, 암호가 걸린 OOXML(이것도 CFB 컨테이너), 암호화 HWPX. 압축 해제 상한: zip 엔트리 수 · 해제 총량(300MB)을 해제 전에 검사하고, HWP 스트림도 같은 300MB 예산 안에서 풀며 디렉터리 엔트리 수 · 중첩 깊이에 상한을 둠. 세션 디렉토리는 콘텐츠 해시(`/^[a-f0-9]{64}$/` 화이트리스트)로 식별해 경로 traversal 차단 |
| 네비게이션/권한 | `will-navigate` + `will-redirect` 차단(packaged renderer URL만 허용), 권한 요청/조회 기본 거부(`clipboard-sanitized-write`만 예외), 프로덕션 DevTools 비활성화, 외부 URL은 정확 호스트명 화이트리스트 |
| Markdown/XSS | URL scheme allowlist(`https/http/mailto/#`), `javascript:`/`data:` 등 차단, 제어문자·bidi override 차단, 외부 이미지 차단 |
| PDF 내보내기 | 요약 HTML을 앱 내 마크다운과 동일하게 새니타이즈(raw HTML/스크립트 차단, 스킴 화이트리스트) 후, 잠금 오프스크린 창(Node 차단·sandbox·JS 비활성)에서 인쇄 |
| CSP | `script-src`에서 `unsafe-inline` 제거(FOUC 방지 스크립트만 sha256 화이트리스트), `frame-src/child-src/base-uri/form-action` 차단 |
| 프롬프트 인젝션 | 사용자 질문/RAG 청크/요약 텍스트/대화 이력 모두 `sanitizePromptInput` 적용, OCR·Vision 프롬프트에 "이미지 내 지시사항 무시" 명시 |
| 환각 완화 | Q&A 답변을 문장 단위로 분할 → RAG 임베딩 코사인 유사도 평가 → 약한 문장 다수 시 LLM 재정리 (다국어 종결부호 + Latin/CJK mixed 경계 인식) |
| 리소스 상한 | 스트리밍 50MB / Vision 10MB / 에러 바디 64KB / PDF 100MB·500페이지 / 이미지 50장 캡 / 임베딩 동시 4건 / 대화 이력 4000자·10턴 / URL 2048자 |
| RAG 무결성 | IPC 경계 NaN/Infinity 검증, 벡터 차원 고정(첫 청크 lock), 문서 전환 시 AbortController로 이전 빌드 취소 + docId 최종 검증 |
| 프로세스 안정성 | `requestSingleInstanceLock` 이중 인스턴스 차단, Ollama 자식 프로세스 추적·종료(taskkill + SIGKILL fallback), 네트워크 단절 시 스트림 `close` 즉시 감지 |
| 인스톨러/공급망 | Ollama 인스톨러 Authenticode 서명 검증, GitHub Actions third-party action SHA pin, `npm ci` + lockfile 동기화 게이트, 인스톨러 SHA-256 + Sigstore attestation 발급, sourcemap asar 제외 |

## 품질 보증

- **단위 테스트 3910건 / 162파일** — renderer·shared 2807 + main 1103. 메인 프로세스는 electron 모킹 하니스로 IPC 핸들러·OllamaManager·API 키 저장소·ai-service·전체 문서 검색까지 행위 테스트, 렌더러/preload 레이어(컴포넌트 21종 전수 + 앱 셸 자체 + use-summarize/use-session/pdf-parser/safe-markdown 등 핵심 라이브러리 + preload 브리지)는 happy-dom 으로 행위 테스트
- **Playwright E2E** — 실제 Electron 빌드를 구동하는 CI-결정적 테스트 18건(콜드 스타트 위자드·PDF 파싱·실제 PDF 엔진으로 하는 PDF 그림 추출(이미 텍스트가 있는 스캔 쪽의 쪽 전체 그림은 빼기까지)·Word 문서 열기부터 인용 점프·PowerPoint · HWPX · HWP 문서 열기·원문 패널 배율과 닫기까지·긴 PDF 에서 인용한 쪽의 맨 위에 서고 패널 폭을 바꿔도 그대로인 인용 점프·제목도 굵은 글씨도 없는 요약으로 그리는 마인드맵·세션/설정 재시작 복원·업로드 에러 경로, 그리고 수식 렌더링이 의존하는 브라우저 엔진의 수식 레이아웃), 전부 AI 비의존, 멀티탭 복원과 요약/Q&A/컬렉션은 로컬-전용 Ollama 스펙으로 커버
- **CI 게이트** — `tsc --noEmit`(strict, e2e 전용 타입체크 프로젝트 포함), 커버리지 임계(86/79/85/88) 강제, lockfile 버전 동기화 검증, 태그 ↔ `package.json` 버전 일치 검증, 차단성 `npm audit` 게이트 2종(프로덕션 트리 전량 + 실제 배포되는 것의 **전이 의존**까지 lockfile 폐포로 검사), 수식 청크가 초기 번들로 새지 않는지 보는 빌드 시점 검사, Node 22/24 매트릭스 + Windows 유닛 테스트 레그
- **패키징 앱 게이트(릴리즈 전용)** — 릴리즈 워크플로가 자산을 업로드하기 **전에** 실제 패키징된 바이너리를 띄워, renderer 가 **asar 안의 번들만으로** 기동하고 실제 PDF 를 파싱하는지 검증한다(+asar 크기 상한). 다른 E2E 스펙은 전부 소스 트리의 `out/` 을 실행해 리포지토리의 `node_modules` 가 그대로 보이므로, 패키징 회귀를 구조적으로 잡을 수 없다
- **4-에이전트 병렬 QA** — 릴리즈 뒤에 전체 코드베이스 QA 라운드를 돌린다. 에이전트 넷이 서로 다른 축(최근 변경 · 동시성 · 영속화 · 패키징/CI 등)을 맡는다. 지금 라운드가 주로 찾아내는 것은 **조용한 부류의 결함** — 에러 없이 사라지는 데이터, 맞아 보이지만 틀린 답변 — 이고, 모든 수정은 **결함을 먼저 재현하는 테스트**와 함께 들어간다. 찾은 것과 고친 것은 릴리즈 노트에 적는다
- 상세 개선·수정 이력: [HISTORY.md](./HISTORY.md)
