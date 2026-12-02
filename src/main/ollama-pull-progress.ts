// R37 P6 (v0.18.23): `ollama pull` 출력 파싱 로직을 OllamaManager 에서 분리 (QA M5).
//
// OllamaManager 는 electron 을 import 해 vitest 가 직접 import 할 수 없다(파일 상단 주석 참조,
// R15 H1 / R28 P2 회귀 영역). ps-quote.ts 가 escape 로직을 분리해 테스트 가능화한 것과 동일하게,
// pull 진행 출력 파싱(ANSI 제거 · \r\n 혼용 분할 · 퍼센트 추출 · 상태→사용자 메시지 매핑)을
// 순수 함수로 분리하여 __tests__/ollama-pull-progress.test.ts 가 회귀를 가드한다.

/**
 * ANSI 이스케이프 시퀀스(색상, 커서 이동 등) 전체 제거.
 * `?` 가 붙은 시퀀스(`\x1b[?25l` 커서 숨김 · `\x1b[?2026h` 동기 출력)까지 지운다 — Ollama 0.40 의 진행 프레임은
 * 이것으로 감싸여 오는데, 남겨 두면 줄 머리가 "pulling" 이 아니게 되어 아래 매처들이 전부 빗나간다.
 */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/** 실패 사유로 내보내는 최대 길이 — 에러 배너 한두 줄에 들어갈 만큼. */
const PULL_ERROR_MAX_CHARS = 300;

/**
 * `ollama pull` 이 실패하며 적어 둔 사유. 줄 머리의 마지막 `Error:` 뒤부터 끝까지를 한 줄로 이어 돌려준다. 없으면 null.
 *
 * 종전에는 이것을 버리고 "exit code: 1" 만 보여 줬다. 사유가 가장 필요한 경우가 기본 모델(gemma4:e2b)이
 * 요구하는 Ollama 버전(0.30.9)보다 오래된 Ollama 다 — 그때 Ollama 는 새 버전을 받으라고 적어 준다.
 * 문구는 Ollama 의 것을 그대로 옮긴다(버전마다 다를 수 있는 문구를 여기서 알아맞히지 않는다).
 */
export function extractPullError(raw: string): string | null {
  const cleaned = stripAnsi(raw).replace(/\r/g, '\n');
  let start = -1;
  for (const m of cleaned.matchAll(/^Error:[ \t]*/gm)) start = m.index + m[0].length;
  if (start < 0) return null;
  // eslint-disable-next-line no-control-regex
  const reason = cleaned.slice(start).replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim();
  return reason ? reason.slice(0, PULL_ERROR_MAX_CHARS) : null;
}

/**
 * QA36: `extractPullError` 의 사유가 "설치된 Ollama 가 오래돼서 이 모델을 받을 수 없다" 는 뜻인가.
 *
 * Ollama 레지스트리는 클라이언트가 요구 버전보다 낮으면 매니페스트 요청을 412 로 거절하고
 * "…requires a newer version of Ollama" 를 적어 보낸다. 이것을 일반 실패와 나눠야 renderer 가 맞는 처방
 * (Ollama 업데이트)을 낸다 — 디스크 · 네트워크 힌트와 "다시 시도" 로는 영영 풀리지 않는다.
 * 문구는 버전마다 다를 수 있어 매니페스트의 412 만으로도 알아본다.
 */
export function needsNewerOllama(reason: string): boolean {
  return /requires a newer version|manifest: 412\b/i.test(reason);
}

/**
 * ollama pull 은 \r 과 \n 을 혼용하므로 둘 다 기준으로 split 후
 * 마지막 비어있지 않은 줄만 취한다 (진행률은 같은 줄을 \r 로 덮어쓰는 형태).
 */
export function extractLastLine(raw: string): string {
  const cleaned = stripAnsi(raw);
  const parts = cleaned.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
  // noUncheckedIndexedAccess: parts[parts.length - 1] 은 length>0 에도 T|undefined.
  return parts.length > 0 ? (parts[parts.length - 1] ?? '') : '';
}

/**
 * R44(R43 후속 F3/F8): main → renderer 구조화 진행 이벤트.
 * 이전엔 main 이 완성된 한국어 문자열을 보내 영어 UI 에서도 한국어 진행 메시지가 표시됐고,
 * 진행 중 언어 토글 시 이전 언어 스냅샷이 잔존했다. key+params 로 보내고 renderer 가
 * 렌더 시점 언어로 번역한다 (i18n.ts 의 `mainprog.<key>` / translateMainProgress).
 * `raw` 는 매핑 불가 원문 passthrough (params.text).
 */
export interface MainProgressEvent {
  key: string;
  params?: Record<string, string>;
  /**
   * R45(R44 후속 F4): 발신원 구분 — setup:progress 가 단일 채널 브로드캐스트라
   * 위자드 취소 후 계속 진행되는 install 이벤트나 백그라운드 보정 pull 이벤트가
   * 설정 화면의 수동 pull 진행줄에 섞여 표시되던 cross-talk 차단용.
   */
  source?: 'install' | 'pull';
  /** source==='pull' 일 때 대상 모델명 — 수신자가 자기 pull 의 이벤트만 필터링 */
  model?: string;
}

/** ollama pull 원본 출력 한 줄을 구조화 진행 이벤트로 변환 */
export function toProgressEvent(line: string): MainProgressEvent {
  // "pulling abc123..." → 퍼센트 추출 (R44 F7: 다른 매처와 동일하게 대소문자 무관)
  const pullMatch = line.match(/^pulling\s+\S+.*?(\d+%)/i);
  if (pullMatch) return { key: 'pulling', params: { percent: pullMatch[1] ?? '' } };
  // "pulling manifest"
  if (/^pulling\s+manifest/i.test(line)) return { key: 'pullingManifest' };
  // "verifying sha256 digest"
  if (/^verifying/i.test(line)) return { key: 'verifying' };
  // "writing manifest"
  if (/^writing/i.test(line)) return { key: 'writing' };
  // "success"
  if (/^success/i.test(line)) return { key: 'success' };
  // 그 외 (예: pulling hash without %)
  if (/^pulling\s+[a-f0-9]/i.test(line)) return { key: 'preparing' };
  return { key: 'raw', params: { text: line } };
}
