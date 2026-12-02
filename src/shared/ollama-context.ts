/**
 * Ollama 컨텍스트 창(`num_ctx`) 결정 — 순수 모듈.
 *
 * ## 왜 필요한가 (실측 2026-09-03, Ollama 0.23.4)
 *
 * 앱은 `/api/generate` 에 `options: { temperature }` 만 실어 왔다. `num_ctx` 를 보내지 않으면
 * Ollama 서버 기본값 **4096** 이 적용되는데, gemma3 가 지원하는 컨텍스트는 **131072** 다 —
 * 모델 능력의 3%만 쓰고 있었다. 그리고 프롬프트가 4096 을 넘으면 llama.cpp 가 **앞부분부터**
 * 버리는데, `done_reason` 은 `stop` 이라 **어떤 실패 신호도 나오지 않는다**. 기존
 * `detectTruncation` 은 `done_reason === 'length'`(**출력** 절단)만 보므로 이 경우를 못 잡는다.
 *
 * 실측된 피해(입력 절단):
 *   Q&A 컨텍스트(8,000자)      4,200토큰 → 104토큰 잘림. **2%만 잘려도 맨 앞은 사라진다**
 *   컬렉션 교차 요약(12,000자) 6,263토큰 → 2,167토큰(35%) 잘림
 *   청크 상한 설정(16000토큰) 10,078토큰 → 5,982토큰(59%) 잘림
 *
 * ⚠️ 요약 청크는 입력만 보면 3,170토큰이라 "안전" 해 보이지만 **아니다**: 같은 조건에서
 * 출력이 765토큰이었고 3,158 + 765 = **3,923 / 4,096 — 창의 96%** 다(여유 173토큰).
 * 이번에 안 잘린 것은 요약이 짧게 끝나서일 뿐이고, 조금만 길어지면 출력이 끊긴다.
 * `num_ctx` 는 입력이 아니라 **입력+출력 총합**의 상한이므로 입력만 보고 판정하면 틀린다.
 *
 * 컬렉션 경로의 앞쪽은 **첫 번째 문서의 블록**이다. 즉 문서 한둘이 통째로 사라진 채 "통합
 * 요약" 이 나오고, 프롬프트는 모든 근거에 `[문서명 p.N]` 을 요구하므로 모델은 **보지도 못한
 * 문서를 인용**하게 된다(QA27·QA29 가 닫아 온 "조용한 오답" 과 같은 클래스).
 *
 * ## 왜 정확값이 아니라 버킷인가
 *
 * `num_ctx` 가 바뀌면 Ollama 가 모델을 **재로드한다(실측 2.8초, 같은 값이면 0.3초)**.
 * 요청마다 정확값을 계산해 보내면 청크마다 재로드가 나 요약이 훨씬 느려진다. 버킷을 쓰면
 * 한 활동(요약 run) 안에서 값이 변하지 않아 재로드가 0 이다.
 *
 * ## 왜 고정 큰 값이 아닌가
 *
 * KV 캐시 비용이 **모델마다 다르다**. 4096 → 16384 에서 gemma3 는 +0.25GB(슬라이딩 윈도우
 * 어텐션)인데 llama3.2 는 **+2.00GB**(표준 어텐션)다 — 8배 차이. 그래서 필요한 만큼만 올린다.
 *
 * ## 왜 상한이 필요한가
 *
 * 모델 상한을 넘겨 보내도 Ollama 는 **거부하지 않고 클램프한다**(200000 요청 → 131072 적용,
 * 총 점유 7.24GB). 즉 서버는 메모리를 막아 주지 않는다 — 이 상수가 유일한 방어선이다.
 */

