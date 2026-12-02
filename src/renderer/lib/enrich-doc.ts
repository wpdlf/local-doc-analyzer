import type { PdfDocument, PageImage, AppSettings } from '../types';

/**
 * Vision 그림 설명 캐시 — **열린 문서 하나의 수명**. QA36(R-1, High).
 *
 * 종전에는 요약 run 마다 `analyzeDocumentImages` 가 문서의 그림을 전부 Vision 에 다시 보냈다.
 * 그림은 문서가 열려 있는 동안 바뀌지 않는데도, 다시 요약하거나 요약 유형만 바꿔도 같은 그림이
 * 또 청구됐다(클라우드에서 그림 50장 문서를 세 유형으로 요약하면 Vision 150회). 그 결과로 만든
 * enriched 는 내용이 같아도 새 배열이라 RAG 까지 문서 전체를 다시 임베딩했다(store 쪽 형제 수정).
 *
 * - 키: (문서 id, Vision 범위 = 프로바이더·모델[·Ollama 주소], 그림 시그니처). 프로바이더나 모델이
 *   바뀌면 설명도 달라지는 것이 맞으므로 새로 분석한다.
 * - **그림 한 장 단위로** 완주한 설명만 담는다. 실패·중단(null)은 담지 않으므로, 중단된 run 이 받은
 *   일부 설명이 "이 문서는 분석 완료" 로 남는 일이 없다 — 다음 run 은 빠진 그림만 다시 보낸다.
 * - 슬롯은 문서 하나다. 문서를 닫거나 교체하면(store.resetSummaryState) 비운다. 세션에서 복원한
 *   문서는 그림을 싣지 않고, 같은 파일을 다시 열면 새 파싱이라 id 가 바뀌므로 더 오래 들고 있어도
 *   쓸 곳이 없다 — 남겨 두면 닫은 문서의 설명이 메모리에 남을 뿐이다.
 */
interface ImageDescriptionSlot {
  docId: string;
  entries: Map<string, string>;
}
let imageDescriptionSlot: ImageDescriptionSlot | null = null;

/** 한 문서 안에서 모델을 여러 번 바꿔도 무한히 자라지 않게 하는 상한(오래된 것부터 버린다). */
const MAX_IMAGE_DESCRIPTION_ENTRIES = 512;

/**
 * 설명이 어느 Vision 으로 만들어졌는가. main 의 resolveVisionModel 이 쓰는 입력과 같은 셋이다 —
 * Ollama 는 주소가 다르면 다른 서버(다른 모델 목록)다.
 */
export function visionCacheScope(settings: Pick<AppSettings, 'provider' | 'model' | 'ollamaBaseUrl'>): string {
  return [settings.provider, settings.model, settings.provider === 'ollama' ? settings.ollamaBaseUrl : ''].join('\u0000');
}

/**
 * 그림 시그니처 — 위치(쪽·순번)·길이·표본 해시. 전량 해시는 그림 50장 × 수백 KB 를 run 마다 훑는다.
 * 슬롯이 문서 id 로 갈리므로 같은 문서 안의 구분만 하면 된다.
 */
function imageSignature(img: PageImage): string {
  const b = img.base64;
  const step = Math.max(1, Math.floor(b.length / 2048));
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < b.length; i += step) {
    h ^= b.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${img.pageIndex}:${img.imageIndex}:${b.length}:${(h >>> 0).toString(36)}`;
}

export function getCachedImageDescription(docId: string, scope: string, img: PageImage): string | undefined {
  if (imageDescriptionSlot?.docId !== docId) return undefined;
  return imageDescriptionSlot.entries.get(`${scope}\u0001${imageSignature(img)}`);
}

/**
 * 완주한 설명만 넣는다(빈 문자열 무시). **호출자가 문서 소유권을 확인한 뒤에** 부른다 — 교체된 문서의
 * run 이 늦게 받은 설명을 넣으면 닫힌 문서의 슬롯이 되살아난다.
 */
export function putCachedImageDescription(docId: string, scope: string, img: PageImage, description: string): void {
  if (!description.trim()) return;
  if (imageDescriptionSlot?.docId !== docId) {
    imageDescriptionSlot = { docId, entries: new Map() };
  }
  const { entries } = imageDescriptionSlot;
  const key = `${scope}\u0001${imageSignature(img)}`;
  entries.delete(key);
  entries.set(key, description);
  while (entries.size > MAX_IMAGE_DESCRIPTION_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** 문서 닫기·교체(store.resetSummaryState)에서 부른다. */
export function clearImageDescriptionCache(): void {
  imageDescriptionSlot = null;
}

/** 테스트·진단용 — 지금 슬롯에 든 설명 수. */
export function imageDescriptionCacheSize(): number {
  return imageDescriptionSlot?.entries.size ?? 0;
}

/**
 * Vision 이미지 설명 (페이지별) 을 PDF 문서의 본문/페이지 텍스트에 병합.
 *
 * v0.18.19 patch R34 P2: use-summarize.ts 에서 분리. 이 함수는 pure 하지만 use-summarize.ts
 * 자체가 React + electronAPI 등 무거운 의존성을 가져 vitest 가 직접 import 하기 어려웠다.
 * 별도 모듈로 분리하여 단위 테스트 (Vision-partial-failure / 불변식 / 빈 입력) 가능.
 *
 * @returns
 *   - `imageDescriptions.size === 0` 면 `{ textForSummary: doc.extractedText, enrichedPages: null }`.
 *     호출자는 `enrichedPages === null` 을 "원본 그대로 사용" 의 신호로 해석한다.
 *   - 그 외는 각 페이지에 `[이미지 분석: …]` 라인이 prepended 된 `enrichedPages` 와, 그 페이지들을
 *     `\n\n` 으로 join 한 `textForSummary` 반환.
 *
 * 불변식: `enrichedPages.length === doc.pageTexts.length`. 위반 시 throw — 챕터 슬라이싱이
 * 조용히 tail 을 누락하는 회귀를 조기 차단.
 */
export function enrichDocumentWithImages(
  doc: PdfDocument,
  imageDescriptions: Map<number, string[]>,
): { textForSummary: string; enrichedPages: string[] | null } {
  if (imageDescriptions.size === 0) return { textForSummary: doc.extractedText, enrichedPages: null };

  const enrichedPages = [...doc.pageTexts];
  for (const [pageIdx, descriptions] of imageDescriptions) {
    if (pageIdx < enrichedPages.length) {
      const desc = descriptions.map((d) => `[이미지 분석: ${d}]`).join('\n');
      enrichedPages[pageIdx] = enrichedPages[pageIdx] + '\n' + desc;
    }
  }
  // 방어적 불변식: enrichedPages.length 는 반드시 pageTexts.length 와 같아야 한다.
  // 현재 구현(spread + index-only 쓰기)은 이를 만족하지만, 향후 리팩토링이 실수로
  // 길이를 바꾸면 summarizeByChapter 의 slice(startPage-1, endPage) 가 short array 를
  // 반환하고 챕터 tail 이 조용히 누락된다. 조기 실패 유도.
  if (enrichedPages.length !== doc.pageTexts.length) {
    throw new Error(
      `enrichDocumentWithImages 불변식 위반: enrichedPages.length=${enrichedPages.length}, ` +
      `doc.pageTexts.length=${doc.pageTexts.length}`,
    );
  }
  return { textForSummary: enrichedPages.join('\n\n'), enrichedPages };
}
