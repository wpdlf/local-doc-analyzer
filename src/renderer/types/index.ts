import type { UnitKind } from '../lib/extract/types';
export type { UnitKind };

// 페이지별 추출 이미지
export interface PageImage {
  pageIndex: number;
  imageIndex: number;
  base64: string;
  width: number;
  height: number;
  mimeType: 'image/jpeg' | 'image/png';
}

// Q&A 메시지
export interface QaMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /**
   * v0.18.6 D4: 시스템성 메타 메시지 표식.
   * - `'cancelled'` — 비실질 placeholder(사용자 취소, 또는 비-abort 빈 응답)로 추가된
   *   assistant 메시지. user 단독 orphan 을 막아 짝 FIFO 불변식을 유지하면서, formatHistory
   *   빌더가 LLM 컨텍스트에서 제외한다(안내 문구가 다음 턴 컨텍스트로 주입되는 오염 방지).
   * 일반 LLM 응답이나 사용자 입력에는 설정되지 않는다.
   */
  meta?: 'cancelled';
  /**
   * M3(UX): 컬렉션 교차 검색이 제한되어 일부 문서로만 답한 강등 답변 표식.
   * 이전엔 전역 단일 슬롯 notice 배너로 띄워 다른 알림에 덮이거나 어느 답변에 해당하는지
   * 모호했다. 이제 해당 assistant 메시지에 실어 답변 바로 아래 인라인 표시한다.
   */
  degraded?: boolean;
}

// PDF 문서 정보
export interface PdfDocument {
  id: string;
  fileName: string;
  filePath: string;
  pageCount: number;
  extractedText: string;
  pageTexts: string[];
  chapters: Chapter[];
  images: PageImage[];
  createdAt: Date;
  isOcr?: boolean;
  /**
   * QA6-D: 파싱 당시 이미지 분석 설정이 OFF 라 이미지 추출을 스킵했다는 마커.
   * 이후 설정을 ON 으로 바꿔 재요약해도 images=[] 라 Vision 이 무음 no-op 이 되는데,
   * 텍스트-only PDF 의 정당한 0장과 구분해 "재오픈 필요" 안내를 띄우기 위해 필요.
   */
  imagesSkipped?: boolean;
  /**
   * QA27(A-Important): 세션에서 복원된 문서가 **원래는 이미지를 갖고 있었다**는 표식.
   *
   * 세션 복원은 이미지를 싣지 않으므로(전환 즉시성 우선) 복원 문서는 언제나 `images: []` 다.
   * `imagesSkipped` 는 "설정 OFF" 전용이라 기본값(ON)으로 파싱된 대다수 문서에서는 false 이고,
   * 그 결과 복원 문서가 텍스트-only PDF 와 구분되지 않아 Vision 이 **무음으로** 빠졌다.
   * 이 표식이 있으면 "다시 열어야 이미지 분석이 적용된다" 를 정확한 문구로 안내할 수 있다.
   */
  hadImages?: boolean;
  /**
   * QA28: 파싱 중 Vision 이미지 예산(MAX_TOTAL_IMAGES)을 넘겨 뒷부분 이미지를 담지 못했다는
   * 표식(세션에 저장하지 않음 — 파싱 직후 1회 고지 용도).
   */
  imageBudgetExceeded?: boolean;
  /**
   * 단위의 성격. 표시 라벨만 갈린다(`[p.3]` / `[슬라이드 3]` / `[3장]`).
   *
   * 내부 표현은 언제나 정수 N 이다 — CITATION_REGEX·clampCitationPage·pageTexts·RAG 청크 메타가
   * 전부 그 위에 서 있어서, 여기에 배열이나 문자열을 끼우면 계약이 번진다. 부재는 'page' 다
   * (기존 PDF 문서·구버전 세션이 곧 그 값이므로 마이그레이션이 필요 없다).
   */
  unitKind?: UnitKind;
}

