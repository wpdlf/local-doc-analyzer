import { describe, it, expect, beforeEach } from 'vitest';
import {
  CONTEXT_BUCKETS,
  DEFAULT_NUM_CTX,
  OUTPUT_RESERVE_TOKENS,
  SAFETY_FACTOR,
  TOKEN_COST_UNITS,
  MAX_CHAR_TOKEN_COST,
  charTokenCostUnits,
  estimateTokenCostUnits,
  estimateTokens,
  resolveNumCtx,
  stickyNumCtx,
  exceedsMaxContext,
  numCtxTimeoutScale,
  __resetStickyNumCtxForTest,
} from '../ollama-context';
import { TOKEN_SAMPLES } from './token-samples';

/**
 * 실측 근거(2026-09-03, Ollama 0.23.4 + gemma3):
 *
 *  - `num_ctx` 를 보내지 않으면 서버 기본값 **4096** 이 적용된다. 프롬프트가 그것을 넘으면
 *    **앞부분부터** 조용히 버려지고 `done_reason` 은 `stop` 이라 아무 신호도 없다
 *    (Q&A 8000자 = 4,200토큰 → 104토큰 잘림 / 컬렉션 12000자 = 6,263토큰 → 2,167토큰(35%) 잘림).
 *    앱의 기존 `detectTruncation` 은 `done_reason === 'length'`(**출력** 절단)만 보므로 못 잡는다.
 *  - `num_ctx` 가 바뀌면 모델이 **재로드**된다(2.8초). 그래서 정확값이 아니라 **버킷**을 쓴다 —
 *    같은 활동 안에서 값이 변하지 않아야 청크마다 재로드가 나지 않는다.
 *  - 고정 큰 값은 쓸 수 없다: KV 비용이 모델마다 다르다(4096→16384 에서 gemma3 +0.25GB,
 *    llama3.2 **+2.00GB**). 그래서 필요한 만큼만 올린다.
 *  - 모델 상한을 넘겨 보내도 에러가 아니라 Ollama 가 클램프한다(200000 → 131072, 총 7.24GB) —
 *    즉 **우리 쪽 상한이 유일한 메모리 방어선**이다.
 */