/**
 * 선택 가능한 컨텍스트 창. 첫 값은 서버 기본값과 같다 — 출력 상한이 작게 정해진 호출(이미지
 * 분석: `num_predict` 300)은 여기 앉아 종전과 똑같이 동작한다. 텍스트 생성은 출력 예약
 * (`OUTPUT_RESERVE_TOKENS`)만으로 이 값을 다 쓰므로 8192 부터 시작한다.
 *
 * ## QA33(H2) — 종전 사다리 `[4096, 8192, 16384]` 의 근거가 실측에서 거짓이었다
 *
 * 종전 주석은 "짧은 프롬프트(4096) · 기본 요약/Q&A/컬렉션(8192) · 청크 상한을 올린
 * 사용자(16384) 가 실측상 이 셋에 나뉘어 떨어진다" 고 단언했다. 실제 `buildPrompt` +
 * `chunker` 로 다시 재면 **기본 설정에서 그렇지 않다**(40쪽 문서, `maxChunkSize` 기본 4000):
 *
 *   문서   cpt   최장 청크    system+user 토큰   필요(=×1.15+2048)   종전 버킷
 *   한국어 2.32   9,280자      793 + 5,644        9,450               16384  ← 8192 를 건너뛴다
 *   영어   4.00  15,904자      793 + 4,544        8,186                8192  ← 경계까지 여유 6토큰
 *   Q&A(한국어 8,000자)                                                16384
 *
 * 즉 (a) 한국어 기본 워크플로는 **항상 최상위 버킷**이었고 — 최대 메모리(llama3.2 기준
 * 4096 대비 +2.00GB) + 최대 감시견 배율(4)이 기본값이 된다 —, (b) 영어는 경계에서 **6토큰**
 * 차이라 문단 길이가 조금만 달라져도 뒤집히고 `stickyNumCtx` 가 그 상태를 고정한다.
 *
 * ## 왜 사다리를 늘리는가 (청크를 줄이지 않고)
 *
 * 반대 방향(청크 예산을 버킷에서 역산해 줄이기)도 검토했으나, 한국어 청크를 8192 에 맞추려면
 * 9,280자 → 약 5,000자로 **절반 가까이** 줄여야 한다. LLM 호출 수가 그만큼 늘고(비용·시간)
 * 요약 구성 자체가 달라지며, 그 대가는 Ollama 사용자만의 메모리 문제를 위해 **모든 프로바이더**
 * 가 치른다. 사다리에 12288 을 넣으면 한국어 기본 경로가 여기 앉아 종전 대비 KV 를 25% 덜 쓰고,
 * 감시견 배율도 4 → 3 으로 내려온다. 재로드는 sticky-max 가 상승 전환만 허용하므로
 * 최대 (버킷 수 − 1) 회로 묶인다.
 *
 * (2026-11-30 보충) 위 판단은 **산문**에 대해서는 그대로다 — 한국어·영어 산문 청크는 지금도 한
 * 글자도 줄지 않는다. 다만 표·JSON·숫자가 많은 문서는 같은 글자 수가 두세 배 토큰이라 청크 하나가
 * 창을 통째로 먹었으므로, 그런 청크에만 걸리는 토큰 상한을 청커에 덧댔다
 * (`chunker.ts` 의 `CHUNK_TOKEN_CEILING`).
 *
 * ## 이 관계는 테스트가 지킨다
 *
 * 값의 근거가 다시 조용히 거짓이 되지 않도록, `ollama-context-budget.test.ts` 가 실제
 * `buildPrompt` + `chunker` 로 기본 워크플로를 재서 **최상위 버킷에 닿지 않는지** 대조한다
 * (최상위 = 메모리·배율 모두 최대인 상태이므로 기본값이어서는 안 된다). 종전에는 이 모듈의
 * 테스트가 합성 문자열만 썼기 때문에 위 표의 어긋남을 한 번도 볼 수 없었다.
 */
export const CONTEXT_BUCKETS = [4096, 8192, 12288, 16384] as const;

/** 메모리 방어선 — Ollama 는 모델 상한까지 그대로 늘려 주므로 막는 것은 이 값뿐이다. */
const MAX_NUM_CTX: number = CONTEXT_BUCKETS[CONTEXT_BUCKETS.length - 1]!;

/** Ollama 서버 기본값. 이 아래로는 절대 내리지 않는다(내리면 종전보다 더 잘린다). */
export const DEFAULT_NUM_CTX = 4096;