// 챕터 (페이지 기반 분할)
export interface Chapter {
  index: number;
  title: string;
  startPage: number;   // 1-based inclusive (첫 페이지 번호)
  endPage: number;     // slice용 exclusive 경계 (중간 챕터: 다음 챕터 시작 인덱스, 마지막 챕터: pages.length)
  text: string;
}

// 요약 결과 — Q&A는 대화 메시지에 저장되므로 Summary의 type은 요약 선택(ActiveSummaryType)만 가능
export interface Summary {
  id: string;
  documentId: string;
  type: ActiveSummaryType;
  content: string;
  model: string;
  provider: AiProviderType;
  createdAt: Date;
  durationMs: number;
}

// 요약 진행 상세 정보
export interface ProgressInfo {
  percent: number;             // 0-100
  phase: 'image' | 'summarize' | 'integrate'; // 현재 단계
  current: number;             // 현재 처리 중인 항목 번호
  total: number;               // 전체 항목 수
  chapterName?: string;        // 챕터 모드 시 현재 챕터명
  elapsedMs: number;           // 경과 시간 (ms)
  estimatedRemainingMs?: number; // 예상 남은 시간 (ms)
}

// 요약 유형 (런타임 요청 타입) — 'qa' 는 Q&A 채팅 전용, 'custom' 은 커스텀 템플릿(customPrompt 동반).
// 둘 다 설정 기본값(defaultSummaryType)으로는 저장되지 않는다.
export type SummaryType = 'full' | 'chapter' | 'keywords' | 'qa' | 'custom';

// 설정에 저장 가능한 기본 요약 유형 — 'qa'는 대화형 요청이므로 기본값으로 지정 불가
export type DefaultSummaryType = 'full' | 'chapter' | 'keywords';

// 커스텀 템플릿 요약 전략:
//  - 'single' : 문서 앞부분을 단일 패스로 처리(빠름, 긴 문서는 예산 초과분 절단). 홀리스틱 지시에 적합.
//  - 'chunked': 문서 전체를 청크로 나눠 각각 커스텀 프롬프트로 요약 후, 결합 요약에 프롬프트를 한 번 더
//               적용해 통합(긴 문서 전부 커버·느림). "빠짐없이 추출" 류에 적합.
// 미지정(기존 템플릿)은 'single' 로 간주(하위호환).
export type SummaryStrategy = 'single' | 'chunked';

// 커스텀 요약 템플릿 — 사용자 정의 이름+프롬프트. summaries 캐시·세션에는 `custom:<id>` 키로 참조.
export interface SummaryTemplate {
  id: string;
  name: string;
  prompt: string;
  strategy?: SummaryStrategy;
}
// 활성 요약 선택 — 기본 3종 또는 커스텀 템플릿(`custom:<id>`). store.summaryType·summaries 캐시·
// 세션 영속 키로 사용. 커스텀은 단일 패스(전체 문서)로 생성되며 chunk/chapter 파이프라인을 타지 않는다.
export type ActiveSummaryType = DefaultSummaryType | `custom:${string}`;
// 커스텀 템플릿 제약 — 프로토타입 오염/과대 페이로드 방지(설정 검증과 공유).
export const MAX_CUSTOM_TEMPLATES = 20;
export const MAX_TEMPLATE_NAME_LEN = 60;
export const MAX_TEMPLATE_PROMPT_LEN = 4000;
export function isCustomSummaryType(t: string): t is `custom:${string}` {
  return t.startsWith('custom:');
}

// 앱 UI 언어
export type UiLanguage = 'ko' | 'en';
export const UI_LANGUAGES: { value: UiLanguage; label: string }[] = [
  { value: 'ko', label: '한국어' },
  { value: 'en', label: 'English' },
];