describe('estimateTokens — 과소추정이 곧 절단이므로 넉넉하게 잡는다', () => {
  it('빈 문자열은 0', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('한글은 영어보다 토큰을 많이 쓴다 (같은 글자 수 기준)', () => {
    const ko = '운영체제는 프로세스를 관리한다'.repeat(20);
    const en = 'the operating system manages'.repeat(20);
    expect(ko.length).toBeGreaterThan(0);
    expect(estimateTokens(ko)).toBeGreaterThan(estimateTokens(en.slice(0, ko.length)));
  });

  /**
   * 실측 대조 — 이 두 지점이 추정식의 기준점이다. 실제보다 **낮게** 추정하면 절단이 나므로
   * 하한만 못박는다(위로는 여유가 있어도 버킷이 흡수한다).
   *   한국어 6,000자 → 실측 3,170토큰 / 영어 16,000자 → 실측 2,784토큰
   */
  it('실측된 토큰 수를 밑돌지 않는다 (한국어 6,000자 ≥ 3,170)', () => {
    const ko = '운영체제는 프로세스와 스레드를 관리하며 CPU 스케줄링 정책에 따라 실행 순서를 정한다. '.repeat(200).slice(0, 6000);
    expect(estimateTokens(ko)).toBeGreaterThanOrEqual(3170);
  });

  it('실측된 토큰 수를 밑돌지 않는다 (영어 16,000자 ≥ 2,784)', () => {
    const en = 'The operating system manages processes and threads according to the scheduling policy. '.repeat(300).slice(0, 16000);
    expect(estimateTokens(en)).toBeGreaterThanOrEqual(2784);
  });
});

/**
 * 비용은 **정수 단위**(1/20 토큰)로 센다 (2026-11-30 리뷰).
 * 부동소수 합은 더하는 순서에 따라 끝자리가 달라져, 청커가 "단락을 쌓으며 더한 값" 과 "완성된 청크를
 * 다시 센 값" 을 견줄 때 경계에서 판정이 뒤집혔다(마지막 한 글자가 따로 떨어진 청크).
 */
describe('토큰 비용의 정수 단위', () => {
  // 부류별 대표 글자와 그 단위. 비용을 0.05 의 배수가 아닌 값으로 바꾸면 단위로 옮길 때 반올림돼
  // 추정이 조용히 달라진다 — 그때는 TOKEN_COST_UNITS 도 함께 바꾸고 이 표를 고칠 것.
  const NUL = String.fromCharCode(0);
  const LF = String.fromCharCode(10);
  it.each([
    ['숫자', '7', 24], ['줄바꿈', LF, 22], ['한글', '가', 16], ['ASCII 문장부호', '.', 12],
    ['그 밖의 소리글자', 'é', 8], ['ASCII 글자', 'a', 5], ['공백', ' ', 4], ['기호', '→', 20], ['제어문자', NUL, 36],
  ])('%s 한 글자 = %s → %i 단위', (_name, ch, units) => {
    expect(TOKEN_COST_UNITS).toBe(20);
    expect(charTokenCostUnits(ch.charCodeAt(0))).toBe(units);
  });

  it('이어 붙인 글의 비용은 각 비용의 합과 끝자리까지 같다', () => {
    const pieces = Object.values(TOKEN_SAMPLES);
    let sum = 0;
    for (const piece of pieces) sum += estimateTokenCostUnits(piece);
    expect(Number.isInteger(sum)).toBe(true);
    expect(estimateTokenCostUnits(pieces.join(''))).toBe(sum);
    // 순서를 바꿔 더해도 같다.
    expect(estimateTokenCostUnits([...pieces].reverse().join(''))).toBe(sum);
  });

  // 손으로 센 값과 맞춘다(구현식을 그대로 옮겨 적은 대조는 식이 틀려도 같이 틀린다).
  it.each([
    ['', 0],
    ['abcd', 1],          // 5 × 4 = 20단위 = 정확히 1토큰
    ['abcde', 2],         // 25단위 → 올림
    ['77777', 6],         // 24 × 5 = 120단위 = 정확히 6토큰
    ['가나다', 3],        // 16 × 3 = 48단위 → 2.4 → 올림
    [`a1 가.${LF}`, 5],   // 5 + 24 + 4 + 16 + 12 + 22 = 83단위 → 4.15 → 올림
    [NUL.repeat(10), 18], // 36 × 10 = 360단위 = 정확히 18토큰
  ])('estimateTokens(%j) = %i — 단위 합을 토큰으로 올림한다', (text, tokens) => {
    expect(estimateTokens(text)).toBe(tokens);
  });

  // QA36: 조합형 자모 세 범위의 양 끝과 바로 바깥. 글자는 코드포인트로 만든다(자모 원시 문자는 편집기에서
  // 보이지 않거나 앞 글자와 합쳐져, 표가 무엇을 지키는지 읽을 수 없다).
  it.each([
    ['한글 자모 첫 글자 U+1100', 52, 0x1100], ['한글 자모 끝 U+11FF', 52, 0x11FF],
    ['확장 자모 A 첫 글자 U+A960', 52, 0xA960], ['확장 자모 A 끝 U+A97F', 52, 0xA97F],
    ['확장 자모 B 첫 글자 U+D7B0', 52, 0xD7B0], ['확장 자모 B 끝 U+D7FF', 52, 0xD7FF],
    ['완성형 범위 끝 U+D7AF — 그대로', 16, 0xD7AF], ['호환 자모 U+3131 — 그대로', 16, 0x3131],
    ['확장 자모 A 바로 뒤 U+A980 — 기호 그대로', 20, 0xA980], ['한글 자모 바로 앞 U+10FF — 소리글자 그대로', 8, 0x10FF],
  ])('%s → %i 단위', (_name, units, code) => {
    expect(charTokenCostUnits(code)).toBe(units);
  });

  it('MAX_CHAR_TOKEN_COST 는 실제로 가장 비싼 글자의 비용이다', () => {
    let max = 0;
    for (let code = 0; code <= 0xFFFF; code++) max = Math.max(max, charTokenCostUnits(code));
    expect(MAX_CHAR_TOKEN_COST * TOKEN_COST_UNITS).toBe(max);
  });
});

/**
 * 실측 대조 (2026-11-30, Ollama 0.40.4).
 *
 * `/api/generate` 를 `raw: true` + `num_predict: 1` 로 불러 `prompt_eval_count` 를 읽었다
 * (벤치: `.superpowers/bench/tokens-raw.bench.ts`, 표본: `token-samples.ts` — 같은 문자열이다).
 * 열 순서: **gemma4:e2b**(gemma3 와 토크나이저가 같아 값도 같다) · **llama3.2** · **exaone3.5**
 *
 * 종전 추정식은 글자를 "CJK(1.3자/토큰) 아니면 나머지(3.5자/토큰)" 둘로만 갈랐다. 그런데 실제
 * 토크나이저에서 **숫자·줄바꿈·제어문자는 글자 하나가 거의 토큰 하나**다(3.5자/토큰이 아니라 1자/토큰).
 * 표·JSON·날짜가 많은 실문서(API 명세서)에서 추정이 실측의 **절반**까지 내려갔고(73조각 중 최저 0.52),
 * 그만큼 `num_ctx` 가 작게 잡혀 출력이 창에 걸려 잘렸다(`done_reason: 'length'`). 입력만으로 창을
 * 넘겨 앞부분이 조용히 버려진 청크도 있었다(실측 12,542토큰 vs 선택된 창 12,288).
 */
const MEASURED_TOKENS: Record<string, readonly [number, number, number]> = {
  ko_prose: [1593, 1815, 1381],
  en_prose: [529, 529, 529],
  ko_lines: [2540, 2594, 2348],
  en_lines: [1051, 1051, 1146],
  ko_nospace: [1850, 1981, 1658],
  digits_run: [2000, 667, 2000],
  digits_spaced: [2000, 1296, 2000],
  digits_grouped: [2000, 1358, 2000],
  json: [1088, 990, 1188],
  json_lines: [1400, 999, 1468],
  table_cells: [1352, 1352, 1190],
  newlines_blank: [1100, 1100, 1300],
  nul_space: [800, 800, 800],
  nul_words: [1255, 1146, 1091],
  url: [907, 639, 934],
  hex_uuid: [1870, 1424, 1870],
  mixed_ko_en: [1520, 1398, 1521],
  api_doc: [1864, 1456, 1870],
  ru_prose: [583, 810, 1365],
};

describe('estimateTokens — 실제 토크나이저 실측과의 대조', () => {
  const sample = (name: string): string => {
    const text = TOKEN_SAMPLES[name];
    if (text === undefined) throw new Error(`표본 없음: ${name}`);
    return text;
  };
  const worst = (name: string): number => Math.max(...MEASURED_TOKENS[name]!);

  // 실문서에 흔한 부류 전부 — 산문, 줄 단위로 끊긴 표, JSON, 숫자·날짜, URL·식별자, 제어문자.
  const covered = [
    'ko_prose', 'en_prose', 'ko_lines', 'en_lines', 'ko_nospace', 'mixed_ko_en',
    'digits_run', 'digits_spaced', 'digits_grouped', 'json', 'json_lines', 'table_cells',
    'newlines_blank', 'url', 'hex_uuid', 'api_doc', 'nul_space', 'nul_words',
  ];

  it.each(covered)('%s — 안전계수까지 곱하면 세 토크나이저의 실측을 밑돌지 않는다', (name) => {
    // num_ctx 는 (추정 × SAFETY_FACTOR + 출력 예약)으로 고르므로, 지켜야 할 것은 이 곱이다.
    const budgeted = estimateTokens(sample(name)) * SAFETY_FACTOR;
    expect(budgeted, `${name}: 추정 ${estimateTokens(sample(name))} × ${SAFETY_FACTOR} < 실측 ${worst(name)}`)
      .toBeGreaterThanOrEqual(worst(name));
  });

  it('숫자·줄바꿈·제어문자는 글자 하나를 토큰 하나로 본다 (종전: 3.5자에 토큰 하나)', () => {
    expect(estimateTokens('7'.repeat(1000))).toBeGreaterThanOrEqual(1000);
    expect(estimateTokens(String.fromCharCode(10).repeat(1000))).toBeGreaterThanOrEqual(1000);
    expect(estimateTokens(String.fromCharCode(0).repeat(1000))).toBeGreaterThanOrEqual(1000);
  });

  it('산문은 부풀리지 않는다 — 과대추정은 청크를 줄이고 창을 키우는 비용이다', () => {
    // 가장 토큰을 적게 쓰는 토크나이저 기준으로도 1.5배 안쪽.
    for (const name of ['ko_prose', 'en_prose']) {
      const least = Math.min(...MEASURED_TOKENS[name]!);
      expect(estimateTokens(sample(name)), name).toBeLessThanOrEqual(least * 1.5);
    }
  });

  /**
   * QA36: 자소가 분리된(NFD) 한국어와 옛한글 — 조합형 자모만으로 된 글.
   * 실측 2026-12-02(Ollama localhost, 위와 같은 방법 · 같은 표본). 열: gemma4:e2b · llama3.2 · exaone3.5 · qwen3.5:4b
   *
   * 자모를 한글 음절과 같은 0.8 로 세던 때는 NFD 표본(3,037자)이 2,216 × 1.15 = 2,549 로 잡혀 **네 모델 모두**
   * 밑돌았다 — 기본 모델 gemma4:e2b 3,071, 바이트 단위 토크나이저(llama3.2 · qwen3.5)는 7,970(자모 하나에
   * 약 3토큰). 같은 내용의 NFC(1,500자)는 gemma4:e2b 에서 약 800토큰이다 — 정규화가 근본 해법이고(렌더러 추출
   * 단계), 이 비용은 그 전에 창이 모자라 조용히 잘리는 것을 막는 안전망이다.
   */
  const MEASURED_JAMO_TOKENS: Record<string, readonly [number, number, number, number]> = {
    ko_nfd: [3071, 7970, 4234, 7970],
    old_hangul: [2544, 4174, 3195, 4239],
  };

  it.each(Object.keys(MEASURED_JAMO_TOKENS))('%s — 안전계수까지 곱하면 네 토크나이저의 실측을 밑돌지 않는다', (name) => {
    const worstJamo = Math.max(...MEASURED_JAMO_TOKENS[name]!);
    const budgeted = estimateTokens(sample(name)) * SAFETY_FACTOR;
    expect(budgeted, `${name}: 추정 ${estimateTokens(sample(name))} × ${SAFETY_FACTOR} < 실측 ${worstJamo}`)
      .toBeGreaterThanOrEqual(worstJamo);
  });

  it('NFD 로 풀린 한국어도 원래의 NFC 한국어 산문 추정은 바꾸지 않는다', () => {
    // 자모 비용은 자모에만 붙는다 — 완성형 음절로 된 보통 문서의 추정(=청크 크기 · 창)은 그대로다.
    const nfc = sample('ko_nfd').normalize('NFC');
    expect(nfc).toBe(sample('ko_prose').slice(0, 1500));
    expect(estimateTokens(sample('ko_prose'))).toBe(1971);
  });

  it('키릴 같은 다른 문자 체계를 기호처럼 글자당 토큰 하나로 세지 않는다', () => {
    // 비-ASCII 를 한 부류로 묶으면 러시아어 문서가 실측(글자당 0.19~0.46토큰)의 2~5배로 잡힌다.
    const ru = sample('ru_prose');
    expect(estimateTokens(ru)).toBeLessThan(ru.length * 0.5);
    expect(estimateTokens(ru) * SAFETY_FACTOR).toBeGreaterThanOrEqual(MEASURED_TOKENS.ru_prose![1]);
  });
});

describe('resolveNumCtx — 버킷 선택', () => {
  /**
   * 종전에는 "짧은 프롬프트는 기본값(4096)에 머문다 — 현행 동작 무회귀" 였다. 그 전제는 "입력이
   * 짧으면 출력도 짧다" 인데 **실측에서 성립하지 않았다**(2026-11-30, gemma4:e2b, 창을 넉넉히 준 채):
   *
   *   입력 1,239 → 출력 1,470 / 입력 1,855 → 2,385 / 입력 1,917 → **2,480**(합 4,397 > 4,096)
   *
   * 본문이 1,000토큰 남짓이어도 요약을 2,000토큰 넘게 쓴다. 4096 에 두면 그 요약이 창에 걸려 끊긴다.
   */
  it('짧은 프롬프트도 출력 예약을 채우려면 기본값(4096)을 넘는다', () => {
    expect(DEFAULT_NUM_CTX).toBe(4096);
    expect(resolveNumCtx('시스템', '짧은 질문')).toBe(8192);
  });

  it('출력 상한이 정해진 호출은 그 값만 예약하므로 여전히 4096 에 앉는다 (Vision 경로)', () => {
    // 첫 버킷이 죽은 값이 아님을 못박는다 — 이미지 분석은 num_predict 300 으로 묶여 있다.
    expect(resolveNumCtx('', '이미지를 설명해 주세요', 300)).toBe(DEFAULT_NUM_CTX);
  });

  /**
   * 출력 길이 실측(2026-11-30, 실문서 요약 청크, 창 24,576 으로 잘림 없이):
   *   gemma4:e2b 27건 — 703 ~ **4,542**토큰(중앙 2,300대) · gemma3 11건 — 559 ~ 2,983토큰
   * 종전 예약 2,048 로는 gemma4 요약의 과반이 들어가지 않는다. 클라우드 세 프로바이더의 출력
   * 상한(4,096)과 같은 값으로 맞춘다.
   */
  it.each([200, 1000, 1800, 3000, 5000, 6500, 9000])(
    '입력이 약 %i토큰일 때 고른 창에 출력 자리 4,096토큰이 남는다',
    (tokens) => {
      const text = '가'.repeat(Math.round(tokens / 0.8));
      const input = estimateTokens(text) * SAFETY_FACTOR;
      expect(OUTPUT_RESERVE_TOKENS).toBe(4096);
      expect(resolveNumCtx('', text) - input, `입력 ${Math.round(input)} → 창 ${resolveNumCtx('', text)}`)
        .toBeGreaterThanOrEqual(4096);
    },
  );

  /**
   * ⚠️ 설계 초안은 "기본 요약 청크는 4096 에 머물러 무회귀" 를 전제했는데 **틀렸다**.
   * 실측: 입력 3,158토큰 + 출력 765토큰 = 3,923 / 4,096 — 창의 **96%** 를 쓰고 있었다
   * (여유 173토큰). 이번 출력이 안 잘린 것은 요약이 짧게 끝나서일 뿐이고, 조금만 길어지면
   * `done_reason: 'length'` 로 끊긴다. 입력만 보고 "들어간다" 고 판정한 것이 오류였다 —
   * `num_ctx` 는 입력+출력 **총합**의 상한이다.
   */
  // 아래 셋은 "4096 보다 크다" 만 보던 테스트다. 출력 예약이 4096 이 된 뒤로는 **빈 프롬프트가 아니면
  // 무엇이든** 4096 보다 크므로 그 단언은 아무것도 지키지 못한다(리뷰 지적). 실제 버킷을 못박는다 —
  // 추정식이나 예약을 바꾸면 여기가 깨지고, 그것이 의도다(값을 다시 재서 고칠 것).
  it('요약 청크(한국어 6,000자)는 출력 여유까지 보면 12288 이다', () => {
    const chunk = '운영체제는 프로세스와 스레드를 관리하며 CPU 스케줄링 정책에 따라 실행 순서를 정한다. '.repeat(200).slice(0, 6000);
    // 추정 3,787 × 1.15 + 4,096 = 8,451 — 8192 를 259토큰 넘는다.
    expect(resolveNumCtx('요약 지시문', chunk)).toBe(12288);
  });

  it('Q&A 컨텍스트(8,000자)는 12288 — 서버 기본값이면 잘리던 경로', () => {
    const ctx = '운영체제는 프로세스와 스레드를 관리하며 CPU 스케줄링 정책에 따라 실행 순서를 정한다. '.repeat(200).slice(0, 8000);
    expect(resolveNumCtx('시스템', ctx)).toBe(12288);
  });

  it('컬렉션 교차 요약(12,000자)은 16384 — 35% 잘리던 경로', () => {
    const ctx = '운영체제는 프로세스와 스레드를 관리하며 CPU 스케줄링 정책에 따라 실행 순서를 정한다. '.repeat(300).slice(0, 12000);
    expect(resolveNumCtx('시스템', ctx)).toBe(16384);
  });

  it('버킷 값만 반환한다 (임의 값이면 요청마다 모델이 재로드된다)', () => {
    for (const chars of [1000, 5000, 9000, 13000, 30000, 90000]) {
      const text = '가'.repeat(chars);
      expect(CONTEXT_BUCKETS, `${chars}자 → 버킷 밖의 값`).toContain(resolveNumCtx('s', text));
    }
  });

  it('아무리 커도 상한을 넘지 않는다 (Ollama 는 모델 상한까지 클램프할 뿐 막지 않는다)', () => {
    const huge = '가'.repeat(500_000);
    expect(resolveNumCtx('시스템', huge)).toBe(CONTEXT_BUCKETS[CONTEXT_BUCKETS.length - 1]);
  });

  it('system 과 prompt 를 **함께** 센다 (한쪽만 세면 그만큼이 절단분이 된다)', () => {
    // 둘 다 상한에 걸리는 크기를 쓰면 비교가 성립하지 않는다 — 버킷 경계를 **넘게 하는**
    // 크기로 잡아야 system 을 세는지 아닌지가 드러난다(초판이 9000자씩이라 둘 다 16384 였다).
    const prompt = '가'.repeat(3000);
    const system = '가'.repeat(3000);
    expect(resolveNumCtx('', prompt)).toBe(8192);
    expect(resolveNumCtx(system, prompt)).toBeGreaterThan(8192);
  });

  it('출력 예약분을 더한다 — num_ctx 는 입력+출력 총합이라 입력만 맞추면 답이 잘린다', () => {
    // 예약이 없다면 4096 에 딱 맞았을 크기가, 예약 때문에 다음 버킷으로 올라가야 한다.
    const text = '가'.repeat(Math.floor((4096 - OUTPUT_RESERVE_TOKENS / 2) * 1.5));
    expect(OUTPUT_RESERVE_TOKENS).toBeGreaterThan(0);
    expect(resolveNumCtx('', text)).toBeGreaterThan(4096);
  });

  it('버킷은 오름차순이고 4096 에서 시작한다', () => {
    expect(CONTEXT_BUCKETS[0]).toBe(DEFAULT_NUM_CTX);
    for (let i = 1; i < CONTEXT_BUCKETS.length; i++) {
      expect(CONTEXT_BUCKETS[i]!).toBeGreaterThan(CONTEXT_BUCKETS[i - 1]!);
    }
  });
});

/**
 * QA32(A-1): 버킷의 근거였던 "한 활동 안에서 값이 변하지 않는다" 가 실제 문서에서 깨졌다 —
 * 요약 지시문(1,461자)을 포함하면 8192→16384 경계가 청크 5,914자에 오는데 chunker 의 청크
 * 상한은 라벨 포함 6,174자다. 경계가 상한 **아래**라 청크들이 양옆에 흩어지고, 한국어 40쪽
 * 실측에서 22청크 중 전환 8회(재로드 22.4초)가 났다.
 */
describe('stickyNumCtx — 하강 전환 제거', () => {
  beforeEach(() => { __resetStickyNumCtxForTest(); });

  it('올라간 창은 내려오지 않는다 (재로드의 대다수가 하강이다)', () => {
    expect(stickyNumCtx('gemma3', 8192)).toBe(8192);
    expect(stickyNumCtx('gemma3', 16384)).toBe(16384);
    expect(stickyNumCtx('gemma3', 4096)).toBe(16384);
    expect(stickyNumCtx('gemma3', 8192)).toBe(16384);
  });

  it('모델이 다르면 서로 끌어올리지 않는다 (다른 모델은 어차피 별도 로드다)', () => {
    stickyNumCtx('gemma3', 16384);
    expect(stickyNumCtx('llama3.2', 4096)).toBe(4096);
  });

  it('청크 수열의 전환 횟수를 단언한다 (값 하나씩 보면 요동을 못 잡는다)', () => {
    // 실측 재현: 경계 양옆에 흩어진 청크들
    const seq = [16384, 8192, 8192, 16384, 8192, 16384, 8192, 4096];
    const sticky = seq.map((n) => stickyNumCtx('gemma3', n));
    const transitions = sticky.filter((v, i) => i > 0 && v !== sticky[i - 1]).length;
    expect(transitions, `전환 ${transitions}회 — 하강이 남아 있다`).toBe(0);
    // 원본 수열은 전환이 5회였다(이 테스트가 공허하지 않다는 근거).
    const rawTransitions = seq.filter((v, i) => i > 0 && v !== seq[i - 1]).length;
    expect(rawTransitions).toBeGreaterThan(0);
  });

  it('상승은 허용한다 — 필요한 창을 못 쓰면 원래 결함이 돌아온다', () => {
    expect(stickyNumCtx('gemma3', 4096)).toBe(4096);
    expect(stickyNumCtx('gemma3', 16384)).toBe(16384);
  });
});

describe('exceedsMaxContext — 상한 초과는 여전히 잘린다는 사실을 알린다', () => {
  it('상한 안이면 false', () => {
    expect(exceedsMaxContext('시스템', '가'.repeat(1000))).toBe(false);
  });

  it('상한을 넘으면 true (설정에서 청크를 올리면 도달 가능한 구간)', () => {
    expect(exceedsMaxContext('시스템', '가'.repeat(30_000))).toBe(true);
  });

  /**
   * "입력이 잘렸다" 는 표식은 **입력**이 창을 넘을 때만 참이어야 한다. 종전에는 (입력 + 출력 예약)이
   * 상한을 넘는지를 봤는데, 그러면 입력은 통째로 들어가고 출력 자리만 예약보다 좁은 구간에서도
   * "문서 앞부분만 읽었다" 고 알리게 된다 — 사실이 아니다. 그 구간에서 실제로 일어날 수 있는 일은
   * 출력이 창에 걸리는 것이고, 그것은 `done_reason: 'length'` 표식이 따로 알린다.
   * 예약을 4,096 으로 올리면서 이 구간이 두 배로 넓어져 구분이 필요해졌다.
   */
  it('입력은 들어가고 출력 예약만 모자란 구간은 입력 절단이 아니다', () => {
    const top = CONTEXT_BUCKETS[CONTEXT_BUCKETS.length - 1]!;
    // 추정 입력(안전계수 포함) ≈ 15,500 — 상한 16,384 안이지만 예약 4,096 을 더하면 넘는다.
    const text = '가'.repeat(Math.round(15_500 / SAFETY_FACTOR / 0.8));
    const input = estimateTokens(text) * SAFETY_FACTOR;
    expect(input).toBeLessThan(top);
    expect(input + OUTPUT_RESERVE_TOKENS).toBeGreaterThan(top);
    expect(resolveNumCtx('', text)).toBe(top);
    expect(exceedsMaxContext('', text)).toBe(false);
  });

  it('입력만으로 창을 넘으면 true — system 도 함께 센다', () => {
    const top = CONTEXT_BUCKETS[CONTEXT_BUCKETS.length - 1]!;
    const half = '가'.repeat(Math.round(top * 0.6 / SAFETY_FACTOR / 0.8));
    expect(exceedsMaxContext('', half)).toBe(false);
    expect(exceedsMaxContext(half, half)).toBe(true);
  });

  it('resolveNumCtx 가 상한으로 클램프한 바로 그 경우를 가리킨다', () => {
    const huge = '가'.repeat(30_000);
    expect(resolveNumCtx('', huge)).toBe(CONTEXT_BUCKETS[CONTEXT_BUCKETS.length - 1]);
    expect(exceedsMaxContext('', huge)).toBe(true);
  });
});

describe('numCtxTimeoutScale — 감시견이 정상 스트림을 죽이지 않도록', () => {
  it('기본값에서는 1 (종전 동작 무회귀)', () => {
    expect(numCtxTimeoutScale(DEFAULT_NUM_CTX)).toBe(1);
  });

  it('창이 커진 비율만큼 커진다 (프롬프트 평가량이 그만큼 늘어난다)', () => {
    expect(numCtxTimeoutScale(8192)).toBe(2);
    expect(numCtxTimeoutScale(16384)).toBe(4);
  });

  it('1 아래로는 내려가지 않는다 (상한을 줄이는 방향은 없다)', () => {
    expect(numCtxTimeoutScale(1024)).toBe(1);
  });
});