/**
 * 출력용 예약 토큰. `num_ctx` 는 입력이 아니라 **입력+출력 총합**의 상한이므로, 입력에만
 * 맞추면 답변이 자라다가 컨텍스트에 걸려 잘린다(`done_reason: 'length'`).
 *
 * ## 왜 4096 인가 (실측 2026-11-30 — 실문서 요약 청크, 창 24,576 으로 잘림 없이 잰 출력 길이)
 *
 *   gemma4:e2b  27건   703 ~ **4,542**토큰   (본문 1,000토큰 남짓인 짧은 입력에서도 최대 2,480)
 *   gemma3      11건   559 ~ 2,983토큰
 *
 * 종전 값 2048 은 gemma3 기준으로도 빠듯했고(11건 중 2건 초과) gemma4 에서는 과반이 넘쳤다 —
 * 요약이 문장 중간에 끊기고 "AI 출력 한도" 표식이 붙었다. 4096 은 클라우드 세 프로바이더의 출력
 * 상한(`GENERATE_MAX_OUTPUT_TOKENS`)과 같은 값이라, 네 프로바이더가 요약 한 편에 같은 자리를 준다.
 *
 * 실제로 남는 자리는 이보다 크다: 추정 입력에 `SAFETY_FACTOR` 가 곱해져 있고 버킷으로 올림되므로
 * 기본 청크에서 5,000토큰 이상이 남는다(관측 최대 4,542 를 덮는다). 4096 은 **보장되는 하한**이다.
 *
 * ## 치르는 값
 *
 * 텍스트 생성은 이제 4096 버킷에 앉지 못한다(예약만으로 다 찬다). 짧은 프롬프트의 창이 4096 →
 * 8192 로 올라가고, 영어 문서의 기본 요약 청크도 8192 → 12288 로 한 단계 오른다(KV 메모리:
 * 단계당 gemma3 +0.08GB, llama3.2 +0.67GB). "입력이 짧으면 출력도 짧다" 는 전제로 짧은 프롬프트만
 * 2048 을 남기는 안도 쟀으나 위 실측이 그 전제를 깼다.
 */
export const OUTPUT_RESERVE_TOKENS = 4096;

/**
 * 추정 오차 흡수 계수. 아래 추정은 문자 종류 비율로 어림하는 것이라 실제 토크나이저와
 * 어긋난다. **과대추정은 버킷이 흡수하지만 과소추정은 곧 절단**이므로 위쪽으로 여유를 준다.
 */
export const SAFETY_FACTOR = 1.15;

