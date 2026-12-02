# README 상세 이력 아카이브

> 2026-06 README 정리 과정에서, 본문을 길게 만들던 상세 기능 설명과 버전별 수정 이력을 이 문서로 이전했습니다.
> 최신 기능 요약은 [README.ko.md](../README.ko.md)를, 버전별 변경 사항은 [GitHub Releases](https://github.com/wpdlf/local-doc-analyzer/releases)를 참고하세요.
> 두 차례 정리분을 보관합니다: 2026-06 정리 직전(v0.19.1) README 원문, 그리고 문서 끝의 2026-12 정리분(v1.13.2).

---

## 주요 특징 (구 README 원문)

## 주요 특징

- **로컬 AI 기반** — Ollama 로컬 엔진으로 인터넷 없이 요약, PDF가 외부로 전송되지 않음
- **RAG 기반 Q&A 채팅** — 임베딩 벡터 시맨틱 검색으로 질문과 관련 높은 부분을 정확히 찾아 답변, 키워드 fallback 지원 (10턴 대화)
- **깔끔한 요약 결과** — AI가 생성하는 불필요한 인사말, 감상평, 대화형 멘트를 프롬프트 제약 + 후처리 필터로 이중 제거
- **이미지 분석** — PDF 내 차트/다이어그램/표를 Vision AI로 분석하여 요약에 통합
- **스캔 PDF OCR** — 이미지 기반 PDF도 Vision AI로 텍스트 인식 후 요약 (설정에서 on/off)
- **취소 가능한 모든 장시간 작업** — PDF 파싱, OCR 진행 중 취소 버튼, Ollama 설치 마법사 중도 취소 (다른 Provider 로 즉시 전환 가능)
- **한국어 최적화** — 한글 PDF 텍스트 추출 품질 개선, 한글 비율에 따른 청크 자동 조절
- **모델 자동 설치** — 첫 실행 시 gemma3, exaone3.5 한국어 특화 모델 + nomic-embed-text RAG 임베딩 모델 자동 다운로드
- **유료 AI 지원** — Claude API, OpenAI API로 고품질 요약 가능 (Ollama 없이 바로 사용 가능)
- **Provider-aware OCR 배치** — 클라우드 provider(Claude/OpenAI) 사용 시 8페이지씩 병렬 처리로 throughput 개선, 로컬 Ollama 는 3페이지
- **API 키 보안** — OS 키체인 암호화 + Main 프로세스에서만 복호화 (Renderer에 노출되지 않음) + 메모리 캐시로 hot path 성능 최적화
- **개인 자료 보안** — Ollama 사용 시 PDF가 외부 서버로 전송되지 않음
- **실시간 스트리밍** — 요약이 생성되는 즉시 화면에 표시 (leading-edge throttle), 자동 스크롤 (직접 스크롤하면 멈춤)
- **요약 중단 가능** — 진행 중인 요약을 언제든 중단 가능, 5분 타임아웃 자동 abort
- **접근성** — 스크린 리더 `aria-live` 스트리밍 알림, 키보드 네비게이션, 다크모드 FOUC 방지
- **다크모드 지원** — 설정에서 라이트/다크/시스템 테마 선택
- **다국어 UI** — 한국어/English 앱 인터페이스 언어 전환 (설정 → 언어)
- **대용량 PDF 지원** — 긴 문서도 자동으로 나누어 처리 후 통합 요약 (배치 병렬 처리, 최대 500페이지)
- **설정 저장** — 앱 재시작 후에도 설정 유지
- **파싱 중 파일 교체** — PDF 분석 도중 다른 파일을 드롭/`Ctrl+O`로 선택하면 이전 작업을 자동 취소하고 새 파일로 전환 (abort-replace)
- **페이지 단위 손상 복원력** — 깨진 페이지 한 장이 있어도 전체 파싱이 중단되지 않고 나머지 페이지를 계속 처리
- **렌더 에러 복구** — 예기치 못한 UI 오류 발생 시 "다시 시도" 버튼으로 새로고침 없이 복구 시도 (민감 경로 자동 마스킹)
- **언어 즉시 전환** — 설정에서 한국어/English 변경 시 전체 화면이 즉시 반영 (재시작 불필요)
- **매직바이트 기반 PDF 검증** — 파일 전체를 메모리에 로드하기 전에 `%PDF-` 시그니처를 선행 확인하여 잘못된 파일 즉시 거부
- **단위 테스트 커버리지** — 핵심 RAG/citation/Q&A·메인 프로세스 회귀 방지 테스트 **총 762건 / 39 파일** (renderer·shared 443 + main 319 — 렌더러 코어 경로 463건에서 출발, v0.17.x +13 / v0.18.x 누적 +227). v0.18.19 patch 의 R32 라운드에서 +30 (P1/P2/P3 누적), R33 4-에이전트 QA 가 발견한 회귀를 R34 가 정리하며 추가 +30 — P1 4 (safe-markdown MarkdownErrorBoundary reset 가드) + P2 26 (settings-keys drift 가드 6 / enrich-doc Vision partial-failure 계약 11 / preload contextBridge shape snapshot 9). v0.18.23 R37 P6 에서 +49 — use-summarize `stripConversationalText` 다국어 멘트 제거 27 / pdf-parser 이미지 캡 실검증(OPS·OffscreenCanvas mock 으로 공허 통과 수정) / `ollama-pull-progress.ts` pull 파싱 분리 15 / use-qa `buildRagIndex` 방어 분기 7. 커버리지 게이트를 38/33/41/39 → 44/40/44/46 으로 상향하고 CI `coverage` 잡에서 강제. v0.18.24 R38 에서 그동안 거의 미검증이던 **메인 프로세스에 행위 테스트 스위트 신설**(P1~P5, 11 파일 283건) — IPC 핸들러·검증기, OllamaManager network·process 생명주기, API 키 저장소, ai-service 본체를 electron 모킹 하니스로 커버. v0.18.25 에서 Q&A TF 키워드 카운트 워드바운더리 매칭(`ai` 가 `said`/`rain` 안에서 잡히던 부분문자열 오탐 제거)과 verify 임베딩 차원 불일치 fail-safe 가드 회귀 6건 추가. v0.18.26 R39/R40 에서 `ai:check-available` SSRF store-read 가드 + 폴백 회귀 5건. v0.18.27 **세션 영속화 +30** — session-store I/O·LRU 21 / VectorStore serialize 라운드트립 3 / 콘텐츠 해시 4 / 복원·자동저장 흐름 10 (in-memory fs 모킹 + electron 모킹) / file:open-path 보안 가드 + store 복원 필드. v0.19.0 R41 +5 — 세션 영속화 신규 코드 4-에이전트 QA 가 검출한 디스크 손상/레이스 회귀 가드(blob=null 갱신 시 stale index.bin unlink / meta 필드 정규화). v0.19.1 R42 +3 — manifest 개별 엔트리 정규화(손상된 비문자열 lastAccessed·비유한 byteSize 가 최근목록·통계 크래시나 LRU 캡 무력화를 유발하던 경로 차단).
- **빌드 무결성 (v0.18.8 ~ v0.18.19 patch 누적 강화)** — 릴리즈마다 인스톨러 SHA-256 해시 자동 게시 + Sigstore build provenance attestation. GitHub Actions 워크플로의 third-party action 들은 SHA pin + `npm ci` + lockfile 동기화로 빌드 재현성 확보. v0.18.9 에서 모든 job 에 `timeout-minutes` 추가, test job 에 Ubuntu/Windows OS matrix 적용, `tsc --noEmit` 게이트를 PR/release 양쪽에 강제하여 `noUncheckedIndexedAccess` 류 strict 옵션이 회귀 없이 유지되도록 함. v0.18.10 에서 `windows-latest → windows-2025` 선제 pin. v0.18.11 에서 `actions/checkout` · `actions/setup-node` 를 Node.js 24 호환 메이저(v6)로 이전하고, `npm audit --audit-level=high` advisory 단계와 `package.json` `engines` 필드(node ≥ 20.11, npm ≥ 10)를 추가. v0.18.13 에서 `asarUnpack: ["**/cmaps/**"]` 도입(packaged build 의 CJK CMap 안전 보장) + R29 P1 회귀 픽스 9건. v0.18.15 에서 Ollama `keep_alive: '30m'` + renderer `manualChunks` (main chunk 808→304 KB, -62%) + Vision provider-aware 동시성 (Ollama 3 / cloud 8) — 성능 트랙 1라운드. v0.18.16 에서 PdfViewer 페이지 가상화 (IntersectionObserver lazy render, 100p PDF 렌더 canvas 95% 감소) — 성능 트랙 2라운드. v0.18.17 에서 R30 풀-QA P1 6건 (Promise.race 타이머 leak / PdfViewer viewport race / lockfile drift / 빈 image name 가드 / targetPage 폴링 stuck / workflow node-version drift) 정리. v0.18.18 에서 R30 P2 + R29 QA P2 잔여 small-fix 6건 묶음 (Vision in-flight abort / setNotice 자동 dismiss / vitest coverage / LOCALHOST_HOSTS 통합 / Bearer regex `~` / shell:open-external 길이 캡). v0.18.19 patch 에서 R32 4-에이전트 병렬 QA 결과 P2 5건 + P3 8건 + P4 12건 + P5 8건 — 같은 v0.18.19 release 자산을 누적 빌드로 3차 덮어쓰기 (Q&A cross-session 토큰 contamination / 프롬프트 인젝션 summary+assistant / PDF parse 오류 banner 경로 누출 / OCR 클라우드 abort 미전파 / CI audit step `if: always()` + Vision stale enrichment / 테마 localStorage drift / MarkdownErrorBoundary reset / OCR 메모리 캡 / MAX_LINE_SIZE silent skip / lockfile `packages[""]` 검증 / audit JSON 단일 spawn 통합 / ollama PowerShell quote helper + 9 case 단위 테스트 + handleSummarize docId guard / appendQaStream isQaGenerating 가드 / enrichedPageTexts version counter / clientRef ownership / taskkill SIGKILL fallback / will-redirect 엄격화 / generate placeholder controller / req.setTimeout settled / i18n hasOwnProperty + 미정의 키 fallback / ResizeHandle Home/End ARIA 정합 / safe-markdown 헤딩·blockquote citation / vitest pool 'forks' + Vitest 4 마이그 / ai-client.test timer 마진 / release.yml fail-fast: false / postbuild cmap smoke check). 그 후 R33 4-에이전트 QA 가 R32 도입 코드에서 4건의 회귀를 검출 — R34 P1 으로 정리 (MarkdownErrorBoundary 비교 대상을 children identity 에서 fallbackText 문자열로 교체 / `generate()` placeholder leak try-catch cleanup / will-redirect 의 file:// 비교를 `pathToFileURL().href` 표준 URL 로 / CI audit step 이 `npm ci` 실패 후 fire 시 `[ -d node_modules ]` 가드 + `j.error` 분기), R34 P2 로 커버리지 보강 + 동반 P4 (`VALID_SETTINGS_KEYS` 단일 출처 모듈 분리 / `enrichDocumentWithImages` pure helper 분리 / preload contextBridge shape snapshot 정적 검사 / i18n `hasOwnProperty` + `=== undefined` AND / pdf-parser OCR per-page abort listener race 차단 / preload `ai.abort` 반환 타입 `error?` 정합 / postbuild SMOKE_FILES 에 `Adobe-CNS1-UCS2.bcmap` 추가). 동일 v0.18.19 release 자산을 누적 빌드로 **5차** 덮어쓰기, Critical 34R 연속 zero. 이후 v0.18.23 R37 에서 CI 커버리지 게이트를 `coverage` 잡으로 실제 강제(이전엔 `npm run test:coverage` 수동 실행 시에만 적용되어 회귀가 CI 를 silent 통과)하고, test/release 워크플로의 Node 를 20.11 → 22 로 정렬(20.11 EoL 2026-04). 4-에이전트 병렬 QA 에서 Critical/High 0건, Critical 37R 연속 zero. 이후 R38~R40 4-에이전트 병렬 QA 에서도 Critical/High 0건(40R 연속 zero) — v0.18.26 에서 `ai:check-available` 의 SSRF 포트-스캔 오라클을 차단(renderer 전달 URL 대신 설정 store 의 정규 URL 만 사용)하고, electron 을 41.6.1→41.7.1(Chromium 보안 롤업)로 올리며 `npm audit fix` 로 dev 의존성 취약점 6건을 해소(npm audit 0). v0.18.27 에서 세션 영속화 기능을 PDCA plan-plus→design→do(4 모듈)→check(Match Rate 100%) 사이클로 완결. 이후 v0.19.0 R41 4-에이전트 병렬 QA 가 세션 영속화 신규 코드에서 디스크 세션 손상 High 1 + Important 5 (summaryType↔content 불일치 / stale index.bin / persist load-merge-save 레이스 / restoredSession provider stale 스냅샷 / meta 무검증 / RecentDocuments mountedRef)를 검출·수정해 기능을 안정화 마일스톤으로 승격, v0.19.1 R42 에서 manifest 엔트리 견고성(손상 엔트리 정규화) + UI 에러 수렴(드래그-드롭 배너 / 최근목록 삭제 피드백) Important 1 + Minor 4 정리. v0.19.x 전 구간 Critical/High 연속 zero(R42 까지 42R) 유지.
- **세션 영속화 + RAG 인덱스 캐싱 (v0.18.27, v0.19.0 안정화)** — 문서 콘텐츠 해시(SHA-256) 기준으로 요약·Q&A·파싱 텍스트는 JSON, 임베딩 인덱스는 Float32 바이너리 블롭으로 분리해 `userData/sessions/` 에 영속화(원자적 tmp→rename). 같은 PDF 재오픈 시 해시 매칭으로 복원하고, 임베딩 모델·차원이 일치하면 인덱스를 역직렬화해 **재임베딩·재요약 호출 0**. 복원↔자동 빌드 경합은 `sessionRestorePending` 게이트 + `restoredSession` 마커로 차단. LRU(최대 30개/200MB) 자동 정리, 콘텐츠/모델/차원 변경 시 캐시 안전 무효화. 네이티브 의존성 0 유지(SQLite 미도입). `file:open-path` 는 `file:open-pdf` 와 동일 보안 가드(.pdf 확장자·심볼릭링크 거부·100MB 캡)로 최근목록 재오픈 시 임의 파일 읽기를 차단. v0.19.0~v0.19.1 에서 손상 내성을 강화 — blob 없는 재저장 시 stale `index.bin` 을 제거해 차원 불일치 복원·LRU byteSize 과소계상을 막고, 렌더러 제공 meta 및 디스크 manifest 의 개별 엔트리를 모두 서버측 정규화(길이 캡 + `Number.isFinite` + 비문자열 `lastAccessed` epoch 폴백)해 부분 쓰기/외부 편집으로 손상된 매니페스트가 최근목록·통계를 크래시시키거나 200MB 캡을 무력화하지 못하도록 차단
- **페이지 인용 + 사이드 PDF 뷰어 (v0.17.0)** — 요약/Q&A 답변의 각 핵심 사실에 출처 페이지 `[p.N]` 자동 생성, 클릭 시 우측 패널에서 해당 페이지 즉시 확인. RAG 청크에 page 메타데이터 전파 + LLM 프롬프트 CITATION_RULES(5 언어) 주입 + pdfjs-dist lazy 뷰어 + react-markdown text-block 오버라이드로 구현. v0.17.1 에서 단락별 inline 라벨로 인용 빈도 대폭 향상
- **가로 리사이즈 핸들 (v0.17.2)** — PDF 뷰어 패널 열렸을 때 중앙 구분선 드래그로 좌/우 비율 20~80% 자유 조정. Pointer + 키보드(← → Home End) + ARIA (`role="separator"`, `aria-valuenow`) + localStorage 영속화. PDF 는 `ResizeObserver` + 200ms debounce 로 자동 재렌더
- **인용 후처리 정규화 (v0.17.1)** — LLM 이 간혹 생성하는 괄호 감싸기 `([p.5])` 나 독립 목록 항목 `- [p.44]` 을 자동으로 본문 문장 끝에 부착
- **답변 자동 검증 (v0.18.0)** — Q&A 답변 초안을 문장 단위(다국어 종결부호 인식, mixed-CJK 분리 v0.18.8)로 분할 → 각 문장의 코사인 유사도(top-1)를 PDF 임베딩에 대조 → weakCount/weakRatio/avgScore 임계 초과 시 LLM 으로 한 번 더 refine. 단일 boilerplate 약문장은 허용해 refine 비용 최적화 (v0.18.3)

---

## 문제 해결 — 버전별 수정 이력 포함 (구 README 원문)

## 문제 해결

| 증상 | 해결 방법 |
|------|----------|
| Ollama 설치 실패 | [ollama.com](https://ollama.com)에서 수동 설치하거나, 설치 마법사의 "취소하고 다른 Provider 사용" 버튼으로 Claude/OpenAI 전환 |
| 한국어 요약 품질이 낮음 | 설정에서 gemma3 또는 exaone3.5 모델이 선택되어 있는지 확인해보세요 |
| 요약이 느림 | 설정에서 경량 모델(phi3 등)로 변경하거나 청크 크기를 줄여보세요 |
| PDF 텍스트 추출 불가 | 설정에서 "스캔 PDF OCR"이 활성화되어 있는지 확인하세요. Vision 모델(llava, Claude, GPT-4o)이 필요합니다 |
| OCR 결과가 부정확함 | Ollama llava는 한국어 정확도가 낮습니다. Claude 또는 OpenAI로 전환하면 정확도가 크게 향상됩니다 (+ 배치 크기도 3→8로 증가) |
| OCR이 너무 오래 걸림 | 진행 중 화면의 "■ 취소" 버튼을 눌러 중단할 수 있습니다. 클라우드 provider 로 전환하면 더 빠른 throughput 을 얻을 수 있습니다 |
| PDF가 500페이지 초과 | 수동으로 문서를 분할한 후 다시 업로드해주세요. 자원 폭주 방지를 위해 상한이 적용됩니다 |
| 이미지 분석이 안 됨 | Ollama 사용 시 llava 등 Vision 모델이 필요합니다. 설정에서 모델을 설치해주세요 |
| API 키 오류 | 설정에서 API 키가 올바른지 확인. Claude: `sk-ant-...`, OpenAI: `sk-...` |
| Claude/OpenAI 사용 불가 | API 키를 먼저 저장한 후 Provider를 선택해주세요 |
| 요약에 "잘 정리해주셨네요" 같은 문구가 나옴 | v0.10.0에서 프롬프트 강화 + 후처리 필터로 자동 제거됩니다 |
| Q&A에서 답변을 못 함 | RAG 배지가 없으면 `ollama pull nomic-embed-text`로 임베딩 모델을 설치하세요. 키워드 모드에서는 질문에 구체적 용어를 포함해주세요 |
| RAG 인덱싱이 안 됨 | 첫 실행 셋업을 완료했는지 확인하세요 (nomic-embed-text 자동 설치). 수동 설치: `ollama pull nomic-embed-text` |
| 모델 추가 후 선택한 모델이 바뀜 | v0.8.2 이상에서 수정됨 — 모델 추가 시 기존 선택이 유지됩니다 |
| 파싱 중 다른 파일 드롭이 무시됨 | v0.16.2 에서 abort-replace 패턴 적용 — 새 파일이 즉시 우선권을 갖습니다 |
| 청크 크기 입력이 한 글자씩 거부됨 | v0.16.2 에서 수정됨 — 타이핑 중에는 자유롭게 입력하고 blur 시 1000–16000 범위로 자동 보정됩니다 |
| 설정에서 언어를 바꿔도 일부 문구가 안 바뀜 | v0.16.2 에서 전체 UI 반응형 전환 — `tr()` 훅 기반으로 렌더 즉시 반영 |
| API 키 삭제 후에도 Claude/OpenAI 모델이 잔존 | v0.16.2 에서 수정됨 — 키 삭제 시 Ollama + 설치된 모델로 자동 전환 |
| 요약 복사 버튼이 동작하지 않음 | v0.16.2 에서 `clipboard-sanitized-write` 권한 명시 허용으로 해결 |
| 화면 오류로 앱이 멈춤 | v0.16.2 에서 ErrorBoundary "다시 시도" 버튼 제공 — 재시작 없이 복구 시도 가능 |
| 요약에 인용이 1개만 나옴 | v0.17.1 에서 단락별 inline 페이지 라벨로 개선 — 각 핵심 사실마다 인용 생성 |
| 요약에 `([p.5])` 같은 괄호 감싸기나 독립 라인 `- [p.44]` 가 나옴 | v0.17.1 후처리 정규화로 자동 정리됨 — 괄호 제거 + 이전 문장 끝에 부착 |
| PDF 뷰어가 너무 크게 표시됨 (좁은 패널) | v0.17.1 에서 수정 — 컨테이너 너비 기반 동적 scale 로 자동 fit |
| PDF 뷰어 패널 크기를 바꾸고 싶음 | v0.17.2 신규 — 중앙 구분선 드래그 또는 키보드 (Tab 포커스 후 ← → Home End) 로 20~80% 조정 |
| 리사이즈 후 PDF 가 늘어난 상태로 남음 | v0.17.2 에서 `ResizeObserver` 로 자동 재렌더 — 드래그 종료 200ms 후 새 scale 로 다시 그려짐 |
| Q&A 답변에서 환각이 자주 보임 | v0.18.0 답변 자동 검증으로 약한 근거의 문장 다수 발견 시 LLM 재정리. 비활성화하려면 설정에서 "답변 검증" 토글을 끌 수 있습니다 |
| 답변이 두 번 생성되는 듯한 지연이 있음 | v0.18.0 검증 후 refine 트리거 시 한 번 더 LLM 호출이 발생합니다. 단일 약문장은 허용(v0.18.3)되어 대부분의 답변에서는 한 번에 끝납니다 |
| 한·영 섞인 답변에서 환각이 한 문장으로 합쳐져 검출이 안 됨 | v0.18.8 에서 수정 — `splitIntoSentences` 가 Latin 종결부호 직후 공백 없이 CJK 가 따라오는 mixed 케이스도 분리합니다 |
| 임베딩 모델을 바꾼 뒤 모든 Q&A 답변이 두 번씩 생성됨 | v0.18.25 에서 수정 — 인덱스를 빌드한 임베딩 모델과 현재 검증 임베딩 모델의 차원이 다르면 RAG 검색이 항상 빈 결과를 반환해 모든 문장이 약문장으로 오분류되고 refine 이 매번 강제 트리거되던 문제. 차원 불일치 시 검증을 건너뛰고 초안을 그대로 유지하는 fail-safe 가드를 추가했습니다 |
| 같은 PDF를 다시 열면 처음부터 다시 요약·인덱싱됨 | v0.18.27 세션 영속화 — 동일 콘텐츠 문서는 요약·Q&A·검색 인덱스가 자동 복원됩니다. 임베딩 모델이 일치하면 재임베딩 없이 즉시. 끄려면 설정 → "세션 데이터" 토글을 해제하세요 |
| 최근 문서 목록에서 열었는데 원문 PDF 뷰어가 안 뜸 | v0.18.27 — 콘텐츠 해시로 식별하므로 요약·Q&A 분석은 복원되지만, 원본 파일이 이동/삭제되었으면 PDF 뷰어 렌더는 비활성화됩니다(분석은 그대로 사용 가능). 원본을 다시 열면 뷰어도 복구됩니다 |
| 저장된 세션이 디스크를 너무 많이 차지함 | v0.18.27 — LRU 로 최대 30개/200MB 까지만 보관하고 초과 시 가장 오래된 것부터 자동 삭제됩니다. 설정 → "세션 데이터" 에서 현재 용량 확인 및 "전체 비우기" 가능 |
| 복원한 요약 탭의 라벨과 실제 내용이 다름 | v0.19.0 에서 수정 — 특정 요약 유형이 저장돼 있지 않을 때 다른 유형으로 대체 표시하면서 라벨은 그대로 두던 문제(예: "키워드" 탭에 전체 본문). 대체 시 실제 유형으로 라벨링하고 잘못된 키로 자동저장되지 않도록 했습니다 |
| 세션 데이터가 손상돼도 앱이 멈추지 않게 하려면 | v0.19.0~v0.19.1 에서 강화 — 부분 저장/외부 편집으로 manifest 항목이 손상돼도 최근 문서 목록·용량 통계가 크래시하지 않고 손상 항목만 안전하게 무시·정리합니다(별도 조치 불필요) |
| 인스톨러가 변조됐는지 확인하고 싶음 | v0.18.8 신규 — 릴리즈 페이지의 `SHA256SUMS-windows.txt` 또는 본문 해시와 비교하거나, `gh attestation verify` 로 Sigstore provenance 를 검증할 수 있습니다 |
| macOS 다운로드가 보이지 않음 | v0.18.9 부터 코드사인/공증 자격이 갖춰지기 전까지 dmg 출시를 일시 중단했습니다 (사용자가 `xattr -d` 로 검역을 우회해야만 실행 가능한 unsigned 인스톨러 출시를 막기 위한 결정). 자격 등록 후 빠르게 복원되며, 그동안은 소스에서 `npm run package` 로 직접 빌드해 사용하실 수 있습니다 |
| 대용량 PDF 에서 메모리 사용이 폭주함 | v0.18.9 에서 수정 — 페이지 이미지 추출 캡(최대 50장)이 배치 동시성으로 우회되던 문제를 해결. 페이지 promise 진입 시점과 push 직전 2단계에서 잔여 슬롯을 재확인하여 한 번에 수십 장씩 base64 변환 중 OOM 가능성을 차단 |
| 요약·Q&A 를 조기 중단하면 토큰 listener 가 일정 시간 남아 있는 듯한 동작 | v0.18.9 에서 수정 — `ai-client` 의 listener/timer 등록을 `try/finally` 안으로 이동해, `generate()` 동기 throw 나 등록 도중 예외가 발생해도 unsub/`abort` 가 반드시 실행되도록 보장 |


---

## 보안 설계 — 버전별 수정 이력 포함 (구 README 원문)

| 위협 | 대응 |
|------|------|
| API 키 탈취 | `safeStorage` (OS 키체인) 암호화, Renderer에 키 미전달, 프로세스 메모리 캐시로 복호화 비용 최소화 |
| Ollama SSRF | localhost만 허용 (`validateOllamaUrl`), http/https만 허용 |
| SSRF 포트-스캔 오라클 (v0.18.26) | `ai:check-available` 가 renderer 전달 URL 을 그대로 신뢰하면 손상된 렌더러가 임의 localhost 포트를 프로브하는 오라클이 됨(host/protocol 은 검증되나 port 미검증). 설정 store 의 정규 URL 만 사용하도록 전환해 per-call 포트 스윕 차단 (embeddings/vision 핸들러와 동일 패턴) |
| 세션 경로 traversal (v0.18.27) | 세션 저장 디렉토리를 콘텐츠 해시로 식별 — `docHash` 를 `/^[a-f0-9]{64}$/` 화이트리스트로 강제해 `..` 등 경로 조작 차단. `file:open-path` 최근목록 재오픈은 `.pdf` 확장자·심볼릭링크 거부·100MB 캡으로 임의 파일 읽기 차단. 세션 데이터에 API 키 미포함 |
| PDF 드롭 경로 조작 | `will-navigate` 차단, `file://` + `.pdf` 확장자만 허용, `lstat` 심볼릭 링크 거부 (악성 `.pdf` 링크가 시스템 파일 가리키는 공격 차단) |
| IPC 입력값 조작 | 모든 IPC 핸들러에서 타입/범위/길이 검증, 공유 상수 모듈로 main/renderer drift 방지 |
| 외부 URL 열기 | 정확 호스트명 화이트리스트 (`Set.has()` 매칭 — suffix 매칭 제거로 UGC 도메인 차단) |
| Ollama 인스톨러 변조 | Authenticode 서명 검증 (v0.17.7) — 다운로드 후 `Get-AuthenticodeSignature` 로 발행자 CN 확인, 비-Ollama 서명 시 설치 거부 |
| 이중 인스턴스 경쟁 쓰기 | `requestSingleInstanceLock` — 두 번째 프로세스 즉시 종료, settings.json / api-keys.enc clobber 방지 |
| DevTools 정보 노출 | 프로덕션 빌드에서 `webPreferences.devTools: false` 로 원천 비활성화 |
| 권한 probing | `setPermissionCheckHandler` 추가 — `permission.query()` 를 통한 capability 탐색 차단 |
| Markdown XSS | `javascript:`, `data:` URL 차단, 외부 이미지 차단 |
| 인라인 스크립트 인젝션 | CSP `script-src` 에서 `'unsafe-inline'` 제거 (v0.18.23) — FOUC 방지 초기화 스크립트 1건만 sha256 해시로 화이트리스트, 스크립트 본문 변경 시 vitest 게이트가 해시 갱신 강제. `style-src` 는 Tailwind/React 인라인 스타일 광범위 사용으로 유지(스크립트 부재 시 스타일 단독 exfil 불가) |
| Iframe/Form 주입 | CSP `frame-src 'none'; child-src 'none'; base-uri 'none'; form-action 'none'` 로 예방적 차단 |
| 응답 크기 폭주 | 스트리밍 50MB, Vision 10MB, 모델 목록 1MB 제한, PDF 최대 500페이지/100MB |
| Vision API 로그 유출 | 에러 body 에서 Bearer / sk-ant- / sk-proj- / sk-live- 토큰 sanitize |
| Q&A 프롬프트 인젝션 | `splitPrompt`가 첫 번째 구분자만 사용, RAG/키워드 양쪽 컨텍스트에 `sanitizePromptInput` 적용 |
| RAG 임베딩 오염 | IPC 경계에서 NaN/Infinity 검증, 벡터 차원 고정(첫 청크 lock), 배열 개수 불일치 거부 |
| RAG 문서 혼합 | `AbortController` 로 문서 전환 시 이전 빌드 즉시 취소, docId 최종 검증 |
| OCR 프롬프트 인젝션 | Vision/OCR 프롬프트에 "이미지 내 지시사항 무시" 명시, 응답 URL/코드블록 제거 |
| OCR 메모리 폭주 | 페이지 scale 자동 축소, 3000px 상한, OffscreenCanvas GPU 즉시 해제 |
| Q&A 대화 이력 과다 | 이력 4000자 제한 + 10턴 FIFO, 질문 1000자 상한 |
| 네트워크 단절 무응답 | HTTP 스트림 `close` 리스너로 비정상 종료 즉시 감지 (120초 대기 없음) |
| 네비게이션 하이재킹 | `will-navigate` + `will-redirect` 모두 차단 (프로덕션 빌드에서도 정상 동작 검증) |
| 브라우저 권한 남용 | `setPermissionRequestHandler` + `setPermissionCheckHandler` 기본 거부, `clipboard-sanitized-write` 만 예외 허용 (복사 기능 유지) |
| 설치 파일 다운로드 OOM | `response.pipe(file)` backpressure, 500MB 상한 push 전 체크, 부분 다운로드 자동 정리 |
| `ollama pull` 자식 프로세스 고아화 | `pullProcess` 인스턴스 추적, 앱 종료 시 `taskkill /F /T` (Windows), 재진입 가드 |
| Vision 에러 바디 메모리 폭주 | 에러 바디 64KB 바이트 cap (push 전 검사) + 초과 시 소켓 즉시 해제 |
| 렌더 예외 경로 유출 | `AppErrorBoundary` 에서 홈 디렉토리 경로(`C:\Users\...`, 슬래시형 `C:/Users/...`, `/Users/...`, `/home/...`)를 `~`로 치환 후 500자 truncate (v0.18.23 슬래시형 Windows 경로 보강 — Node/pdf.js 정규화 경로의 드라이브 레터 잔존 차단) |
| 악성 파일 전량 로드 유도 | `PdfUploader` 가 `file.slice(0,5)` 로 `%PDF-` 매직바이트만 먼저 검사 — 전량 메모리 로드 전에 거부 |
| UTF-16 surrogate pair split | 청커·RAG 오버랩 모두 codepoint 단위 분할 (이모지/확장 CJK 안전) |
| 프롬프트 인젝션 (URL scheme) | Markdown allowlist: `https/http/mailto/#`, blocklist: `javascript:`/`data:`/`vbscript:`/`file:` |
| 인스톨러 변조 감지 (v0.18.8) | 빌드 산출물에 SHA-256 해시 자동 첨부 + Sigstore `attest-build-provenance` 발급 — `gh attestation verify` 로 빌드 출처 검증 가능 |
| Supply chain (CI 주입, v0.18.8) | GitHub Actions 의 third-party action (`actions/checkout`, `setup-node`, `softprops/action-gh-release`, `attest-build-provenance`) 을 모두 SHA pin — maintainer 계정 탈취 시 임의 코드 주입 차단 |
| 빌드 비결정성 (v0.18.8) | CI 가 `npm install` 대신 `npm ci` + lockfile 동기화 사용 — 동일 태그에서 transitive dep 변동으로 인한 NSIS/asar 해시 표류 차단 |
| Array OOB 회귀 (v0.18.8) | TypeScript `noUncheckedIndexedAccess: true` — 배열 인덱싱 결과를 `T \| undefined` 로 좁혀 컴파일 타임에 OOB 류 결함 차단 |
| Hallucination (v0.18.0) | Q&A 답변을 문장 단위로 분할 → RAG 인덱스 코사인 유사도 평가 → 약문장 다수 시 LLM 재정리. 다국어 종결부호 인식 + Latin/CJK mixed 경계 분리(v0.18.8) |
| 이미지 추출 OOM (v0.18.9) | `MAX_TOTAL_IMAGES=50` 캡이 배치 병렬 promise 들 사이에서 우회되던 race 를 수정 — 진입 시점과 push 직전 2단계 잔여 슬롯 검사로 한 번에 수십 장씩 base64 변환되는 폭주 차단 |
| IPC listener leak (v0.18.9) | `ai-client.summarize` 의 `onToken`/`onDone`/timer 등록을 `try/finally` 안으로 이동 — `generate()` 동기 throw 등 등록 도중 예외 발생 시에도 unsub 과 서버측 `abort` 가 반드시 호출 |
| CI 회귀 게이트 (v0.18.9) | 모든 workflow job 에 `timeout-minutes` 설정 (hung build 가 360분 burn 하던 가능성 차단), test job 에 Ubuntu+Windows OS matrix 적용 (Windows 경로/pwsh 회귀 사전 차단), `npx tsc --noEmit` 단계 PR/release 양쪽 강제 (strict 옵션 회귀 방지) |
| 미공증 macOS dmg 배포 (v0.18.9) | 코드사인/공증 자격 미구비 상태에서는 `build-mac` job 비활성화 — Gatekeeper 가 차단하는 unsigned dmg 가 사용자에게 배포되어 `xattr -d` 강제하는 상황을 사전 차단 |
| 셸 인용 fragility (v0.18.11) | `package.json` build 스크립트의 인라인 `node -e "..."` heredoc 을 `scripts/postbuild.mjs` 로 분리 — Windows PowerShell 인용 처리 표면 제거 + pdfjs-dist cmaps 경로 변경 시 진단 메시지 노출 |
| 알려진 취약점 가시성 (v0.18.11) | `test.yml` 에 `npm audit --audit-level=high` advisory 단계 추가 — 알려진 vulnerable 의존성(`vite`, `postcss`, `xmldom`, `ip-address` 등 dev-only)이 PR/push 마다 가시화되도록 함 (빌드는 막지 않는 advisory 출력) |
| GitHub Actions Node 20 deprecation (v0.18.11) | `actions/checkout` v4.2.2 → v6.0.2 / `actions/setup-node` v4.4.0 → v6.4.0 으로 SHA pin 갱신 — 2026-06-02 강제 마이그레이션 시한 이전에 Node.js 24 호환 메이저로 이전 |
| contributor 환경 ABI/lockfile drift (v0.18.11) | `package.json` 에 `engines: { node: ">=20.10 <23", npm: ">=10" }` 추가 — electron 41 node-gyp ABI 불일치나 npm v9 lockfile 포맷 차이로 인한 silent failure 사전 차단 |
| API 키 캐시 prototype pollution (v0.18.12) | `apiKeysCache` 를 `Object.create(null)` 위에 알려진 provider 키(`ollama`, `claude`, `openai`)만 화이트리스트 복사 — 디스크 변조 JSON 의 `__proto__` 키가 Object.prototype 을 오염시키는 경로 차단 |
| 임베딩 비용 amp DoS (v0.18.12) | `ai:embed` 핸들러에 `MAX_CONCURRENT_EMBED_REQUESTS=4` 캡 도입 — 손상/폭주 renderer 가 OpenAI 토큰 비용을 amp 하거나 Ollama 백엔드를 마비시키는 자기-DoS 경로 차단. 정상 RAG 인덱스 빌드(동시 in-flight 1~2개) 에는 영향 없음 |
| Ollama 인증서 검증 wildcard 오해석 (v0.18.12) | `Get-AuthenticodeSignature -FilePath` → `-LiteralPath` — 임시 경로/사용자명에 `[`, `*`, `?` 가 포함될 때 wildcard 로 해석되어 검증이 잘못된 경로를 보거나 설치가 DoS 되는 견고성 결함 해결 |
| 새 PDF 로드 시 stale 상태 누출 (v0.18.12) | `setDocument(newDoc)` 비-null 분기에서도 `resetSummaryState` 를 호출 — 호출자가 reset 가드를 잊는 새 호출 경로에서도 이전 문서의 `summary`/`qaMessages`/`pdfBytes`/RAG 인덱스가 누출되지 않도록 함 |
| 언어 전환 시 stale 라벨 (v0.18.12) | `ProgressBar` 의 모듈 레벨 `t()` → `useT()` 마이그레이션 — 진행 중 언어를 전환해도 다음 progress 업데이트를 기다리지 않고 즉시 새 언어로 라벨이 재렌더 |
| Markdown 링크 visual spoofing (v0.18.12) | `safe-markdown` 의 href 에 제어문자(`U+0000~U+001F`, `U+007F`) / bidi override(`U+202A~U+202E`, `U+2066~U+2069`) 포함 시 일률 차단 — LLM 응답이 표시 텍스트와 destination 을 시각적으로 위장하는 경로 차단 |
| onDone-후 거절 마이크로태스크 누락 (v0.18.13) | `ai-client.summarize` 의 메인 루프 종료 후 `await resultPromise.then(...)` 로 재확인 — `generate()` 의 거절이 `onDone` 직후 도착할 때 throw 가 동기 실행돼 사용자가 빈/부분 요약을 "성공" 으로 보던 race 차단 |
| 손상된 PDF op 의 페이지 단위 사일런트 손실 (v0.18.13) | `extractPageImages` 의 `argsArray[j]![0]` non-null 단언을 `Array.isArray + typeof` 가드로 교체 — 손상된 op 1개로 해당 페이지 이미지 9장이 silently 손실되던 결함 해결 |
| `activeEmbedRequests` 카운터 leak (v0.18.13) | 카운터 증가를 `try` 블록 안으로 이동 + `counted` 플래그 — controller 등록이 동기 throw 할 경우 카운터가 leak (4회 후 self-DoS) 되던 경로 차단 |
| 임베딩 `requestId` 재진입 시 `ai:abort` 무력화 (v0.18.13) | `registerEmbedRequest`/`unregisterEmbedRequest` 에 controller identity 체크 — 같은 `requestId` 재진입 시 이전 요청의 `finally` 가 새 요청 entry 를 무차별 삭제해 abort 가 작동하지 않던 결함 해결 |
| 제어바이트 정규식 가시성 결함 (v0.18.13) | `safe-markdown` 의 raw 제어바이트 정규식을 `new RegExp(...)` + `String.fromCharCode(...)` 로 교체 — grep 의 binary 분류와 에디터/linter normalization 으로 silently 보호가 사라질 risk 제거 |
| Postbuild 호환성 (v0.18.13) | `engines.node` `>=20.10` → `>=20.11` — `scripts/postbuild.mjs` 의 `import.meta.dirname` 요구를 충족하지 못해 Node 20.10 정확 매칭 시 throw 되던 결함 해결 |
| Packaged build CJK 글리프 (v0.18.13) | `electron-builder.asarUnpack: ["**/cmaps/**"]` 추가 — pdfjs CMap (`.bcmap`) 이 asar 내부에서 fetch 되지 않는 환경에서도 정상 동작하도록 보장 |
| .gitignore tracked+ignored 모순 (v0.18.13) | `CLAUDE.md` 를 `.gitignore` 에서 제거 — 체크인된 문서가 동시에 ignore 돼 contributor 가 `git status` 로 변경을 못 보던 모순 해소 |
| Vitest setup file collision (v0.18.13) | `test/setup.ts` 의 `vi.restoreAllMocks()` → `vi.clearAllMocks()` — file 레벨 mock 의 구현이 매 테스트마다 reset 되어 의도치 않은 collision 가능성 차단 |
| electron-builder schema 미준수 (v0.18.14) | 코멘트성 `//asarUnpack` 키 제거 — electron-builder 26.x 의 strict schema validation 이 알려지지 않은 키(`//` prefix 포함)를 거부해 v0.18.13 빌드가 실패했던 핫픽스 |
| Ollama cold-load 페널티 (v0.18.15, 성능) | `/api/generate` (텍스트 + Vision) / `/api/embed` 3곳 모두 `keep_alive: '30m'` 명시 — 기본 5분 후 모델 unload 로 발생하던 cold-load 페널티(수 초~수십 초) 제거. 한 세션의 청크 요약/통합/Q&A/검증/임베딩 연쇄 호출이 모두 warm cache |
| 단일 808KB renderer chunk (v0.18.15, 성능) | `electron.vite.config.ts` 의 `manualChunks` 로 vendor 분리 — main chunk 808 KB → 304 KB (62% 감소). app 코드 변경 시 vendor cache 유지 |
| 클라우드 Vision 동시성 부족 (v0.18.15, 성능) | `analyzeDocumentImages` provider-aware 동시성 (Ollama 3 / Claude·OpenAI 8) — 이미지 많은 PDF 의 클라우드 분석 시간 ~30-40% 단축 |
| PdfViewer bulk-render 메모리/지연 (v0.18.16, 성능) | sequential bulk render → `IntersectionObserver` 기반 on-demand 큐 (rootMargin '100% 0px' lookahead). 100p PDF 인용 클릭 시 렌더 canvas 가 ~5장만 활성 (기존 100장 대비 95% 감소). 500p PDF 메모리도 방문 페이지 수에 비례 |
| pdf-parser Promise.race 타이머 leak (v0.18.17) | `extractPageImages` 의 5s race timer 가 `getOperatorList()` 가 빨리 resolve 된 후에도 살아남아 200p PDF 기준 200개 pending timer + 200개의 오해 소지 있는 "timeout" 경고가 5초 뒤 폭주하던 leak 차단. `timeoutId` 를 `finally` 에서 `clearTimeout` |
| PdfViewer 리사이즈 후 viewport race (v0.18.17) | 리사이즈로 `renderVersion` 이 증가하면 IO 가 첫 콜백 발화 전 viewport 안 페이지가 빈 placeholder 로 잠시 보이던 race. 컨테이너 + `rootMargin: 100%` 영역과 교차하는 wrapper 들을 IO 와 별도로 즉시 enqueue |
| PdfViewer targetPage 폴링 stuck (v0.18.17) | target wrapper 가 IO viewport 밖이면 폴링이 IO 발화를 헛기다리다 3초 후 placeholder 200px 기준 부정확한 `scrollIntoView` 로 폴백하던 결함. `enqueueRenderRef` 로 enqueue 노출 + 폴링 시작 시 직접 호출 |
| 빈 image name op 1초 낭비 (v0.18.17) | `extractPageImages` 의 R29 가드를 `length > 0` 까지 좁힘 — `page.objs.get('')` 가 callback 미호출로 1s 타임아웃 낭비하던 dead path 사전 거절 |
| package-lock.json root version drift (v0.18.17) | lockfile root 가 `0.18.9` 에 박혀 7 릴리즈 불일치. 향후 contributor 의 `npm ci` 실패 위험. `npm install --package-lock-only` 로 동기화 + version-bump 워크플로에 반영 |
| Workflow node-version drift (v0.18.17) | `node-version: 20` (bare) ↔ `engines >=20.11` 불일치 (미래 cache 가 20.10 으로 떨어지면 violation). `'20.11'` 명시. `test.yml` 의 `npm audit` step 을 `\|\| true` → `continue-on-error: true` 로 교체해 진짜 실행 실패와 advisory 출력 구분 |
| Vision in-flight abort 미배선 (v0.18.18) | `analyzeImage` IPC 체인에 `requestId`/`AbortSignal` 추가 — Stop / 문서 전환 / 타임아웃 시 in-flight Vision (특히 Claude·OpenAI) 호출을 즉시 끊어 토큰 추가 청구 차단. `use-summarize` 가 in-flight requestId 추적 + `isGenerating` false 감지 시 폴링으로 `ai.abort` 전체 호출 |
| 일시 notice 영구 잔류 (v0.18.18) | `setNotice` 후 6초 자동 dismiss + 새 호출 시 이전 타이머 cancel — 다중 파일 드롭 안내 등이 파싱 완료 후에도 화면에 남던 UX 문제 해결 |
| `LOCALHOST_HOSTS` 4곳 drift 위험 (v0.18.18) | `['localhost','127.0.0.1','::1']` 인라인 리터럴 4곳을 `src/shared/constants.ts` 의 `LOCALHOST_HOSTS` + `isLocalhostHost` 헬퍼로 통합. 한쪽만 수정 시 SSRF 우회 발생할 수 있는 drift 위험 차단 |
| Bearer 토큰 redaction 누락 char (v0.18.18) | redaction regex 에 `~` 추가 — RFC 6750 token68 char class 와 일치시켜 토큰 접미부 누출 가능성 차단 (defense-in-depth) |
| `shell:open-external` 입력 길이 무캡 (v0.18.18) | URL parser 진입 전 2048 chars cap — 손상된 renderer 가 multi-MB URL 을 보내 parser 에 부담을 주는 경로 사전 차단 |
| 새 문서 로드 시 이전 페이지 잔존 (v0.18.18 patch) | PdfViewer 의 `pdfBytes` 변경 + `totalPages` 동일 시 React 가 wrapper DOM 을 재사용해 이전 문서 canvas 가 새 문서에 잠시 표시되던 회귀. render effect 진입 시 무조건 canvas 청소로 차단 |
| timedOut 후 summarize 재진입 race (v0.18.18 patch) | timeout 콜백이 abort 한 직후 summarize 가 새 requestId 를 발급하면 abort 가 무력화되던 race. 명시 가드로 즉시 종료 |
| `noticeDismissTimer` HMR 누락 (v0.18.18 patch) | 이전 store 인스턴스의 6초 타이머가 새 store 의 notice 를 잘못 dismiss 시도하던 leak. dispose 콜백에 `clearTimeout` 추가 |
| `ai:analyze-image` requestId 충돌 (v0.18.18 patch) | generate/embed/vision 이 같은 `activeRequests` Map 공유로 requestId 충돌 시 entry leak 가능. Vision 측을 `vision:` prefix 로 namespacing, `ai:abort` 가 양쪽 시도 |
| package-lock.json drift 재발 (v0.18.18 patch) | v0.18.17 가 약속한 자동화가 미구현으로 v0.18.18 도 drift 했던 결함. `test.yml`/`release.yml` 에 lockfile root version 검증 게이트 추가, 미일치 시 빌드 실패 |
| Packaged asar sourcemap 누설 가능성 (v0.18.19) | electron-builder `files` 에 `!**/*.map` negative glob 추가 — 미래에 sourcemap 가 실수로 켜져도 asar 에 누설되지 않도록 안전망 |
| `asarUnpack` glob 과넓음 (v0.18.19) | `**/cmaps/**` → `out/renderer/cmaps/**` 로 좁힘. 미래 의존성이 다른 `cmaps` 디렉터리를 가져와도 과넓게 unpack 되지 않음 |
| postbuild 실패 시 raw stack trace 노출 (v0.18.19) | `scripts/postbuild.mjs` 의 `cpSync` 를 try/catch 로 감싸 ENOENT/EACCES/EEXIST 등의 친절한 메시지 + 재시도 가이드 출력 |
| Switch fallthrough 컴파일 타임 미검출 (v0.18.19) | `tsconfig.json` 에 `noFallthroughCasesInSwitch` 활성 — main 의 settings:set 등 switch 의 fallthrough 가 컴파일 타임에 차단 |
| React 메소드 override 명시성 (v0.18.19) | `tsconfig.json` 에 `noImplicitOverride` 활성 — `Component` 의 state/componentDidCatch/render override 가 명시 키워드 요구. 잘못된 메소드 오버라이드를 컴파일 타임에 차단 |
| `npm audit` advisory 가시성 (v0.18.19) | `test.yml` 의 audit step 결과를 JSON 파싱해 `GITHUB_STEP_SUMMARY` 에 severity 별 카운트 출력. 이전엔 raw 로그에 묻혀 advisory 존재를 인지하기 어려웠음 |
| Q&A cross-session 토큰 contamination (v0.18.19 patch) | 문서 전환 시 `setDocument()` → `resetSummaryState()` 가 store 플래그만 비우고 main 의 in-flight AiClient generator 는 토큰을 계속 yield 하여, 사용자가 새 문서로 빠르게 질문하면 stale 세션 토큰이 새 세션의 `qaStream` 에 인터리브되던 race. `resetSummaryState` 가 in-flight `qaRequestId`/`currentRequestId` 모두에 `ai.abort` 직접 전파하여 root cause 차단 |
| 프롬프트 인젝션 — summary + assistant history (v0.18.19 patch) | `sanitizePromptInput` 이 사용자 질문/refine 질문/RAG 청크에만 적용되고 `[요약 내용]` 의 summary text 와 `formatHistory` 의 assistant 분기는 sanitize 되지 않아, 악성 PDF 가 LLM 을 유도해 답변/요약에 `\n[질문]\n` / `\n---\n` 마커를 포함시키면 후속 턴 프롬프트 구조가 오염되던 indirect prompt injection. 양쪽 모두 sanitize 통과 |
| PDF parse 오류 banner 경로 누출 (v0.18.19 patch) | `AppErrorBoundary` 의 `sanitizeErrorPath` 는 render-time exception 채널만 커버해, App.tsx drop/Ctrl+O 와 PdfUploader 에서 `setError({ message: err.message })` 로 banner 에 들어가는 경로가 pdfjs/main 의 절대경로를 그대로 노출했음. `setError` 자체에 `sanitizeErrorPath` 자동 적용 + `sanitizeErrorPath` 를 `error-sanitize.ts` 로 추출 (store 가 React 트리 미import) |
| OCR 클라우드 abort 미전파 (v0.18.19 patch) | R30 P2 가 `ai:analyze-image` 만 고치고 OCR 경로는 누락되어 클라우드 OCR `BATCH_SIZE=8` 에서 사용자 Stop 클릭이 다음 배치만 차단하고 in-flight 8건 (~90s/call) 의 토큰 청구는 끝까지 진행되던 결함. preload `ocrPage(base64, requestId?)` 시그니처 확장, main `ai:ocr-page` 핸들러에 `vision:` namespacing, `analyzeImageForOcr` signal 수용, pdf-parser per-page requestId + abort listener |
| CI audit step red CI 에서 invisible (v0.18.19 patch) | `npm test` 실패 시 후속 audit step 이 통째로 skip 되어 supply-chain 신호가 `GITHUB_STEP_SUMMARY` 에서 사라지던 결함. `if: always()` 추가하여 test 실패와 독립적으로 항상 출력 |
| Vision partial-failure stale enrichment (v0.18.19 patch) | 이미지 분석이 켜진 채로 모든 이미지가 실패해 `enrichedPagesRef` 가 null 인 경우 이전 run 에서 세팅된 `enrichedPageTexts` 가 store 에 남아 RAG 가 stale enriched 데이터로 검색하던 결함. 명시적 null 세팅으로 raw `pageTexts` 재빌드 강제 |
| 테마 라이브 preview localStorage drift (v0.18.19 patch) | SettingsPanel 라디오만 만져보고 X 로 닫으면 dirty preview 값이 영구 저장되어 settings.json 과 drift 발생. `applyTheme(theme, { persist?: boolean })` 시그니처로 persist 분리, preview 는 `persist:false` |
| MarkdownErrorBoundary latch (v0.18.19 patch) | 스트리밍 중 일시적 마크다운 파싱 오류 한 번으로 `hasError=true` 가 latch 되어 후속 토큰으로 완성된 답변까지 raw-text fallback 유지. `componentDidUpdate` 에서 children 변경 시 reset |
| OCR 클라우드 피크 메모리 (v0.18.19 patch) | `BATCH_SIZE=8` + 3000×3000 캔버스(~36MB RGBA each)가 50–100p PDF (`scale=1.5`) 에서 피크 ~250–300MB 일시 점유로 저사양 노트북 OOM 위험. 50–100p 구간만 BATCH_SIZE=4 로 축소 |
| `streamRequest` MAX_LINE_SIZE silent skip (v0.18.19 patch) | 1MB 초과 라인을 `continue` 로 건너뛰면 손상된 응답이 빈 답변으로 "성공" 보고되어 사용자가 빈 화면만 보던 결함. `safeReject` 로 명시 중단하여 ai-client 가 `streamInterrupted` 로 surface |
| Lockfile drift gate `packages[""]` 미검사 (v0.18.19 patch) | lockfileVersion 3 은 root `version` 과 `packages[""].version` 두 곳에 버전이 박혀 있는데 게이트는 root 만 검사하여 hand-edit 으로 둘이 어긋나면 `npm ci` 가 cache 키 무효화 + 경고를 발생시키는 채로 CI 그린이던 결함. 둘 다 검증 |
| Audit JSON 3× 재파싱 fragility (v0.18.19 patch) | 동일 audit JSON 을 3개 node spawn 으로 재파싱했고 `set +e` 와 결합돼 한 호출이 빈 문자열 반환 시 `[ "" -gt 0 ]` 가 silent 산식 오류 발생. `read HIGH MODERATE LOW <<<` 로 단일 spawn 통합 |
| PowerShell quote escape 테스트 부재 (v0.18.19 patch) | R15 H1 / R28 P2 가 발생했던 영역인데도 escape 로직에 unit test 0건. `ollama-manager.ts` 가 electron 을 import 하여 vitest 직접 import 불가 → helper 를 `src/main/ps-quote.ts` 로 분리 + 9 케이스 단위 테스트 |
| Q&A appendQaStream ghost-token race (v0.18.19 patch) | `clearQaStream` 직후 in-flight 루프가 추가 토큰을 흘려 cancelled placeholder 뒤에 잔여 토큰이 나타나던 race. `appendQaStream` 입구에 `isQaGenerating` 가드 추가 |
| `enrichedPageTexts` length-only fingerprint 충돌 (v0.18.19 patch) | useRagBuilder fingerprint 가 `e${length}` 만 사용해 길이가 같은 두 번째 Vision 패스가 재빌드 트리거 안 되던 결함. store 에 `enrichedPageTextsVersion` monotonic 카운터 추가 |
| `taskkill` 실패 silent 처리 (v0.18.19 patch) | 권한 거부 / AV / PID re-use race 시 ollama 자식 트리가 살아남아 port 11434 squat 하던 silent 결함. 실패 시 `SIGKILL` fallback + `console.warn` 으로 가시화 |
| `will-redirect` file:// 무차별 허용 (v0.18.19 patch) | 임의의 `file://` 리다이렉트를 통과시키던 가드를 정확한 packaged renderer URL 만 허용하도록 좁힘 (defense-in-depth) |
| i18n prototype 누출 (v0.18.19 patch) | `params['toString']` 같은 inherited 속성이 `String(...)` 으로 함수 소스를 템플릿에 주입할 수 있던 경로. `Object.prototype.hasOwnProperty.call` 로 own property 만 허용 |
| i18n production 미정의 키 raw 노출 (v0.18.19 patch) | `app.modelHint` 같은 내부 식별자가 사용자 UI 에 노출되던 결함. 마지막 dot-segment 만 fallback 으로 약화 |
| `ResizeHandle` Home/End ARIA 관례 반전 (v0.18.19 patch) | WAI-ARIA separator 관례 (`Home=MIN`, `End=MAX`) 와 반대로 매핑되어 스크린리더 사용자 예상 동작과 어긋나던 접근성 결함 swap |
| `safe-markdown` 헤딩·blockquote citation 미적용 (v0.18.19 patch) | `## 결론 [p.12]` 같이 헤딩/blockquote 에 인용이 들어간 경우 literal text 로 렌더되어 클릭 불가였음. `h1-h6` + `blockquote` 도 `renderWithCitations` 적용 |
| vitest 멀티 fork stub 충돌 위험 (v0.18.19 patch) | 다수 테스트가 모듈 init 에서 `vi.stubGlobal('window', { electronAPI: ... })` 호출하는데 default pool 의 다중 fork 가 같은 global 을 동시 stub 할 race 위험. `pool: 'forks'` 명시 + Vitest 4 deprecation 정리 |
| `ai-client.test` real timer flake 마진 (v0.18.19 patch) | 5/10/20ms 짧은 setTimeout 이 CI 부하 시 race flake 가능. 50/100ms 로 상향 |
| `release.yml` Ubuntu 플레이크가 Windows cancel (v0.18.19 patch) | `fail-fast: true` 였던 OS matrix 를 `false` 로 — Ubuntu test 한 건의 플레이크가 Windows 빌드를 cancel 해 재태깅이 필요한 비용 차단 |
| postbuild cmap 부분 복사 silent (v0.18.19 patch) | `cpSync` 가 ENOSPC / 중간 실패로 부분 복사된 채 빠져나오면 NSIS 가 깨진 cmap 세트로 패키징되어 사용자가 설치 후에야 CJK 글리프 깨짐을 발견하던 결함. 대표 cmap 3개 (`Adobe-Japan1-UCS2.bcmap`, `Adobe-Korea1-UCS2.bcmap`, `Adobe-GB1-UCS2.bcmap`) 존재 smoke check (R34 P2 에서 `Adobe-CNS1-UCS2.bcmap` 추가 — 번체 중국어 부분 누락 catch) |
| MarkdownErrorBoundary streaming reset thrash (v0.18.19 patch R34 P1) | R32 P2 가 추가한 `componentDidUpdate` 가 `children` identity 를 비교했는데 부모(SummaryViewer / QaChat) 가 매 렌더마다 JSX 로 새 `<ReactMarkdown>` 을 생성 → 매 렌더 reset trigger → 영구 오류 콘텐츠에서 latch ↔ reset thrash 가능. 비교 대상을 `fallbackText` (실제 content 문자열) 로 교체 — 일시 mid-stream 자연 회복은 보존, 매 렌더 reset 만 차단 (R33 Surface 3 P2) |
| `generate()` placeholder leak on sync throw (v0.18.19 patch R34 P1) | R32 P3 가 도입한 placeholder controller 가 `validateOllamaUrl` / `new URL()` / `API_KEY_MISSING` 동기 throw 시 `activeRequests` Map 에 남아 10분 TTL 까지 잔존하던 결함. try/catch + identity 일치 시에만 cleanup (R33 Surface 2 P3) |
| `will-redirect` Windows file:// slash 불일치 (v0.18.19 patch R34 P1) | R32 P3 가 추가한 `file://${path}` (2 슬래시) 가 Electron 의 실제 `file:///${path}` (3 슬래시, RFC 8089) 와 매치되지 않아 항상 false. `pathToFileURL(...).href` 로 표준 file URL 생성 (소문자 드라이브 / UNC / 백슬래시 정규화 함께) (R33 Surface 2 P4) |
| CI audit step `npm ci` 실패 후 거짓 보고 (v0.18.19 patch R34 P1) | R32 P2 가 도입한 `if: always()` 가 `npm ci` 실패 후 audit step 을 실행하는데, `node_modules` 부재 시 npm audit 이 error JSON 을 반환해 이전 파서가 `0 0 0` 으로 떨어뜨려 "취약점 없음" 으로 거짓 보고. 선행 `[ -d node_modules ]` 검사 + `j.error` 분기 + `: "${VAR:=0}"` 디폴트로 가시성 회복 (R33 Surface 4 P3) |
| `VALID_SETTINGS_KEYS` 양곳 drift 위험 (v0.18.19 patch R34 P2) | `main/index.ts` 의 `VALID_SETTINGS_KEYS_SET` (loadSettings 필터) 과 `VALID_SETTINGS_KEYS` (settings:set 검증) 가 별도 리터럴로 유지되어 한쪽만 갱신 시 silent drift 위험. `src/main/settings-keys.ts` 단일 출처 + 6-case drift 가드 (Set/Array 동치, `AppSettings` 타입 subset, `DEFAULT_SETTINGS` 양방향 커버, prototype key 차단, readonly tuple) (R33 Surface 4 P3) |
| Vision partial-failure 계약 단위 미검증 (v0.18.19 patch R34 P2) | R32 P3 의 "이미지 분석 켜진 채 모두 실패 → enrichedPages null → raw pageTexts 재빌드" 정책이 `use-summarize.ts` 내부 헬퍼라 단위 테스트 0건. `src/renderer/lib/enrich-doc.ts` 로 pure 함수 분리 + 11-case 가드 (size=0 ↔ null / size>0 ↔ non-null / 불변식 / mutation 방지) (R33 Surface 4 P3) |
| preload contextBridge IPC channel drift (v0.18.19 patch R34 P2) | `src/preload/index.ts` 가 electron 의존성으로 vitest 직접 import 불가했음. source 텍스트 정적 검사로 expose target / top keys / IPC channel 이름 / 핵심 시그니처 (ocrPage / embed / analyzeImage requestId) / openExternal 가드 / on* listener removeListener 9-case snapshot 가드 (R33 Surface 4 P3) |
| i18n own-undefined "undefined" 렌더 (v0.18.19 patch R34 P2) | R32 P3 의 `hasOwnProperty.call` 전환 후 own property 값이 `undefined` 인 경우 `String(undefined) = "undefined"` 가 UI 에 박혀 사용자가 missing param 임을 식별 못함. `hasOwnProperty` AND `=== undefined` 결합 (R33 Surface 3 P4) |
| pdf-parser OCR signal abort listener race (v0.18.19 patch R34 P2) | `signal.aborted` 체크 직후 `addEventListener('abort', ...)` 등록 전 abort 발화 시 late-attached listener 가 fire 안 해 IPC 가 그대로 진행되며 ~90s 토큰 비용. listener 등록 직후 `throwIfAborted` 재확인 (R33 Surface 2 P4) |
| RAG 청크 멀티페이지 라벨 인용 소실 (v0.18.21 R35) | 멀티페이지 RAG 청크에 범위 라벨 `[p.N-M]` 을 프롬프트에 주입하고 LLM 이 본문 인용 시 단일 `[p.N]` 으로 변환하도록 지시하던 결함. `CITATION_REGEX` 는 단일 라벨만 인식하므로 로컬 소형 모델이 변환 지시를 어기면 인용이 소실됐다. `formatPageLabel` 이 항상 청크 첫 페이지 기준 단일 `[p.N]` 만 방출하도록 변경해 Decision #6 을 코드로 강제 (R34 P3 의 회귀 라운드 catch) |
| 청크 페이지 귀속이 overlap tail 로 끌려가던 오류 (v0.18.21 R35) | RAG 청커가 overlap tail 영역까지 페이지 라벨 좌표 계산에 포함하여, body 가 페이지 N+1 에서 시작해도 tail 한 토큰이 페이지 N 에 닿으면 청크 라벨이 `[p.N]` 으로 잘못 귀속되던 결함. body 좌표 기준으로 전환하여 retrieval 좌표계(overlap 포함) 와 attribution 좌표계(body only) 분리 |
| `appendStream` ghost-token race 비대칭 (v0.18.21 patch R36 P1) | R32 P3 가 `appendQaStream` 입구에 추가한 `isQaGenerating` 가드가 요약 측 `appendStream` 에는 누락. 사용자 Stop → `handleAbort` → `setIsGenerating(false)` 직후 in-flight IPC for-await 가 다음 iteration 의 게이트 전에 토큰을 흘리면 `cleared=false` 로 reset 되어 50ms flush 가 ghost text 를 `summaryStream` 에 잔존시키던 경로. QA 측 패턴을 미러링하여 입구 게이트 대칭화 |
| `setEnrichedPageTexts` reference-equal no-op 미적용 (v0.18.21 patch R36 P2) | R32 P3 의 monotonic version 카운터는 fingerprint 가 길이 같은 두 번째 Vision 패스도 감지하게 했으나, 동일 reference (특히 반복적 null 호출) 도 매번 version 을 bump 하던 잠재 결함. 향후 `useRagBuilder` fingerprint 가 `r` 분기에서 version 을 포함하도록 바뀌면 즉시 false-positive 재빌드. `s.enrichedPageTexts === pages` 일 때 set 자체를 건너뛰는 멱등 가드 추가 |
| `splitIntoSentences` 인용 클러스터 false-positive 검증 (v0.18.21 patch R36 P2) | R35 의 single-label 도입 이후 `[p.5][p.6][p.7]` 같은 연속 인용 토큰이 늘어났는데, `\s+` 정규화 + 종결부호 split 으로 마침표 뒤 인용 클러스터가 별도 fragment 가 되어 15자 필터를 통과 → `verifyAnswerSentences` 의 임베딩 대상이 되며 weak score 를 양산하여 false-positive refine 트리거가 되던 경로. split 전에 `[p.N]` / `[p.N\|quote]` 토큰을 제거하여 본문 의미 기반 검증만 수행 |
| IPv6 loopback `http://[::1]` 가드 mismatch (v0.18.21 patch R36 P3) | WHATWG URL parser 가 `http://[::1]` 의 hostname 을 `[::1]` (괄호 포함) 으로 반환하지만 `LOCALHOST_HOSTS` 는 `::1` (괄호 없음) 만 보유해 IPv6 loopback 이 의도와 달리 차단되던 결함. Top5 #1 (validateOllamaUrl 단위 테스트) 작성 중 발견. `isLocalhostHost(hostname)` 헬퍼가 양끝 `[ ]` 정규화 후 비교하도록 수정하고, 4개 호출 지점(ai-service.validateOllamaUrl, index.ts 의 settings:set / ai:generate / ai:check-available) 을 `LOCALHOST_HOSTS.includes()` 직접 호출 → `isLocalhostHost()` 단일 헬퍼로 통일하여 향후 drift 위험도 함께 차단 |
| R36 P4 cosmetic/documentation 라운드 (v0.18.22) | 런타임 무영향 cleanup 3건: (1) pdf-parser `extractPageImages` 5s 타임아웃이 pdfjs `AbortSignal` 부재로 백그라운드 작업을 실제 취소하지 못하는 한계를 코멘트로 명시 — `Promise.race` 는 결과 selection 만 단축할 뿐 pdfjs 내부 op 파싱은 계속 진행되며 업스트림 abort 지원 도입 전까지 mitigation 영역 밖; (2) `use-summarize` cleanup useEffect 의 의도된 빈 deps 에 `eslint-disable-next-line react-hooks/exhaustive-deps` 가드 — 향후 reactive 외부 상태 추가 시 deps 누락이 stale closure 회귀를 유발할 가능성을 사전 차단; (3) `noticeDismissTimer` / `NOTICE_DISMISS_MS` 모듈 변수를 다른 디바운스 타이머 옆으로 이동 — 시각적 비대칭만 해소 (HMR dispose 핸들러의 closure 동작 동일) |
| isLocalhostHost RFC 3986 strict 정책 (v0.18.22 M1) | R36 P3 직후 24차 QA 라운드에서 발견. `isLocalhostHost('[localhost]')` / `isLocalhostHost('[127.0.0.1]')` 가 `true` 를 반환하던 결함 — RFC 3986 상 `[ ]` 는 IPv6 IP-literal 전용이다. WHATWG URL parser 가 `http://[localhost]` 같은 입력을 throw 하므로 IPC 경계 미도달이지만, 향후 raw-socket 호출자가 추가되면 비표준 입력이 통과하던 잠재 결함. brackets 안 내용에 `:` 이 없으면 즉시 false 반환하도록 strict 가드 추가 — RFC 3986 위반 입력의 fail-fast 차단. constants.test.ts 의 기존 `[localhost] === true` 단언 제거 + 신규 strict 회귀 가드 (5 assertions) 추가 |
| stripCitations 단일 source 통합 (v0.18.22 C-L1) | `use-qa.splitIntoSentences` (R36 P2-b) 의 인라인 strip 정규식 `[^\]]*?` (non-greedy) 과 `citation.CITATION_REGEX` 의 `[^\]]*` (greedy) 비대칭. 정상 입력에서는 `]` 가 종결자라 동일 동작이나, 향후 quote escape 정책 변경 시 silent skew 위험. `citation.ts` 에 `stripCitations(text)` 헬퍼 신규 export 하여 single source 화. g flag stateful lastIndex 누적 방지 위해 매 호출 fresh RegExp 복제 (`parseCitations` 와 동일 dispose 패턴). use-qa 가 헬퍼 호출로 교체, 9건 회귀 가드 추가 |

---

# 2026-12 README 정리에서 옮긴 내용 (v1.13.2 시점 원문)

> README 를 줄이면서 빠진 문단을 원문 그대로 보관합니다. 지금 README 에는 해결 방법과 현재 동작만 남겼고,
> 개발자 가이드는 [DEVELOPMENT.ko.md](DEVELOPMENT.ko.md)로 옮겼습니다. 영문 원문은 같은 시점의 README.md 커밋 이력에 있습니다.
> 아래 수치(테스트 건수 등)와 "이제 ~ / 이전에는 ~" 같은 서술은 v1.13.2 때 기준입니다.

## 설치 안내의 버전별 메모 (구 README 원문)

> **참고**: v1.8.0 이전 릴리즈는 개명 전 이름인 `Local-PDF-Analyzer-Setup-x.x.x.exe` 로 배포되었습니다. 이전 버전을 검증할 때는 그 파일명을 사용하세요.

> **"PDF 자료 분석기"(v1.7.x 이하)에서 올라오실 때**: 개명과 함께 앱 식별자가 바뀌어 새 버전은 기존 앱을 대체하지 않고 **나란히 설치**됩니다. v1.8.1 부터는 세션·설정·컬렉션·저장된 API 키를 **첫 실행 때 자동으로 복사**합니다(옛 데이터 폴더는 그대로 둡니다). 새 앱이 정상인 것을 확인한 뒤 기존 "PDF 자료 분석기" 항목을 제거해 주세요.

> **v1.12 이하에서 올라오실 때**: v1.13.0 에서 기본 로컬 모델이 gemma3 에서 gemma4:e2b 로 바뀌었습니다. 기존 설치는 gemma3 을 그대로 쓰고 새 모델을 받지 않습니다. 바꾸려면 설정 → 모델 관리에서 `gemma4:e2b` 를 설치하고 선택하세요. gemma4 는 Ollama 0.30.9 이상이 필요합니다 — Ollama 가 오래됐다면 다운로드 에러에 그 사유가 표시되며, [ollama.com](https://ollama.com)에서 Ollama 를 업데이트하면 해결됩니다.

> v1.8.0 이전 릴리즈를 검증할 때는 위 명령의 파일명을 `Local-PDF-Analyzer-Setup-x.x.x.exe` 로 바꿔서 사용하세요.

## 스캔 PDF OCR — 측정 출처가 없던 정확도 · 비용 수치 (구 README 원문)

| Provider | OCR 정확도 (한국어) | 비고 |
|----------|-------------------|------|
| **Claude** | 90~98% | 표/수식 구조 인식 포함, API 비용 발생 |
| **OpenAI (GPT-4o)** | 90~95% | 표/수식 구조 인식 포함, API 비용 발생 |
| **Gemini** | 90~97% | 표/수식 구조 인식 포함, 무료 티어 제공 |
| **Ollama (gemma4:e2b, 기본)** | 인쇄체 시험 쪽에서 97~99%¹ | 무료, 로컬 실행. 데스크톱 GPU 로 쪽당 약 1~3초, 데스크톱 CPU 만으로는 쪽당 약 30초 |
| **Ollama (llava)** | 60~75% | 무료, 간단한 영문 PDF에 적합 |

> 스캔 PDF의 페이지 수에 따라 처리 시간과 API 비용이 증가합니다. 50페이지 기준 Claude 약 $0.15~0.30, GPT-4o 약 $0.25~0.50입니다.

## 주요 특징 (구 README 원문)

**분석 품질**
- 한국어 최적화 — 한글 PDF 텍스트 추출 품질 개선, 한글 비율에 따른 청크 자동 조절(지원하는 모든 포맷 공통)
- 깔끔한 요약 — AI가 생성하는 인사말·감상평·대화형 멘트를 프롬프트 제약 + 후처리 필터로 이중 제거
- 대용량 문서 지원 — 긴 문서도 자동 분할 후 배치 병렬 처리, 통합 요약 생성 (최대 500페이지)
- 답변 자동 검증 — Q&A 답변을 문장 단위로 문서 임베딩에 대조, 근거 약한 답변은 자동 재정리
- Word 문서를 작성자가 쓴 그대로 — 문서 자체의 스타일로 제목을 인식하고(한국어판 Word 의 "제목 1" 스타일 포함), 병합된 셀이 제 열을 지킨 채 표가 한 줄로 뭉개지지 않고 표로 전달되며, 작성자가 넣은 쪽나눔·구역 나눔이 한 "페이지"의 경계가 됨
- PowerPoint·한글(HWPX)도 각자의 구조를 지킵니다 — PowerPoint는 슬라이드 단위로 읽어 슬라이드 제목이 그대로 제목이 되고 발표자 노트도 함께 담기며, HWPX 표는 병합된 셀과 열 구성을 지킨 채 실제 표로 전달됩니다(한 줄로 뭉개지지 않음). 알려진 한계: PowerPoint 슬라이드 레이아웃·마스터에만 있는 문구(슬라이드 자체가 아닌)는 읽지 않음, EMF/WMF·TIFF 그림은 Vision 분석 대상이 아님(건너뜀, 움직이는 GIF 는 첫 프레임으로 분석), HWPX 각주·미주·머리말·꼬리말은 추출 텍스트에서 제외, HWPX 수식은 조판된 수식으로 바꾸지 않고 한글 수식 원문 그대로(예: `[수식: {a} over {b}]`) AI 에 전달
- 한글 바이너리(.hwp, HWP 5.x)도 HWPX 와 같은 수준으로 읽습니다 — 본문, 병합 칸을 지킨 표, 글상자, 쪽 나눔, 그림, 수식(한글 수식 원문 그대로), 그리고 문서를 장 단위로 나누는 개요 제목. 열지 않는 것: HWP 3.x 이하("손상"이 아니라 "지원하지 않는 형식"으로 안내), 배포용 문서, 암호가 걸린 파일. 수식 · 개요 제목 · 배포용 문서는 합성 테스트 파일로만 검증했습니다
- 보이지 않는 "생각"에 시간을 쓰지 않습니다 — gemma4 와 qwen3.5 는 Ollama 에서 기본으로 답하기 전에 생각을 하는데, 앱은 그 글을 보여 주지 않으므로 두 모델에서는 끕니다. 실문서 요약 시간이 gemma4:e2b 는 723초 → 408초, qwen3.5:4b 는 1,972초 → 695초로 줄었고, 어느 쪽에서도 원문에 없는 숫자는 나오지 않았습니다

**사용성**
- 실시간 스트리밍 — 요약이 생성되는 즉시 표시, 자동 스크롤 (직접 스크롤하면 멈춤)
- 커스텀 요약 템플릿 — 설정에서 기본 유형과 함께 나만의 이름·프롬프트를 정의; 템플릿마다 단일 패스(빠름) 또는 청크+통합(긴 문서 전체 커버) 처리 방식을 선택, 페이지 인용 유지
- 모든 장시간 작업 취소 가능 — 요약/파싱/OCR 중단, Ollama 설치 중도 취소 후 다른 Provider 전환
- 파싱 중 파일 교체 — 분석 도중 다른 파일을 드롭하면 이전 작업을 자동 취소하고 새 파일로 전환
- 요약 내보내기 — 마크다운, 서식 PDF(네이티브·무의존성), 클립보드 복사. Q&A 답변도 개별 복사 가능
- 전체 문서 검색 — 저장된 모든 문서의 페이지 텍스트·요약·파일명에서 키워드 검색, 하이라이트 발췌 + 원클릭 열기
- 다중 문서 탭 — 여러 문서를 열어두고 전환, 무거운 상태는 활성 문서만 메모리에 유지(전환 시 세션 복원으로 즉시). 컬렉션 모드로 열린 문서들에 걸쳐 한 번에 질문하고 출처를 표기, 묶음을 이름으로 저장하고 통합/비교 요약 생성
- PDF 목차 네비게이션 — 내장 목차가 있는 PDF 문서는 뷰어에 접이식 목차 사이드바가 표시되어 원클릭으로 원하는 섹션으로 점프
- 뷰어 확대·축소 — 상단 버튼·`Ctrl`+휠·`Ctrl`+`=`/`-`/`0` 으로 50~300%, 배율을 바꿔도 보던 위치 유지, 배율은 재시작 후에도 기억
- 요약 마인드맵 — 텍스트/마인드맵 토글로 요약의 제목 계층을(제목이 없는 짧은 요약은 굵은 소제목을, 그것도 없으면 꾸밈 없는 구획 이름과 라벨을) 접을 수 있는 트리로 렌더; 각 노드에 페이지 인용이 `[p.N]` 배지로 붙어 원클릭으로 원문 페이지로 점프(키보드·스크린리더 친화, 외부 의존성 추가 없음)
- 수식 표기 — 요약·Q&A 답변·내보낸 PDF 에서 수식을 조판해 표시. 브라우저 엔진에 내장된 수식 레이아웃을 쓰므로 웹폰트를 내려받지 않고, 스크린리더가 수식의 원본이 아니라 구조를 읽습니다. `$100` 같은 금액 표기를 수식으로 오인하지 않습니다
- 다크모드, 한국어/English 즉시 전환 — 첫 실행 시 OS 언어 자동 감지, 설치 화면 우상단 토글로 바로 변경 가능, 스크린 리더·키보드 접근성

**안정성 · 보안**
- API 키 OS 키체인 암호화 — Main 프로세스에서만 복호화, 화면(Renderer)에 노출되지 않음
- 세션 자동 저장·복원 — 문서 해시 기준 복원, 최대 30개/200MB LRU 자동 정리 (설정에서 끄기/비우기 가능)
- 페이지 단위 손상 복원력 — 깨진 페이지가 있어도 나머지 페이지는 계속 처리
- 렌더 오류 복구 — 예기치 못한 UI 오류 시 "다시 시도" 버튼으로 재시작 없이 복구
- 끊긴 요약 회수 — 모델이 내려가거나 연결이 끊겨 생성이 중단되면, 그때까지 받은 본문을 "부분 저장"으로 남길 수 있습니다. 자동으로 저장하지는 않습니다 — 완성본과 구분되도록 미완성 표식과 함께, 사용자가 누를 때만 저장합니다
- 자동 업데이트 — 시작 시 새 버전을 감지해 클릭 한 번으로 설치. 동의 없이 다운로드하지 않으며, 재시작 전에 작업 중이던 내용을 저장합니다

**품질 보증**
- 단위 테스트 3612건 + Playwright E2E + CI 품질 게이트, 릴리즈마다 4-에이전트 병렬 QA 수행
- 빌드 무결성 — 인스톨러 SHA-256 해시 + Sigstore attestation 자동 게시
- 상세 개선·수정 이력: [docs/HISTORY.md](HISTORY.md)

## 문제 해결 — 버전별 수정 이력 포함 (구 README 원문)

| 증상 | 해결 방법 |
|------|----------|
| Ollama 설치 실패 | [ollama.com](https://ollama.com)에서 수동 설치하거나, 설치 마법사의 "취소하고 다른 Provider 사용" 버튼으로 Claude/OpenAI/Gemini 전환 |
| 요약 시작 버튼이 비활성화됨 | Ollama가 실행 중이 아니거나 설치된 모델이 없습니다 — 버튼 옆 **설정 열기** 링크로 해결하거나 클라우드 Provider로 전환하세요 |
| 한국어 요약 품질이 낮음 | v1.13.0 이전에 설치했다면 아직 gemma3 을 쓰고 있을 가능성이 큽니다 — 설정 → 모델 관리에서 gemma4:e2b(현재 기본 모델)를 설치하고 선택하세요. 실문서 6종에서 gemma4:e2b 는 지어낸 약어 풀이와 되풀이하는 줄이 없었고, gemma3 는 40줄을 되풀이했습니다. 한국어 특화 모델(exaone3.5, 선택 설치)과 클라우드 Provider 도 방법입니다 |
| 요약이 느림 | 이전 설치의 gemma3 을 아직 쓰고 있다면 gemma4:e2b 로 바꿔 보세요 — 같은 문서 6종을 절반 아래의 시간에 요약했습니다(408초 대 871초). 그 밖에는 설정에서 경량 모델(phi3 등)로 변경하거나 청크 크기를 줄여보세요 |
| 요약이 문장 중간에서 끝남 | 모델이 출력 한도에 도달한 경우입니다. 그럴 때는 요약 말미에 그 사실이 표시되므로, 잘린 요약이 완성본처럼 저장되지 않습니다. 설정에서 청크 크기를 줄이거나 출력 한도가 큰 모델을 쓰세요 |
| Ollama 요약이 HTTP 숫자만 남기고 실패 | 이제 실제 사유가 표시됩니다 — 설정에 지정된 모델이 더 이상 설치돼 있지 않거나(`ollama pull <모델>`, 또는 설정 → 모델 관리에서 다른 모델 선택), 모델을 올릴 메모리가 부족한 경우(더 작은 모델을 쓰거나 다른 프로그램을 종료)입니다 |
| PDF 텍스트 추출 불가 | 설정에서 "스캔 PDF OCR"이 활성화되어 있는지 확인하세요. Vision 모델(gemma4, llava, Claude, GPT-4o, Gemini)이 필요합니다 |
| OCR 결과가 부정확함 | Ollama 에서는 llava 대신 gemma4:e2b(기본 모델)를 쓰세요 — llava 는 한국어 정확도가 낮습니다. gemma4 도 가끔 낱말을 비슷한 다른 낱말로 바꿔 읽으므로, 어려운 스캔은 Claude, OpenAI 또는 Gemini 로 전환하세요 |
| OCR이 너무 오래 걸림 | 진행 중 "■ 취소" 버튼으로 중단할 수 있습니다. 클라우드 provider로 전환하면 더 빠릅니다. GPU 없이 하는 로컬 OCR 은 쪽당 약 30초가 걸립니다. Vision 모델이 응답을 멈춘 경우에는 앱이 스스로 포기하므로, 남은 페이지를 끝까지 기다리지 않습니다 |
| 문서가 500페이지 초과 | 수동으로 문서를 분할한 후 다시 업로드해주세요. 자원 폭주 방지를 위해 상한이 적용됩니다 |
| 이미지 분석이 안 됨 | Ollama 에서는 선택한 모델이 gemma4 일 때 그 모델이, 아니면 설치된 Vision 모델(llava 등)이 이미지를 읽습니다. 다른 로컬 모델을 쓰면서 Vision 모델도 없으면 요약에 "이미지 분석을 건너뛰고 텍스트만 요약했습니다" 안내가 뜹니다 — 설정에서 모델을 gemma4:e2b 로 바꾸거나 llava 를 설치하세요 |
| 이미지 분석이 건너뛰지 않고 실패로 표시됨 | Vision 응답이 비어 있거나 프로바이더 안전 필터에 걸린 경우를 이제 알립니다 — 이전에는 그런 이미지가 요약에서 조용히 빠졌고, 그럼에도 요금은 이미 청구된 상태였습니다. 다른 Vision 모델로 바꾸거나 설정에서 이미지 분석을 끄세요 |
| v1.13.0 으로 올린 뒤 PDF 에서 API 사용량이 늘었음 | 이전 버전은 PDF 에서 그림을 한 장도 뽑지 못해, PDF 에서는 이미지 분석이 아무 일도 하지 않았습니다. 이제 동작하며, Claude · OpenAI · Gemini 에서는 그림 한 장이 요금이 드는 Vision 요청 한 건입니다(문서당 최대 50건). 스캔한 쪽(400만 픽셀 이하)은 OCR 과 함께 이미지 설명도 받습니다. 원하지 않으면 설정에서 **이미지 분석** 을 끄세요 |
| 업데이트했는데 여전히 gemma3 을 씀 | 의도된 동작입니다 — 기존 설치는 쓰던 모델을 유지하고, 새 기본 모델(4.6GB)을 강제로 받지 않습니다. 바꾸려면 설정 → 모델 관리에서 `gemma4:e2b` 를 설치하고 선택하세요 |
| 모델 다운로드가 실패함 | 이제 Ollama 가 알려 준 사유가 에러에 함께 표시됩니다. gemma4 는 Ollama 0.30.9 이상이 필요하므로, 사유가 Ollama 버전이 오래됐다는 내용이면 [ollama.com](https://ollama.com)에서 업데이트한 뒤 다시 시도하세요. 디스크 공간(기본 구성 약 5GB)과 네트워크도 확인하세요. 모델 하나의 다운로드는 최대 45분까지 기다립니다 |
| 마인드맵이 비어 있음 | 마인드맵은 요약의 제목으로, 제목이 둘 미만이면 굵은 소제목으로, 굵은 구조도 없으면 꾸밈 없는 구획 이름(바로 뒤에 목록이 오는 `Key concepts:`)과 `이름: 내용` 꼴의 목록 항목으로 그립니다. 줄글로만 쓰였거나 문장만 나열한 평평한 목록인 요약에는 셋 다 없습니다 — 다시 요약하거나 구조를 잡아 쓰는 모델을 쓰세요. v1.13.1 까지는 꾸밈 없는 꼴을 읽지 않아, 구획 이름을 굵게도 `#` 로도 쓰지 않는 gemma4:e2b 의 영어 요약에서 마인드맵이 비거나 항목이 하나뿐이었습니다 — 그 뒤 버전으로 업데이트하세요. gemma3 는 절반쯤 구조를 잡았습니다 |
| API 키 오류 | 설정에서 API 키가 올바른지 확인. Claude: `sk-ant-...`, OpenAI: `sk-...`, Gemini: `AIza...` |
| Claude/OpenAI/Gemini 사용 불가 | API 키를 먼저 저장한 후 Provider를 선택해주세요 |
| 설정에 "키 확인 불가"가 표시됨 | 그 순간 키 파일을 읽지 못한 상태입니다 — 보통 백신이나 검색 인덱서가 파일을 잠깐 잡고 있는 경우입니다. 키가 사라진 것이 아니므로 잠시 후 설정을 다시 열면 됩니다. 잠긴 파일이 "키 미저장"으로 보이지 않도록 일부러 구분해 표시합니다 |
| Gemini에서 "응답이 차단되었습니다" 에러 | Gemini 안전 필터가 문서 내용을 차단했거나 출력 한도를 초과한 경우입니다. 다른 모델(gemini-2.5-pro 등)로 바꾸거나 문서를 분할해보세요 |
| Gemini "요청 한도를 초과했습니다 (rate limit)" | 무료 티어는 분당 요청 수 제한이 낮습니다. 앱이 자동으로 동시 요청을 줄이고 최대 2회 재시도하지만, 계속 발생하면 잠시 후 다시 시도하거나 이미지가 많은 문서는 이미지 분석을 끄고 사용해보세요 |
| Q&A에서 답변을 못 함 | RAG 배지가 없으면 `ollama pull nomic-embed-text`로 임베딩 모델을 설치하세요. 키워드 모드에서는 질문에 구체적 용어를 포함해주세요 |
| RAG 인덱싱이 안 됨 | 첫 실행 셋업을 완료했는지 확인하세요 (nomic-embed-text 자동 설치). 수동 설치: `ollama pull nomic-embed-text` |
| 헤더에 "검색 인덱스가 임베딩 모델과 맞지 않는다"고 표시됨 | 인덱스가 지금 쓰는 것과 다른 임베딩 모델로 만들어진 상태입니다(보통 앱을 켜둔 채 Ollama 임베딩 모델을 설치·삭제한 경우). 문서를 다시 열면 현재 모델로 인덱스가 재생성됩니다 |
| 의미 검색에서 일부 문서가 제외됐다고 표시됨 | 그 문서들의 검색 인덱스가 손상되었거나 없는 상태입니다(저장이 중간에 끊겼거나 앱 밖에서 파일이 지워진 경우). 이전에는 아무 안내 없이 결과에서만 빠져 "관련 내용이 없다"로 읽혔습니다 — 해당 문서를 다시 열면 인덱스가 재생성됩니다 |
| 일부 페이지가 요약·검색에서 빠짐 | 표지에만 텍스트 레이어가 있는 스캔 문서는 나머지 페이지의 텍스트 추출이 비어 있을 수 있습니다. 설정에서 "스캔 PDF OCR"을 켜고 문서를 다시 열어보세요. 이 경우 텍스트를 추출하지 못한 페이지가 안내됩니다 |
| Ollama 주소를 저장할 때 거부됨 | 주소는 스킴을 포함한 전체 URL이어야 합니다(예: `http://localhost:11434`). 저장 시점에 검증합니다 — 이전에는 잘못된 주소도 저장된 것처럼 보이고, 이후 모든 요청이 실패하는데 상태바는 "연결됨"을 표시했습니다 |
| 답변이 두 번 생성되는 듯한 지연이 있음 | 답변 자동 검증이 근거 약한 답변을 다듬을 때 LLM 호출이 한 번 더 발생합니다. 설정에서 "답변 검증" 토글을 끌 수 있습니다 |
| 수식이 이상하게 보임 | AI 가 추출된 텍스트에서 수식을 옮겨 적기 때문에 잘못 옮길 수 있습니다 — 옆의 `[p.N]` 인용을 눌러 원문 페이지와 대조하세요. 더 강한 모델(또는 클라우드 프로바이더)이 수식을 더 정확히 옮깁니다. 빨간색으로 표시된 조각은 AI 가 수식으로 읽을 수 없는 형태로 만들어 낸 부분입니다 |
| 내보낸 PDF 에서 아주 넓은 수식이 잘림 | 인쇄 페이지는 가로로 스크롤되지 않고 수식은 줄바꿈되지 않아, 페이지보다 넓은 수식은 오른쪽이 잘립니다. 블록 수식은 이미 축소하고 페이지 여백까지 끌어써서 최대한 담고 있습니다 — 그보다 넓은 수식은 화면에서 보거나(가로 스크롤됨) `[p.N]` 인용으로 원문 페이지를 확인하세요 |
| 최근 문서에서 열었는데 PDF 뷰어가 안 뜸 | 요약·Q&A 분석은 복원되지만, 원본 파일이 이동/삭제되었으면 뷰어 렌더는 비활성화됩니다. 원본을 다시 열면 뷰어도 복구됩니다 |
| 저장된 세션이 디스크를 너무 많이 차지함 | 최대 30개/200MB까지만 보관하고 초과 시 오래된 것부터 자동 삭제됩니다. 설정 → "세션 데이터"에서 용량 확인 및 "전체 비우기" 가능 |
| 화면 오류로 앱이 멈춤 | 오류 화면의 "다시 시도" 버튼으로 재시작 없이 복구를 시도할 수 있습니다 |
| 인스톨러가 변조됐는지 확인하고 싶음 | 릴리즈 페이지의 `SHA256SUMS-windows.txt` 해시와 비교하거나, `gh attestation verify`로 Sigstore provenance를 검증하세요 ([무결성 검증](../README.ko.md#인스톨러-무결성-검증) 참고) |
| v1.7.x 에서 업데이트했더니 세션·설정·API 키가 없음 | 개명으로 새 버전이 빈 데이터 폴더를 가진 채 옛 버전 옆에 설치됐기 때문입니다. v1.8.1 이상으로 업데이트하면 첫 실행 때 `%APPDATA%\summary-lecture-material` 의 내용을 자동으로 복사합니다. 새 앱에서 이미 키를 입력했거나 설정을 바꾸셨다면 덮어쓰지 않도록 복사를 건너뛰니, 그때는 앱을 종료한 뒤 옛 폴더의 내용을 `%APPDATA%\local-doc-analyzer` 로 직접 복사해 주세요 |
| 업데이트 확인이 실패하거나 새 버전이 안 뜸 | 설정 → 앱 업데이트에서 **지금 확인**을 눌러보세요. 네트워크 오류면 방화벽/프록시가 `github.com` 을 막고 있을 수 있습니다. 계속 실패하면 릴리즈 페이지에서 최신 버전을 직접 설치하세요. 자동 업데이트 도입 이전 버전은 최초 1회 수동 업데이트가 필요합니다 |
| macOS 다운로드가 보이지 않음 | 코드사인/공증 자격이 갖춰질 때까지 dmg 출시를 일시 중단했습니다. 그동안은 소스에서 `npm run package`로 직접 빌드해 사용하실 수 있습니다 |

> 과거 버전에서 수정된 문제들의 상세 이력은 [docs/HISTORY.md](HISTORY.md)와 [GitHub Releases](https://github.com/wpdlf/local-doc-analyzer/releases)를 참고하세요.

## 개발자 가이드 › 품질 보증의 4-에이전트 QA 항목 (구 README 원문)

- **4-에이전트 병렬 QA** — 릴리즈마다 전체 코드베이스 QA 라운드 수행, 에이전트별로 다른 축을 담당(최근 변경·동시성·영속화·패키징/CI 등). 50+ 라운드 연속 차단성 0건이며, 지금 라운드가 실제로 발굴하는 것은 **비싸지만 조용한 부류** — 에러 없이 사라지는 데이터, 맞아 보이지만 틀린 답변이다. v0.31.42 에서 고친 두 예: 앞쪽이 목차인 문서에서 **목차 줄이 챕터 번호를 소진**해 뒤따르는 실제 장이 전부 억제됐고(챕터별 요약이 한 장만 남았다), Ollama 가 꺼진 채 문서를 열기만 해도 저장된 검색 인덱스가 삭제돼 다시 열 때 전 문서를 재임베딩해야 했다. 라운드는 설계상 **이전 수정이 만든 회귀**가 드러나는 자리이기도 하다 — 그 라운드에서 나온 결함 중 다섯 건이 직전 두 라운드의 수정으로 소급됐고, 그래서 지금은 모든 수정이 **결함을 먼저 재현하는 테스트**와 함께 들어간다
