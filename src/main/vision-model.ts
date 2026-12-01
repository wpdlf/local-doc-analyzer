/**
 * 이미지 분석 · OCR 에 쓸 Ollama 모델 고르기 (index.ts 의 Vision IPC 핸들러가 쓴다).
 *
 * 이름으로 판정한다. Ollama 는 `/api/show` 의 capabilities 로 `vision` 을 알려 주지만, 그것을 그대로 믿으면
 * 재 보지 않은 모델(gemma3 · qwen3.5 도 vision 이라고 답한다)이 한꺼번에 이미지 분석 · OCR 을 맡게 된다.
 * OCR 결과는 문서 본문으로 세션에 굳으므로, 실제로 재서 쓸 만했던 모델만 여기에 올린다.
 */

/** 이미지 분석용으로 따로 설치하는 모델. 이름 머리로 본다(`llava:13b` · `llava-llama3`). */
const DEDICATED_VISION_PREFIXES = ['llava', 'llama3.2-vision', 'bakllava', 'moondream'];

/**
 * 요약 모델이면서 이미지도 읽는 모델. gemma4 는 생각을 끄지 않으면 이미지 분석이 빈 응답으로 끝난다
 * (`ai-service` 의 `ollamaThinkOption` 주석) — 여기에 올리는 thinking 모델은 그쪽 판정에도 들어 있어야 한다.
 * 거꾸로는 아니다: qwen3.5 는 그쪽에서 생각을 끄지만 여기에는 올리지 않았다(아래).
 *
 * 실측 2026-12-01 (Ollama 0.40.4, 정답을 아는 합성 시험 이미지 11장 × 2회, 앱의 Vision 요청 그대로):
 *
 *   gemma4:e2b (think:false)
 *     - 이미지 설명(차트 · 표 · 수식 · 도식 6장): 차트의 수치를 전부 맞게 옮겼다. 흠은 둘 — 꺾은선 그래프에서
 *       근거 없는 강조 1건, 도식의 세 갈래 중 하나를 빠뜨림(2회 모두, gemma3 도 같다). 장당 0.5~1.0초, 이미지 몫은 80~130토큰.
 *     - OCR(1190×1684 쪽 5장): 글자 오류율 한국어 0.6~2.5% · 영어 0.3% · 표 0%, 숫자는 전부 맞음.
 *       틀리는 꼴은 낱말이 비슷한 다른 낱말로 바뀌는 것이다(`응대`→`업무`, `중단`→`중대`). 쪽당 0.8~3.3초, 이미지 몫 약 1,000토큰.
 *   gemma3 (같은 요청) — 올리지 않는 이유
 *     - 막대 차트의 뜻을 통째로 지어낸 응답이 있었다(매출 → "연령별 불편 횟수").
 *     - 한국어 OCR 오류율 2.8~10.3%, 작은 글씨 쪽에서 한 번은 같은 구절을 2,000토큰까지 되풀이했다.
 *   qwen3.5:4b (think:false) — 올리지 않는 이유
 *     - 한국어 OCR 은 0.6% 로 가장 좋았지만 차트 설명에서 수치를 지어냈다(1,200 → "약 3,600").
 */
const GENERAL_VISION_RE = /^gemma4(?::|$)/i;

function isDedicatedVisionModel(model: string): boolean {
  return DEDICATED_VISION_PREFIXES.some((prefix) => model.startsWith(prefix));
}

/** 이 모델에 이미지를 보내도 되는가. */
export function isOllamaVisionModel(model: string): boolean {
  return isDedicatedVisionModel(model) || GENERAL_VISION_RE.test(model);
}

/**
 * 이미지 분석 · OCR 에 쓸 모델. 쓸 수 있는 것이 없으면 null.
 *
 * - 선택한(요약) 모델이 이미지를 읽으면 그 모델.
 * - 아니면 설치된 **전용** Vision 모델 중 첫째. 이미지를 읽는 요약 모델(gemma4)은 대신 쓰지 않는다 — 요약 모델을
 *   일부러 다른 것으로 고른 사용자에게 모델 두 개를 번갈아 싣게 된다. 전용 모델은 그 용도로 설치한 것이다.
 */
export function pickOllamaVisionModel(selected: string, installed: readonly string[]): string | null {
  if (isOllamaVisionModel(selected)) return selected;
  return installed.find(isDedicatedVisionModel) ?? null;
}