/**
 * 글자 부류별 토큰 비용 — **글자 하나가 토큰 몇 개인가**(실측 보정, 2026-11-30 · Ollama 0.40.4).
 *
 * ## 왜 부류를 나누는가
 *
 * 종전 추정은 "CJK 면 1.3자/토큰, 아니면 3.5자/토큰" 둘뿐이었다. 그런데 실제 토크나이저에서
 * **숫자·줄바꿈·제어문자는 글자 하나가 거의 토큰 하나**다. 산문에서는 이 차이가 묻히지만 표·JSON·
 * 날짜가 많은 문서(API 명세서가 전형)에서는 추정이 실측의 **절반 아래**로 내려갔다:
 *
 *   실제 파일 10종을 4,000자씩 자른 89조각의 (추정 ÷ 실측) — 1 미만이 과소추정
 *                    종전  최저 · 10% · 중앙        현행  최저 · 10% · 중앙
 *   gemma4:e2b            0.31 · 0.44 · 0.70             0.88 · 0.95 · 1.07
 *   llama3.2              0.32 · 0.45 · 0.78             0.96 · 1.03 · 1.16
 *   exaone3.5             0.31 · 0.44 · 0.70             0.81 · 0.87 · 1.06
 *
 * (gemma3 는 gemma4:e2b 와 토크나이저가 같다. 종전의 최저값들은 아래 "제어문자" 문서에서 나왔다.)
 * 현행에서 `SAFETY_FACTOR` 를 곱하고도 실측에 못 미치는 조각은 exaone3.5 의 9개뿐이고 전부
 * `package-lock.json`(해시·URL 덩어리)이다 — 문서 9종에서는 세 모델 모두 0개.
 *
 * 추정이 작으면 `num_ctx` 가 작게 잡히고, 그 창을 입력이 다 먹어 **출력이 중간에 끊긴다**
 * (`done_reason: 'length'`). 심한 청크는 입력만으로 창을 넘겨 앞부분이 조용히 버려졌다
 * (실측 12,542토큰 vs 선택된 창 12,288).
 *
 * ## 값의 근거 (`/api/generate` raw + num_predict:1 의 prompt_eval_count)
 *
 *   부류            비용    실측 (gemma4:e2b=gemma3 · llama3.2 · exaone3.5)
 *   숫자            1.2    숫자열 1.00 · 0.33 · 1.00 — 사이에 낀 구분자(`-` `,` `:` 공백)도 토큰
 *                          하나씩이라 날짜·금액은 **글자당 1.0** 이다. 그 몫을 숫자에 얹었다
 *   줄바꿈          1.1    회귀값 1.09 · 1.00 · 1.29 — 줄이 끊기면 앞뒤 낱말의 병합도 깨진다
 *   한글·가나·한자  0.8    한국어 산문 0.53 · 0.61 · 0.46, 띄어쓰기 없으면 0.80 · 0.86 · 0.72
 *   ASCII 문장부호  0.6    회귀값 0.53 · 0.48 · 0.59
 *   그 밖의 문자    0.4    키릴 0.19 · 0.27 · 0.46 / 아랍 0.30 · 0.34 · 0.63 / 태국 0.33 · 0.43 · 0.99
 *   라틴 문자       0.25   영어 산문 0.18(세 모델 동일), 식별자·약어는 0.25~0.35
 *   공백·탭         0.2    회귀값 0.17 · 0.21 · 0.12 — 대개 뒤 낱말에 붙는다
 *   기호·전각·이모지 1.0    기호 0.9~1.4 / 전각 1.0~2.3
 *   제어문자        1.8    U+0000 하나가 1토큰이고, 뒤따르는 공백도 병합되지 않아 1토큰이 된다.
 *                          글꼴에 공백 매핑이 없는 PDF 는 공백 자리에 U+0000 이 나온다 — 실문서
 *                          2종에서 본문의 17%·28% 가 이것이었다
 *   조합형 자모     2.6    (QA36, 2026-12-02 · 넷째 열 qwen3.5:4b) 자소가 분리된(NFD) 한국어 1.12 · 2.97 ·
 *                          1.56 · 2.97 / 옛한글 1.76 · 2.90 · 2.22 · 2.94 — 자모 하나당, 공백·문장부호 몫을 뺀
 *                          값. 바이트 단위 토크나이저는 자모 하나(UTF-8 3바이트)에 거의 3토큰을 쓴다.
 *                          U+1100–11FF · U+A960–A97F · U+D7B0–D7FF 만이다 — 완성형 음절은 0.8 그대로
 *
 * 조합형 자모를 음절과 같은 0.8 로 세던 때는 NFD 문서(macOS 에서 만든 파일 · 일부 PDF)의 추정이 실측의
 * 3분의 1 까지 내려갔다(QA36: NFD 3,037자 → 추정 2,216 × 1.15 = 2,549, 실측 3,071 ~ 7,970). 음절 하나가
 * 자모 2~3개로 풀리는데 자모 하나를 음절보다 싸게 셌다. 2.6 은 네 모델의 위쪽이라 gemma4:e2b 에서는 NFD
 * 청크가 2.6배쯤 작게 잡힌다(호출이 늘 뿐 잘리지 않는다). 근본 해법은 추출 단계의 NFC 정규화다(그러면
 * 자모는 옛한글에만 남는다). 이 값이 제어문자보다 커서 `MAX_CHAR_TOKEN_COST` 도 2.6 이 된다.
 *
 * 표본과 실측값은 `__tests__/token-samples.ts` · `ollama-context.test.ts` 에 있다.
 *
 * ## 알려진 한계
 *
 * 글자 단위 선형 모델이라 문맥을 못 본다(한 글자짜리 낱말이 늘어선 수식·코드는 60% 수준까지
 * 낮게 잡힌다). 그리고 **exaone3.5 는 한국어·영어 밖에서 토큰을 훨씬 많이 쓴다**(중국어 글자당 1.43,
 * 태국어 0.99) — 그 조합까지 덮으려면 다른 모든 모델에서 창이 두 배가 되므로 맞추지 않았다.
 * 남는 오차는 `SAFETY_FACTOR` 와 버킷 올림, 출력 예약이 흡수한다.
 * **호환 자모**(U+3130–318F, `ㄱ.` `ㅇ` 목록 기호 · `ㅋㅋ`)도 0.8 보다 비싸다 — 호환 자모가 절반인 합성 표본에서
 * 자모 하나당 1.01 · 1.52 · 3.66 · 2.02(QA36). 문서에서는 줄머리 기호로 드문드문 나와 몫이 작아 이번에는 두었다.
 */