// 요약 출력 언어
export type SummaryLanguage = 'ko' | 'en' | 'ja' | 'zh' | 'auto';
export const SUMMARY_LANGUAGES: { value: SummaryLanguage; label: string }[] = [
  { value: 'ko', label: '한국어' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
  { value: 'zh', label: '中文' },
  { value: 'auto', label: '원문 유지' },
];

// AI 제공자
export type AiProviderType = 'ollama' | 'claude' | 'openai' | 'gemini';

// provider 표시 이름 — StatusBar/설정 토스트 공용 단일 출처.
// R43 I-1: StatusBar 의 3-provider ternary 가 gemini 를 'OpenAI' 로 표시하던 결함의 재발 방지.
export const PROVIDER_LABELS: Record<AiProviderType, string> = {
  ollama: 'Ollama',
  claude: 'Claude',
  openai: 'OpenAI',
  gemini: 'Gemini',
};

/**
 * Ollama 설치 목록의 `name[:tag]` 항목이 베이스 모델명과 일치하는지 콜론 경계로 판정.
 * R43 F1: 단순 startsWith 는 'gemma3' 가 실존 모델 'gemma3n:e4b' 와 오매칭되어
 * 첫 설치가 스킵되고 기본 모델이 미설치 상태로 남는 결함이 있었다.
 */
export function matchesModel(installed: string, base: string): boolean {
  return installed === base || installed.startsWith(base + ':');
}

// 앱 설정 (API 키는 Main 프로세스에서만 관리)
export interface AppSettings {
  provider: AiProviderType;
  model: string;
  ollamaBaseUrl: string;
  theme: 'light' | 'dark' | 'system';
  uiLanguage: UiLanguage;
  defaultSummaryType: DefaultSummaryType;
  maxChunkSize: number;
  enableImageAnalysis: boolean;
  enableOcrFallback: boolean;
  summaryLanguage: SummaryLanguage;
  // 커스텀 요약 템플릿 목록(사용자 정의 프롬프트). 요약 유형 선택기에 기본 3종과 함께 노출된다.
  customSummaryTemplates: SummaryTemplate[];
  // Q&A 답변 검증 — 답변 초안을 RAG 인덱스와 대조해 환각 의심 문장이 있으면 refine 한 번 더.
  // 사용자에게는 여전히 단일 답변만 표시되며 배지/스코어는 노출하지 않음 — 내부적으로 정확성만 개선.
  // OFF 하면 기존 단일 pass 스트리밍 (빠르지만 환각 위험 높음).
  enableAnswerVerification: boolean;
  // session-persistence: 문서별 요약·Q&A·RAG 인덱스를 콘텐츠 해시 기준으로 영속화.
  // OFF 시 저장/복원 전체 skip(프라이버시/디스크 민감 사용자용). 기본 ON.
  persistSessions: boolean;
  // 자동 업데이트: 앱 기동 시 새 버전 존재 여부만 확인한다(다운로드는 항상 사용자 승인 후).
  // OFF 시 설정의 "지금 확인" 수동 버튼만 동작. 패키징 빌드 + Windows 에서만 의미가 있다.
  autoCheckUpdates: boolean;
}

// Provider별 대표 모델
export const PROVIDER_MODELS: Record<AiProviderType, { label: string; value: string }[]> = {
  ollama: [], // 동적으로 로드
  claude: [
    { label: 'Claude Sonnet 4', value: 'claude-sonnet-4-20250514' },
    { label: 'Claude Haiku 3.5', value: 'claude-3-5-haiku-20241022' },
  ],
  openai: [
    { label: 'GPT-4o', value: 'gpt-4o' },
    { label: 'GPT-4o mini', value: 'gpt-4o-mini' },
  ],
  gemini: [
    { label: 'Gemini 3.5 Flash', value: 'gemini-3.5-flash' },
    { label: 'Gemini 3.1 Flash-Lite', value: 'gemini-3.1-flash-lite' },
    { label: 'Gemini 2.5 Pro', value: 'gemini-2.5-pro' },
  ],
};

// Ollama 상태
export interface OllamaStatus {
  installed: boolean;
  running: boolean;
  version?: string;
  models: string[];
  selectedModel?: string;
  /**
   * QA18(C-MED): 앱이 직접 spawn 해 관리 중인 프로세스인지. false 면 외부(로그인 시 자동 실행된
   * `ollama app.exe` 등)에서 돌고 있어 앱의 stop/start 가 no-op 이다 — "재시작" 성공 오보고 방지.
   */
  managed?: boolean;
}

// RAG 인덱싱 상태
export interface RagIndexState {
  isIndexing: boolean;
  progress: { current: number; total: number } | null;
  isAvailable: boolean;  // 임베딩 모델 사용 가능 여부
  model: string | null;  // 사용 중인 임베딩 모델
  chunkCount: number;     // 인덱싱된 청크 수
  // QA19(C-MED): RAG 빌드 실패 사유(예: 'embedFailed'). null=정상.
  // 이 플래그가 켜져 있으면 자동저장이 "인덱스 없음"으로 오판해 디스크의 이전(정상) index.bin 을
  // 삭제하는 것을 막는다(use-session 의 preserveDiskIndex). 실패는 대개 네트워크 단절이라,
  // 디스크 인덱스를 보존하면 문서 재오픈 시 재임베딩 없이 복원된다.
  error: string | null;
}

// 에러 코드
export type AppErrorCode =
  | 'PDF_PARSE_FAIL'
  | 'PDF_NO_TEXT'
  | 'PDF_TOO_MANY_PAGES'
  | 'PDF_ENCRYPTED'
  | 'OLLAMA_NOT_FOUND'
  | 'OLLAMA_NOT_RUNNING'
  | 'OLLAMA_INSTALL_FAIL'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_PULL_FAIL'
  | 'GENERATE_FAIL'
  | 'GENERATE_TIMEOUT'
  | 'EXPORT_FAIL'
  | 'OCR_FAIL'
  | 'API_KEY_MISSING'
  | 'API_KEY_INVALID'
  | 'SETTINGS_SAVE_FAIL'
  // QA24(C-H1): 저장 실패와 구분한다 — 이쪽은 "읽지 못해서 덮어쓰지 않으려고 저장을 막았다"는
  // 뜻이고, 사용자 조치(앱 재시작)도 다르다.
  | 'SETTINGS_LOAD_FAIL'
  // 컬렉션 전용 코드(R48 LOW): PDF_PARSE_FAIL/GENERATE_FAIL 재사용은 메시지는 맞아도 code 가
  // 의미와 어긋나 텔레메트리/분기를 오도한다. 실패 출처를 명확히 하도록 전용 코드 분리.
  | 'COLLECTION_OPEN_FAIL'
  | 'COLLECTION_SAVE_FAIL'
  | 'COLLECTION_DELETE_FAIL'
  | 'COLLECTION_SUMMARY_FAIL'
  // Task10: 비-PDF 문서(DOCX 등) 진입 경로의 전용 코드. PDF_* 재사용은 의미를 오도한다
  // (예: DOC_ENCRYPTED 는 CFB 컨테이너 판별이지 PDF PasswordException 이 아니다).
  | 'DOC_UNSUPPORTED'
  | 'DOC_CORRUPT'
  | 'DOC_ENCRYPTED'
  | 'DOC_TOO_LARGE'
  | 'DOC_NO_TEXT'
  // 한글 배포용 문서(.hwp) — 본문이 ViewText/ 에 암호화돼 있어 읽을 수 없다. 암호 문서와 사용자 조치가 다르다.
  | 'DOC_DISTRIBUTION';

export interface AppError {
  code: AppErrorCode;
  message: string;
  details?: string;
}

/**
 * Ollama 기본 모델 (4.6GB). 태그를 적는 이유: bare 'gemma4' 는 latest(e4b, 6.6GB)로 받아진다.
 * main/index.ts 의 `defaultSettings.model` 과 같은 값이어야 한다(settings-defaults-drift.test 가 지킨다).
 *
 * gemma3 에서 바꾼 근거(실측 2026-11-30, 실문서 6종 · 앱 파이프라인 그대로 · thinking 끔 — main 의
 * `ollamaThinkOption` 참조): 요약 시간이 절반 아래다(408초 대 871초). 지어낸 약어 풀이와 같은 줄 되풀이가
 * 없고(gemma3 는 되풀이 줄 40개), 창을 넘겨 잘린 단계도 없다(0 대 2). 헤딩으로 구조를 잡는다(29 대 5개).
 * 그래픽 메모리는 오히려 덜 쓴다(3.3GB 대 4.1GB, 2026-10-30 측정).
 * 치르는 값: 내려받기 +1.3GB, Ollama 0.30.9 이상 요구, 그리고 옮겨 적는 숫자가 적다(105 대 182종).
 */
export const DEFAULT_OLLAMA_MODEL = 'gemma4:e2b';

/** v1.12 까지의 기본 모델. 이것이 깔린 기기는 "기존 설치" 로 보고 새 기본 모델을 강제로 받게 하지 않는다. */
export const LEGACY_DEFAULT_OLLAMA_MODEL = 'gemma3';

// 한국어 성능이 우수한 Ollama 추천 모델 — "보급형 크기(3~5GB)" 큐레이션.
// R45: qwen2.5 → qwen3.5:4b 세대교체. 태그를 명시하는 이유: bare 'qwen3.5' 는 기본 태그
// (9b, 6.6GB)로 설치돼 목록의 크기 대역을 벗어난다. 소비자 매칭 주의 — App.tsx 힌트는
// 베이스명 비교이므로 항목의 베이스(`split(':')[0]`)와 대조해야 한다.
// 종전 기본 모델(gemma3)을 남겨 두는 이유: 빼면 그것을 쓰는 기존 사용자에게 한국어 문서를 열 때마다
// "모델을 바꾸라" 는 안내가 뜬다.
export const KOREAN_RECOMMENDED_MODELS = [DEFAULT_OLLAMA_MODEL, LEGACY_DEFAULT_OLLAMA_MODEL, 'qwen3.5:4b', 'exaone3.5'];

// 초기 설치 시 반드시 다운로드할 모델 (범용 요약 + RAG 임베딩, 약 4.9GB).
// exaone3.5(약 4.8GB)는 한국어 특화 품질 부스터라 첫 설치에서 선택 옵션으로 분리 —
// App.tsx 의 ensureDefaultModels 백그라운드 재설치 대상에서도 제외된다.
export const INITIAL_INSTALL_MODELS = [DEFAULT_OLLAMA_MODEL, 'nomic-embed-text'] as const;

/**
 * `wanted` 중 아직 받아야 하는 모델.
 *
 * 종전 기본 모델이 깔려 있고 새 기본 모델이 없는 기기는 기존 설치다 — 기본 채팅 모델은 이미 있다고 본다.
 * 이 예외가 없으면 기본 모델을 바꾼 버전으로 올린 사용자 전원이 다음 기동에 4.6GB 를 백그라운드로 받는다
 * (ensureDefaultModels 와 설치 마법사가 이 목록에서 빠진 것을 받으므로). 쓰지도 않을 모델이다.
 */
export function missingInitialModels(
  installed: readonly string[],
  wanted: readonly string[] = INITIAL_INSTALL_MODELS,
): string[] {
  const has = (base: string): boolean => installed.some((m) => matchesModel(m, base));
  return wanted.filter((model) => {
    if (has(model)) return false;
    return !(model === DEFAULT_OLLAMA_MODEL && has(LEGACY_DEFAULT_OLLAMA_MODEL));
  });
}

/**
 * 설정의 모델이 새 기본값인데 그 모델은 없고 종전 기본 모델만 깔려 있으면, 대신 쓸 종전 모델의 이름. 아니면 null.
 *
 * 설정을 한 번도 저장하지 않은 사용자는 settings.json 에 model 이 없어, 업데이트하면 모델이 새 기본값으로
 * 읽힌다. 그 모델은 깔려 있지 않으므로 요약이 "모델 없음" 으로 실패한다 — 멀쩡히 쓰던 gemma3 이 있는데도.
 * 호출부는 돌려받은 이름을 설정에 저장해 고정한다(한 번 저장되면 이 함수는 다시 null 을 낸다).
 *
 * latest 가 아닌 태그만 깔려 있으면 그 이름을 그대로 돌려준다 — bare 'gemma3' 은 Ollama 가 latest 로 풀어 404 다.
 */
export function legacyModelToKeep(settingsModel: string, installed: readonly string[]): string | null {
  if (settingsModel !== DEFAULT_OLLAMA_MODEL) return null;
  if (installed.some((m) => matchesModel(m, DEFAULT_OLLAMA_MODEL))) return null;
  const legacy = LEGACY_DEFAULT_OLLAMA_MODEL;
  if (installed.some((m) => m === legacy || m === `${legacy}:latest`)) return legacy;
  return installed.find((m) => matchesModel(m, legacy)) ?? null;
}

/**
 * 설정의 모델이 깔려 있지 않으면 대신 쓸 기본 모델의 이름 — 새 기본 모델, 없으면 깔린 종전 기본 모델. 아니면 null.
 *
 * QA36: 설정을 한 번이라도 저장한 기존 사용자(settings.json 에 'gemma3')가 Ollama 를 다시 깔거나 모델을 지우면
 * 설치 마법사는 새 기본 모델을 받는데, `legacyModelToKeep` 은 저장값이 새 기본값일 때만 보므로 설정이 'gemma3'
 * 그대로 남아 첫 요약이 "모델 미설치" 로 실패했다. 설정의 모델이 깔려 있으면 손대지 않는다 — gemma3 이 깔린
 * 기존 사용자는 그대로 쓴다(v1.13.0 결정). 기본 모델이 하나도 없으면 아무 모델로나 바꾸지 않는다.
 */
export function installedDefaultInsteadOf(settingsModel: string, installed: readonly string[]): string | null {
  if (installed.some((m) => matchesModel(m, settingsModel))) return null;
  if (installed.some((m) => matchesModel(m, DEFAULT_OLLAMA_MODEL))) return DEFAULT_OLLAMA_MODEL;
  return legacyModelToKeep(DEFAULT_OLLAMA_MODEL, installed);
}

// 첫 설치 마법사에서 선택 설치로 제공하는 한국어 특화 모델.
// 미설치 시에도 설정 → 모델 관리에서 언제든 추가 가능.
export const OPTIONAL_KOREAN_MODEL = 'exaone3.5';

// ─── 다중 문서 탭 (multi-doc Phase 1) ───
// 탭은 메타데이터만 보관 — 무거운 상태(요약/Q&A/RAG 인덱스/pdfBytes)는 활성 문서 1개만
// 메모리에 유지하고, 전환 시 세션 영속화(persist→재오픈→해시 복원)로 즉시 복원한다.
// 키는 filePath: 같은 파일 재오픈 시 탭 중복을 막고, 전환 시 file:open-path 재읽기에 사용.
export interface OpenTab {
  /** 탭 식별자 겸 재오픈 경로. DOM 드롭(dev)은 파일명만일 수 있어 전환 실패 시 에러로 안내 */
  filePath: string;
  fileName: string;
  pageCount: number;
  /**
   * 콘텐츠 해시 — 세션 복원 흐름이 채움. 파일 재읽기가 실패해도(경로가 이름뿐/파일 이동)
   * 영속 세션에서 직접 복원하는 전환 fallback 의 키 (뷰어만 비활성, 분석은 전부 복원).
   */
  docHash?: string;
  /**
   * 단위의 성격. 교차문서 인용은 **대상 탭의** 값을 써야 한다 — 활성 문서 것을 쓰면 PPTX 를
   * 인용하는데 활성 문서가 PDF 라고 `p.3` 이 되는 오류가 난다(Task 12 CitationButton).
   */
  unitKind?: UnitKind;
}

// ─── 다중 문서 컬렉션 Q&A (multi-doc Phase 2) ───
// Design Ref: docs/02-design/features/multi-doc-collection-qa.design.md §3

/** 컬렉션 Q&A 모드 상태 (Zustand store). 멤버는 openTabs 의 부분집합(docHash 기준) */
export interface CollectionState {
  enabled: boolean;       // 컬렉션 Q&A 모드 on/off (기본 off — 단일 문서 Q&A 보존)
  memberHashes: string[]; // 질의 대상 docHash 부분집합
  /**
   * 지금 열려 있는 탭 세트가 **저장된 컬렉션에서 복원된 것**이면 그 원본 {id, name}.
   *
   * QA22(백로그): 저장 경로가 항상 id 없이 호출해 main 이 매번 randomUUID 를 발급했다. 저장된
   * 컬렉션을 열고 문서를 하나 더해 같은 이름으로 다시 저장하면 갱신이 아니라 **동명 항목이 하나 더
   * 쌓이고**(목록에서 구분 불가) 개수 상한(COLLECTION_MAX_COUNT)의 LRU 축출이 무관한 컬렉션을
   * 밀어낸다. 이름이 그대로면 이 id 로 upsert 하고, 이름을 바꿔 저장하면 신규로 둔다(= "다른 이름으로
   * 저장" 의도를 덮어쓰기로 오해하지 않는다).
   */
  saved?: { id: string; name: string };
}

/** 멤버 동질성 게이트 산출 — 검색 가능 여부와 사유를 UI 배지로 표시 */
export interface ResolvedMember {
  docHash: string;
  fileName: string;
  source: 'memory' | 'session';                              // 활성(메모리) vs 비활성(세션 로드)
  status: 'ready' | 'no-index' | 'model-mismatch' | 'missing';
}

/** 컬렉션 검색 결과 — 단일 문서 SearchResult 에 출처(문서) 식별자 부착 */
export interface CollectionSearchResult {
  text: string;
  score: number;
  index: number;
  pageStart?: number;
  pageEnd?: number;
  /**
   * QA30(B-2): `SearchResult.bodyOffset` 의 형제 필드. QA29(B-6)가 단일 문서 경로에만 overlap
   * tail 제거를 넣으면서 컬렉션 경로는 **필드 자체가 없어** tail 을 뗄 수단조차 없었다 —
   * `[문서명 p.N]` 라벨 아래에 이전 페이지 본문이 실려 교차 문서 인용이 한 페이지 뒤로 간다.
   * 옵셔널이라 이 값을 채우지 않는 호출자는 종전대로 tail 포함 원문을 쓴다.
   */
  bodyOffset?: number;
  docHash: string;
  fileName: string;
}

// ─── 세션 영속화 (session-persistence) ───
// Design Ref: §3 — 콘텐츠 해시 기준 세션·인덱스 캐싱. 본문 도메인 타입은 여기,
// manifest/stats primitive 메타는 src/shared/session-types.ts.

/** index.bin 의 벡터 순서와 1:1 평행한 청크 메타 (벡터 본체는 바이너리 블롭) */
export interface PersistedChunkMeta {
  text: string;
  index: number;
  pageStart?: number;
  pageEnd?: number;
  /**
   * QA29(B-6): 청크 앞에 붙은 overlap tail 의 길이. 라벨(`pageStart`)은 **body 기준**이라
   * tail 을 함께 라벨링하면 한 페이지 뒤를 인용하게 된다. 옵셔널이라 이 필드가 없는 구버전
   * 사이드카는 0(=tail 없음)으로 자연 폴백한다 — 스키마 상향 불필요.
   */
  bodyOffset?: number;
}

/** VectorStore 직렬화 결과 — 메타는 JSON, 정규화 벡터는 ArrayBuffer(Float32) */
export interface SerializedIndex {
  model: string | null;
  dimension: number | null;
  chunkMeta: PersistedChunkMeta[];
  buffer: ArrayBuffer; // chunkMeta.length × dimension floats (row-major, unit-normalized)
}

/** 타입별 저장 요약 */
export interface PersistedSummary {
  content: string;
  model: string;
  provider: AiProviderType;
}

/** userData/sessions/<docHash>/session.json — 벡터 본체는 index.bin 에 분리 저장 */
export interface PersistedSession {
  schemaVersion: number;
  docHash: string;
  fileName: string;
  filePath: string;
  pageCount: number;
  // 파싱 텍스트 (재파싱 없이 Q&A 컨텍스트 복원). images 는 미저장(용량·Vision 캐싱은 Out of Scope)
  extractedText: string;
  pageTexts: string[];
  chapters: Chapter[];
  isOcr?: boolean;
  /** 단위의 성격. 부재는 'page' — 기존 PDF 세션이 곧 그 값이라 마이그레이션이 필요 없다. */
  unitKind?: UnitKind;
  /**
   * QA26(C-Medium): 파싱 당시 이미지 추출을 스킵했다는 마커를 세션에도 싣는다.
   *
   * 종전에는 메모리(PdfDocument)에만 있어서, 세션-우선 복원 문서에서는 use-summarize 의
   * `enableImageAnalysis && images.length === 0 && imagesSkipped` 판정이 **영원히 false** 였다.
   * 그래서 QA6-D 가 만든 "재오픈이 필요합니다" 안내가 그 경로에서만 사라지고, 이미지 분석을
   * 켠 사용자가 이미지 없이 만들어진 요약을 정상 결과로 받았다(isOcr 은 싣는데 이것만 누락 —
   * 같은 성격의 형제였다).
   */
  imagesSkipped?: boolean;
  /**
   * QA27(A-Important): 파싱 당시 **이미지가 실제로 있었는가**. `imagesSkipped` 의 형제.
   *
   * `imagesSkipped` 는 "설정이 OFF 라 추출을 건너뛰었다" 만 표현한다. 그런데 이미지 분석은
   * 기본 ON 이므로 대다수 문서는 `imagesSkipped:false` 로 저장되고, 세션 복원 문서는 정의상
   * `images: []` 다(이미지는 미영속 — 전환 즉시성 우선). 그래서 복원된 문서는
   * `images:[] + imagesSkipped:false` 가 되어 **정당한 텍스트-only PDF 와 구분이 불가능**했고,
   * 재요약하면 Vision 없이 요약되면서 안내도 뜨지 않았다 — QA6-D 가 없앤 무음 no-op 이
   * 다수 경로에서 그대로 살아 있었던 셈이다(마커가 소수 케이스만 덮고 있었다).
   *
   * 이 값을 함께 실어, 복원 시 "이미지가 있었는데 지금 메모리에 없다" 를 판정할 수 있게 한다.
   * 구버전 세션에는 두 필드가 모두 없으므로 종전 동작(안내 없음)으로 자연 폴백한다.
   */
  hadImages?: boolean;
  // 분석 결과 — 커스텀 템플릿 요약은 `custom:<id>` 키로 캐시(기존 세션에 추가적·하위호환).
  summaries: Partial<Record<ActiveSummaryType, PersistedSummary>>;
  summaryType: ActiveSummaryType;
  qaMessages: QaMessage[];
  // 인덱스 메타 (벡터 본체는 index.bin)
  embedModel: string | null;
  embedDim: number | null;
  chunkMeta: PersistedChunkMeta[];
}

// 기본 설정값
export const DEFAULT_SETTINGS: AppSettings = {
  provider: 'ollama',
  model: DEFAULT_OLLAMA_MODEL,
  ollamaBaseUrl: 'http://localhost:11434',
  theme: 'system',
  uiLanguage: 'ko',
  defaultSummaryType: 'full',
  maxChunkSize: 4000,
  enableImageAnalysis: true,
  enableOcrFallback: true,
  summaryLanguage: 'ko' as SummaryLanguage,
  customSummaryTemplates: [],
  enableAnswerVerification: true,
  persistSessions: true,
  autoCheckUpdates: true,
};