const COST_DIGIT = 1.2;
const COST_NEWLINE = 1.1;
const COST_CJK = 0.8;
const COST_PUNCT = 0.6;
const COST_OTHER_SCRIPT = 0.4;
const COST_LETTER = 0.25;
const COST_SPACE = 0.2;
const COST_SYMBOL = 1.0;
const COST_CONTROL = 1.8;
const COST_CONJOINING_JAMO = 2.6;

/** 글자 하나가 가질 수 있는 가장 큰 비용 — "이 길이의 글이 최악으로 몇 토큰인가" 를 셀 때 쓴다. */
export const MAX_CHAR_TOKEN_COST = Math.max(
  COST_DIGIT, COST_NEWLINE, COST_CJK, COST_PUNCT, COST_OTHER_SCRIPT, COST_LETTER, COST_SPACE, COST_SYMBOL, COST_CONTROL,
  COST_CONJOINING_JAMO,
);

/**
 * 비용의 **정수 단위** — 토큰 하나 = 20단위. 위 비용이 전부 0.05 의 배수라 정수로 떨어진다.
 *
 * 합을 부동소수로 내면 **더하는 순서에 따라 끝자리가 달라진다**. 청커는 단락을 쌓으며 더한 값과
 * 완성된 청크를 다시 센 값을 둘 다 쓰는데, 그 둘이 1e-11 쯤 어긋나 "들어간다" 던 묶음이 재검사에서
 * "넘친다" 로 뒤집혔다 — 마지막 한 글자가 따로 떨어진 청크가 나왔다(리뷰 2026-11-30). 정수로 세면
 * 순서와 무관하게 값이 같다. 비용을 0.05 배수가 아닌 값으로 바꾸려면 이 단위도 함께 바꿀 것
 * (`ollama-context.test.ts` 가 지킨다).
 */
export const TOKEN_COST_UNITS = 20;

const units = (cost: number): number => Math.round(cost * TOKEN_COST_UNITS);
const UNITS_CJK = units(COST_CJK);
const UNITS_OTHER_SCRIPT = units(COST_OTHER_SCRIPT);
const UNITS_SYMBOL = units(COST_SYMBOL);
const UNITS_CONJOINING_JAMO = units(COST_CONJOINING_JAMO);

/** ASCII 128자의 비용표(정수 단위) — 문자열을 한 번 훑으면서 조회만 하면 되도록 미리 채운다. */
const ASCII_UNITS: readonly number[] = (() => {
  const table = new Array<number>(128).fill(units(COST_PUNCT));
  for (let c = 0; c < 32; c++) table[c] = units(COST_CONTROL);
  table[127] = units(COST_CONTROL);
  table[9] = units(COST_SPACE);
  table[32] = units(COST_SPACE);
  table[10] = units(COST_NEWLINE);
  table[13] = units(COST_NEWLINE);
  for (let c = 48; c <= 57; c++) table[c] = units(COST_DIGIT);
  for (let c = 65; c <= 90; c++) table[c] = units(COST_LETTER);
  for (let c = 97; c <= 122; c++) table[c] = units(COST_LETTER);
  return table;
})();

/**
 * UTF-16 코드 유닛 하나의 토큰 비용 — 정수 단위(`TOKEN_COST_UNITS` 분의 1 토큰).
 *
 * 코드 유닛 단위라 BMP 밖 글자(이모지 등 서로게이트 쌍)는 두 번 세어 2.0토큰이 된다 — 실측
 * 0.56~1.43/유닛 범위 안이다.
 */
export function charTokenCostUnits(code: number): number {
  if (code < 128) return ASCII_UNITS[code]!;
  // 한글 완성형 · 통합 한자 · 가나 · 호환 자모
  if (
    (code >= 0xAC00 && code <= 0xD7AF) || (code >= 0x4E00 && code <= 0x9FFF)
    || (code >= 0x3040 && code <= 0x30FF) || (code >= 0x3130 && code <= 0x318F)
  ) return UNITS_CJK;
  // 조합형 한글 자모(NFD 한국어 · 옛한글) — 한글 자모 · 확장 자모 A · 확장 자모 B (QA36)
  if (
    (code >= 0x1100 && code <= 0x11FF) || (code >= 0xA960 && code <= 0xA97F)
    || (code >= 0xD7B0 && code <= 0xD7FF)
  ) return UNITS_CONJOINING_JAMO;
  // U+2000 아래의 나머지 = 악센트 라틴·그리스·키릴·히브리·아랍·인도계·태국 등 소리글자.
  if (code < 0x2000) return UNITS_OTHER_SCRIPT;
  // 그 위 = 일반 문장부호·화살표·수학기호·도형·전각·서로게이트.
  return UNITS_SYMBOL;
}

/**
 * 글의 비용 합 — 정수 단위. 글자별 비용의 합이라 **이어 붙인 문자열의 값 = 각 값의 합**이고,
 * 정수라 그 등식이 끝자리까지 성립한다. 청커가 단락을 쌓으면서 예산을 셀 때 이 성질을 쓴다.
 */
export function estimateTokenCostUnits(text: string): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) total += charTokenCostUnits(text.charCodeAt(i));
  return total;
}

/**
 * 프롬프트의 토큰 수를 어림한다.
 *
 * 과대추정은 버킷이 흡수하지만 **과소추정은 곧 절단**이다. 그래서 부류별 비용은 세 토크나이저
 * 실측의 위쪽에 맞췄다(한국어 산문은 실측 1.9자/토큰인데 여기서는 1.5자/토큰쯤으로 본다).
 * 청커(`chunker.ts`)도 청크의 토큰 상한을 같은 비용표(`estimateTokenCostUnits`)로 센다 — 양쪽이
 * 같은 자로 재야 "청크는 들어간다고 봤는데 창은 모자란" 어긋남이 생기지 않는다.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(estimateTokenCostUnits(text) / TOKEN_COST_UNITS);
}

/**
 * 이 요청에 쓸 `num_ctx`.
 *
 * system 과 prompt 를 **함께** 센다 — Ollama 는 둘을 하나의 컨텍스트에 넣으므로 한쪽만 세면
 * 그 크기만큼이 그대로 절단분이 된다.
 */
function requiredTokens(system: string, prompt: string, outputReserve = OUTPUT_RESERVE_TOKENS): number {
  return Math.ceil(budgetedInputTokens(system, prompt) + outputReserve);
}

/** 입력(system + prompt)이 차지할 토큰 — 추정에 안전계수를 곱한, 예산에 쓰는 값. */
function budgetedInputTokens(system: string, prompt: string): number {
  return (estimateTokens(system) + estimateTokens(prompt)) * SAFETY_FACTOR;
}

/**
 * @param outputReserve 이 호출이 실제로 낼 수 있는 출력의 상한. 생략하면 요약 한 편 분량
 *   (`OUTPUT_RESERVE_TOKENS`)을 잡는다.
 *
 *   QA33(M): Vision 경로는 `num_predict` 로 출력을 300(이미지 분석)·2000(OCR)토큰에 묶어 두고도
 *   2048 을 예약하고 있었다. 예약이 실제 상한보다 크면 그만큼 버킷이 위로 밀려 **쓰지도 않을
 *   메모리**를 잡는다(이미지 분석은 실측 4,740토큰 → 8192 였는데, 예약을 실제 상한으로 낮추면
 *   4096 에 앉는다). 반대로 예약이 실제보다 작으면 답변이 창에 걸려 잘리므로, 이 인자는 호출부의
 *   `num_predict` 와 **같은 값**이어야 한다.
 */
export function resolveNumCtx(system: string, prompt: string, outputReserve?: number): number {
  const needed = requiredTokens(system, prompt, outputReserve);
  for (const bucket of CONTEXT_BUCKETS) {
    if (needed <= bucket) return bucket;
  }
  // 상한을 넘는 프롬프트는 여기서 막지 못한다(자르는 것은 호출부 예산의 몫이다).
  // 다만 메모리는 이 상한이 지킨다 — Ollama 는 모델 상한까지 그대로 늘려 준다.
  return MAX_NUM_CTX;
}

/**
 * 모델별 "최근 사용 버킷" — 내려가지 않는다 (QA32 A-1).
 *
 * ## 왜 필요한가 (실측)
 * 버킷을 쓴 근거는 "한 활동 안에서 값이 변하지 않는다" 였는데 **실제 문서에서 성립하지 않았다**.
 * 요약 지시문(ko/full = 1,461자, 인용 규칙 블록이 그중 861자)을 포함하면 8192→16384 경계가
 * 청크 **5,914자**에 오는데, chunker 의 청크 상한은 라벨 포함 **6,174자**다. 즉 경계가 상한
 * 아래라 문단 길이가 고르지 않은 실제 PDF 의 청크들이 경계 양옆에 흩어진다. 한국어 40쪽 문서
 * 실측에서 22청크 중 **전환 8회 = 재로드 8 × 2.8초 = 22.4초**가 났다.
 *
 * ## 왜 이 방식인가
 * 전환의 대다수는 **하강**(큰 청크 뒤에 작은 청크)이고, 하강은 아무 이득이 없다 — 이미 그
 * 크기로 로드된 모델을 굳이 작게 다시 로드하는 것뿐이다. 상승만 허용하면 한 문서 안에서
 * 재로드는 **최대 버킷 수 − 1 회**로 묶인다.
 *
 * 메모리는 keep_alive 만료 시 Ollama 가 모델을 내리면서 함께 회수되므로 영구 점유가 아니다.
 * 모델이 바뀌면 어차피 다른 모델이 로드되므로 키를 분리한다.
 */
const stickyByModel = new Map<string, number>();

/** 하강 전환을 없앤 최종 `num_ctx`. 같은 모델에서 한 번 올라간 창은 내리지 않는다. */
export function stickyNumCtx(model: string, computed: number): number {
  const prev = stickyByModel.get(model) ?? 0;
  const next = Math.max(prev, computed);
  stickyByModel.set(model, next);
  return next;
}

/**
 * sticky 상태를 비운다.
 *
 * QA33(L): 종전에는 테스트 전용 리셋만 있어 프로세스 수명 내내 값이 남았다. 한 번 큰 창을 쓴
 * 모델은 keep_alive 만료로 Ollama 가 이미 내려놓은 뒤에도 다음 **짧은** 요청을 최대 창으로
 * 재로드하게 된다 — sticky 의 근거("이미 그 크기로 로드돼 있으니 내릴 이유가 없다")가 모델이
 * 언로드된 시점에 사라지는데, 그 사실이 상태에 반영되지 않았다. 앱 정리 시점에 함께 비운다.
 */
export function resetStickyNumCtx(): void {
  stickyByModel.clear();
}

/** 테스트 전용 별칭 — 스위트 간 누수 방지용(동작은 위와 같다). */
export function __resetStickyNumCtxForTest(): void {
  resetStickyNumCtx();
}

/**
 * 이 프롬프트가 상한을 **넘어서** 여전히 앞부분이 잘리는가 (QA32 A/C).
 *
 * `resolveNumCtx` 는 초과분을 조용히 클램프한다. 그런데 호출부 예산(`maxChunkSize` 는 설정에서
 * 최대 16000토큰까지 허용된다)이 이 상한을 모르기 때문에, 라틴 문서 + 큰 청크 설정에서는
 * **수정 전과 똑같이 앞부분부터 잘리는 구간**이 남는다. 그 사실을 호출부가 사용자에게 알릴 수
 * 있도록 판정만 분리해 내보낸다 — 조용히 나빠지는 것이 이 라운드가 없애려는 바로 그 실패다.
 */
export function exceedsMaxContext(system: string, prompt: string): boolean {
  // **입력만** 본다. 종전에는 출력 예약까지 더해 판정했는데, 그러면 입력은 통째로 들어가고 출력
  // 자리만 예약보다 좁은 구간에서도 "문서 앞부분만 읽었다" 고 알리게 된다 — 사실이 아니다.
  // 그 구간에서 실제로 날 수 있는 일(출력이 창에 걸림)은 **응답**이 따로 알린다. 모델 계열에 따라
  // 두 가지다(실측 2026-11-30, Ollama 0.40.4): gemma3·gemma4 는 멈추고 `done_reason: 'length'`,
  // llama3.2·exaone3.5 는 앞쪽 문맥을 밀어내며 계속 써서 `stop` 으로 끝나되 총 토큰이 창을 넘는다.
  // 둘 다 ai-service 의 스트림 처리가 읽는다(`detectTruncation` · `detectContextOverflow`).
  return budgetedInputTokens(system, prompt) > MAX_NUM_CTX;
}

/**
 * 무진전 감시견의 시간 상한에 곱할 배율 (QA32 A-2).
 *
 * 감시견들은 **토큰 수신**만 진전 신호로 본다. 그런데 첫 토큰이 나오기까지는 프롬프트 평가가
 * 끝나야 하고, 그 작업량은 `num_ctx` 에 비례한다. 수정 전에는 Ollama 가 4096 에서 프롬프트를
 * 잘라 버려 평가량이 하드캡돼 있었는데, 이제 최대 4배가 된다 — 같은 120초 상한이면 **정상
 * 스트림을 감시견이 죽인다**(QA20 A-High 가 이미지 분석 단계에서 겪은 것과 같은 클래스).
 *
 * 기준선(4096) 대비 비율을 그대로 쓴다. 상한을 늘린 만큼만 기다린다는 뜻이라 폭주 방어는 유지된다.
 *
 * 출력 예약이 4096 이 된 뒤로 텍스트 생성의 가장 작은 창은 8192 다 — 즉 **최소 배율이 2** 다
 * (무응답 판정: main idle 60 → 120초, 렌더러 IPC 120 → 240초). 배율을 "프롬프트 크기" 기준으로
 * 다시 잡아 1 로 되돌리는 안은 택하지 않았다: 추정이 실제보다 작을 때 창을 채우는 만큼의 평가
 * 시간은 여전히 창 크기가 정하고, 되돌리면 한국어 기본 청크(12288)의 상한이 180 → 120초로
 * **줄어** 정상 스트림을 죽이는 쪽으로 간다. 죽은 스트림을 늦게 알아채는 편이 덜 나쁘다.
 */
export function numCtxTimeoutScale(numCtx: number): number {
  return Math.max(1, numCtx / DEFAULT_NUM_CTX);
}

/**
 * 이 배율이 가질 수 있는 최댓값 (QA33 H1).
 *
 * 렌더러 요약 감시견은 자기 run 이 실제로 어떤 창을 쓸지 알 수 없다 — 청크마다 다르고
 * `stickyNumCtx` 로 올라간다. 그쪽은 main 의 **백업**이므로 상한을 써서 느슨한 쪽으로 튼다.
 */
export const MAX_NUM_CTX_TIMEOUT_SCALE = numCtxTimeoutScale(MAX_NUM_CTX);
