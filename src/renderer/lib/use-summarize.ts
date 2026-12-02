import { useRef, useEffect, useCallback } from 'react';
import { useAppStore, isDocSwapPending } from './store';
import { t } from './i18n';
import { PROVIDER_LABELS, isCustomSummaryType } from '../types';
import { AiClient } from './ai-client';
import { chunkText, chunkChapters, chunkCharLimit, fitsChunkTokenLimit, MAX_LABELED_SEGMENT } from './chunker';
import { normalizeCitationPlacement, stripTrailingPartialCitation, CITATION_REGEX, formatPromptPageLabel, formatUnitRange, expandMultiPageCitations } from './citation';
import {
  enrichDocumentWithImages, visionCacheScope, getCachedImageDescription, putCachedImageDescription,
} from './enrich-doc';
import { slicePdfDocumentByPageRange, isFullRange } from './page-range';
import {
  MAX_AI_REQUEST_DURATION_MS, STREAM_IDLE_TIMEOUT_MS, RENDERER_IDLE_BACKUP_FACTOR,
} from '../../shared/constants';
import { MAX_NUM_CTX_TIMEOUT_SCALE } from '../../shared/ollama-context';

// QA19(B-MED): 요약 완주 타임아웃 판정(순수). 무진전(마지막 진전 이후 idleMs) 또는 절대 백스톱
// (총 maxTotalMs) 중 하나라도 넘으면 중단한다. 인라인이 아니라 순수 함수로 둬 감시견(setTimeout
// self-reschedule)과 루프 내 폴링(checkTimeout)이 **정확히 같은 기준**을 공유하고 단위 테스트로
// 고정된다(window-flush-policy 와 동일한 분리 원칙). 핵심 회귀 방어: 진전이 있는 한 총 경과가
// 아무리 커도(옛 5분 총상한을 넘어도) 중단하지 않는다 — 정상 대형 문서가 완주하도록.
export function isSummaryTimedOut(
  now: number,
  startTime: number,
  lastProgressAt: number,
  idleMs: number,
  maxTotalMs: number,
): boolean {
  return (now - lastProgressAt > idleMs) || (now - startTime > maxTotalMs);
}

/**
 * 마지막 진전 이후 무진전 상한 — main 스트림 idle 의 renderer 백업.
 *
 * QA33(H1): 종전에는 `120000` 리터럴이었고, 그 근거는 "main 의 60초가 먼저 끊으므로 그보다
 * 넉넉히" 였다. QA32 가 main 의 60초에 `num_ctx` 배율을 곱하면서 그 전제가 뒤집혔는데(배율 4 면
 * main 240초 > 여기 120초) 값이 그대로여서, **백업이 원본보다 먼저 발화**해 정상 스트림을
 * 죽이는 상태가 됐다. 기준선(main)과 배율 상한에서 파생해 관계를 구조로 못박는다.
 *
 * 배율은 이 run 이 실제로 쓸 창을 알 수 없으므로(청크마다 다르고 sticky 로 올라간다) **상한**을
 * 쓴다. 여기는 백업이므로 느슨한 쪽으로 틀리는 것이 맞다 — 개별 청크의 응답 정지는 main 이
 * 자기 배율로 이미 끊고, 그 실패는 에러로 올라온다.
 */
export const SUMMARY_IDLE_TIMEOUT_MS =
  STREAM_IDLE_TIMEOUT_MS * RENDERER_IDLE_BACKUP_FACTOR * MAX_NUM_CTX_TIMEOUT_SCALE;

/**
 * 요약 run 의 절대 백스톱. 정상 종료는 사용자 취소이고, 이 값은 폭주(무한 루프) 방어다.
 *
 * QA30(A-F1): 이전엔 main 이 뒤에서 10분 절대 상한(activeRequests TTL)을 걸고 있어, 여기
 * 명문화된 "토큰이 흐르는 한 완주" 계약이 렌더러가 모르는 사이 깨졌다. 두 값이 각자 리터럴로
 * 있는 한 drift 는 테스트의 런타임 비교로만 막을 수 있어, shared 상수를 **단일 출처**로 삼는다.
 */
export const MAX_TOTAL_MS = MAX_AI_REQUEST_DURATION_MS;

/**
 * 페이지별 텍스트 배열을 받아, 각 단락 앞에 `[p.N] ` inline 마커를 붙여 단일 문자열로 반환.
 * LLM 이 각 문장의 정확한 페이지를 알 수 있게 하는 page-citation-viewer 기능의 핵심.
 *
 * 청크 prefix 1개만 붙이는 기존 방식은 LLM 이 범위만 알 수 있어 인용 생성이 희박했음.
 * 단락 단위 inline 마커는 chunkText 가 어디서 분할하든 각 청크의 모든 문단에 라벨 유지.
 *
 * R35: 요약 경로는 설계상 **항상 단일 `[p.N]`** 만 방출한다(범위 라벨 미사용). Q&A 경로
 * (use-qa.ragSearch)가 R35 전까지 범위 라벨 `[p.N-M]` 에 의존하다 인용 소실을 겪은 것과 달리,
 * 요약 경로는 이 함수로 단락마다 단일 라벨을 인라인 삽입해 동일 문제를 원천 회피한다.
 * use-summarize.test.ts 가 이 불변식(범위 미방출 + CITATION_REGEX 재파싱 가능)을 가드한다.
 */
export function labelParagraphsWithPages(pageTexts: string[], startPageOffset = 0): string {
  const labeled: string[] = [];
  pageTexts.forEach((pageText, pageIdx) => {
    if (!pageText || !pageText.trim()) return;
    // Task12: 프롬프트에 심는 라벨은 citation.ts 의 단일 통로(formatPromptPageLabel, 대괄호
    // 포함 반환) 를 거친다 — 인라인으로 다시 조립해 두 곳이 따로 있으면, 이 자리만 나중에
    // unitKind 를 반영하도록 고쳐질 위험이 생긴다(그러면 프롬프트에 `[슬라이드 3]` 이 들어가
    // CITATION_REGEX 가 재매칭하지 못해 요약의 모든 인용이 조용히 평문으로 강등된다).
    const label = formatPromptPageLabel(startPageOffset + pageIdx + 1);
    const paragraphs = pageText.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
    for (const para of paragraphs) {
      // QA23(C-MED): 라벨은 **단락 앞에 한 번만** 붙는다. 그런데 마크다운 표 위주의 OCR 페이지는
      // 빈 줄이 없어 한 페이지가 통째로 한 단락이 되고, 그 단락이 청킹 예산(한글 기준 ~6000자)을
      // 넘으면 **두 번째 조각부터 라벨이 사라진다** — 그 조각에서 나온 요약 문장은 인용을 달 수
      // 없거나 청크에 섞인 다른 페이지 라벨을 잘못 가져간다. OCR 상한이 4000 이던 시절엔 한
      // 페이지가 6000자를 넘을 수 없어 구조적으로 불가능했던 경로다(v0.31.39 상향의 부작용).
      // 긴 단락은 라벨을 반복해 붙인 조각으로 나눠, 어느 청크에 담기든 출처가 남게 한다.
      for (const segment of splitLongParagraph(para)) {
        labeled.push(`${label} ${segment}`);
      }
    }
  });
  return labeled.join('\n\n');
}

/**
 * 챕터별 요약 경로의 페이지 라벨링 (순수 — 단위 테스트 대상).
 *
 * `chapter.text` 는 `pageTexts.slice(startPage-1, endPage).join('\n\n')` 이므로, 같은 slice 에
 * 오프셋을 준 `labelParagraphsWithPages` 를 적용하면 챕터 안에서도 절대 페이지 번호가 유지된다.
 *
 * QA27(B-Important): 종전에는 이 로직이 `summarizeByChapter` 안에 **인라인으로 다시 구현**돼
 * 있었다. 그래서 QA23(C-MED)이 `labelParagraphsWithPages` 에 넣은 `splitLongParagraph` 를 받지
 * 못했고, 빈 줄 없는 OCR 표 페이지(최대 12000자)가 청킹 예산(한글 ~6000자)을 넘으면 **두 번째
 * 조각부터 `[p.N]` 이 사라졌다**. 프롬프트(CITATION_RULES)는 "입력 텍스트의 각 단락은 [p.N] 로
 * 시작합니다" 라고 단언하므로, 라벨 없는 조각을 받은 모델은 페이지 번호를 **지어낸다** —
 * 그 번호가 1..pageCount 안이면 clampCitationPage 를 통과해 클릭 가능한 오답 인용이 된다.
 * 전체·페이지범위·커스텀 경로는 같은 문서에서 정상 동작하므로 챕터 뷰만 조용히 틀렸다.
 *
 * 순수 함수로 분리해 **배선까지** 테스트 가능하게 한다(인라인이면 라벨링이 다시 갈라져도
 * 순수 함수 테스트는 그대로 그린이다 — 이 저장소가 반복해 겪은 실패 모드).
 * pageTexts 가 없는 레거시 문서는 챕터를 그대로 통과시킨다.
 */
export function labelChaptersWithPages<T extends { text: string; startPage: number; endPage: number }>(
  chapters: T[],
  pageTexts: string[] | undefined,
): T[] {
  const hasPageTexts = Array.isArray(pageTexts) && pageTexts.length > 0;
  return chapters.map((ch) => {
    if (!hasPageTexts) return { ...ch }; // 레거시 경로
    const chapterPageTexts = pageTexts.slice(ch.startPage - 1, ch.endPage);
    const labeled = labelParagraphsWithPages(chapterPageTexts, ch.startPage - 1);
    return { ...ch, text: labeled || ch.text };
  });
}

/**
 * 긴 단락을 라벨 1개가 감당할 길이(`MAX_LABELED_SEGMENT` — 값과 근거는 chunker.ts)의 조각으로
 * 나눈다. 표 행·문장이 잘리지 않도록 줄 경계를 우선 사용하고, 그래도 초과하면(줄바꿈 없는
 * 거대 텍스트) 하드 절단한다. 상수가 청커에 있는 이유: 청커가 **이 조각 하나는 토큰 상한으로
 * 자르지 않기** 위해 그 길이를 알아야 한다(따로 적으면 한쪽만 바뀌어 라벨 없는 조각이 다시 생긴다).
 */
/**
 * 긴 한 줄을 `maxUnits` **코드 유닛** 이하의 조각으로 자른다. 서로게이트 쌍은 가르지 않는다(쌍이
 * 쪼개지면 깨진 글자가 프롬프트에 들어간다).
 *
 * 종전에는 `Array.from` 으로 **글자(코드포인트) 수**를 세어 잘랐다. 그러면 BMP 밖 글자(이모지·확장
 * 한자)로 된 줄은 조각이 유닛으로 두 배(3,000)가 된다 — 위쪽 줄 단위 묶기는 유닛으로 세는데 여기만
 * 단위가 달랐다. 청커는 "라벨 조각 하나 = 최대 `MAX_LABELED_SEGMENT` 유닛" 을 전제로 그 조각을 토큰
 * 상한으로 자르지 않는데, 두 배짜리 조각은 그 전제를 넘어 한가운데가 잘리고 뒤쪽이 라벨을 잃었다.
 */
function hardCut(line: string, maxUnits: number): string[] {
  const out: string[] = [];
  let start = 0;
  while (start < line.length) {
    let end = Math.min(start + maxUnits, line.length);
    if (end < line.length) {
      const before = line.charCodeAt(end - 1);
      const after = line.charCodeAt(end);
      // 경계가 쌍 한가운데면 한 칸 물린다.
      if (before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF) end -= 1;
    }
    out.push(line.slice(start, end));
    start = end;
  }
  return out;
}

function splitLongParagraph(para: string): string[] {
  if (para.length <= MAX_LABELED_SEGMENT) return [para];
  const segments: string[] = [];
  let current = '';
  for (const line of para.split('\n')) {
    // 줄 하나가 이미 상한을 넘으면 그 줄만 하드 절단한다.
    if (line.length > MAX_LABELED_SEGMENT) {
      if (current) { segments.push(current); current = ''; }
      segments.push(...hardCut(line, MAX_LABELED_SEGMENT));
      continue;
    }
    const next = current ? `${current}\n${line}` : line;
    if (next.length > MAX_LABELED_SEGMENT) {
      segments.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current) segments.push(current);
  return segments;
}

/**
 * 멀티청크 통합요약 직전, 청크별 요약 모음을 maxChars 예산에 맞춰 줄인다.
 *
 * 기존 위치기반 절단(`combined.slice(0, maxChars)`)은 앞 청크 요약만 남기고 후반 청크 요약을
 * **통째로 버려** 긴 문서의 뒷부분이 통합요약에서 누락됐다. 대신 각 청크 요약을 길이 비례로
 * 트렁케이트해 모든 청크(=문서 전 구간)가 통합 단계에 대표되도록 한다.
 *
 * - 예산 내면 원본 그대로(join). 초과 시에만 절단.
 * - 배분은 water-filling: 균등 몫(remaining/미확정수)보다 짧은 청크는 온전히 보존하고 남는
 *   예산을 더 긴 청크들에 재분배한다. 따라서 짧은/후반 청크가 통째로 사라지지 않고, 긴 청크만
 *   자기 몫으로 잘리며 말줄임표(…)가 붙는다.
 * - 반환 문자열에는 절단이 일어났음을 알리는 truncatedLabel 을 말미에 덧붙인다(예산 초과 시만).
 */
export function truncateChunkSummariesForIntegration(
  chunkSummaries: string[],
  maxChars: number,
  truncatedLabel: string,
  sep = '\n\n',
): string {
  const combined = chunkSummaries.join(sep);
  if (combined.length <= maxChars) return combined;
  const sepBudget = sep.length * Math.max(0, chunkSummaries.length - 1);
  let remaining = Math.max(0, maxChars - sepBudget);

  // water-filling: 균등 몫에 들어가는 짧은 청크를 확정(온전 보존)하고 남는 예산을 재분배.
  const allot = new Array<number>(chunkSummaries.length).fill(-1); // -1 = 미확정
  let unsettled = chunkSummaries.length;
  let changed = true;
  while (changed && unsettled > 0) {
    changed = false;
    const share = Math.floor(remaining / unsettled);
    for (let i = 0; i < chunkSummaries.length; i++) {
      if (allot[i] !== -1) continue;
      if (chunkSummaries[i]!.length <= share) {
        allot[i] = chunkSummaries[i]!.length;
        remaining -= allot[i]!;
        unsettled -= 1;
        changed = true;
      }
    }
  }
  if (unsettled > 0) {
    const share = Math.floor(remaining / unsettled); // 남은(긴) 청크들에 균등 분배
    for (let i = 0; i < chunkSummaries.length; i++) if (allot[i] === -1) allot[i] = share;
  }

  // QA27(B-MED): 절단면이 인용 토큰 한가운데면 `[p.123]` 이 `[p.12` 로 남고, 이 텍스트는
  // **통합 모델의 입력**이라 모델이 그 반쪽을 `[p.12]` 로 완성하면 범위 안이라 클릭 가능한
  // 오답 인용이 된다. 반쪽 토큰을 떼고 말줄임을 붙인다.
  const parts = chunkSummaries.map((s, i) =>
    s.length > allot[i]!
      ? stripTrailingPartialCitation(s.slice(0, allot[i]!)).trimEnd() + '…'
      : s,
  );
  return parts.join(sep) + `\n\n${truncatedLabel}`;
}

/**
 * 아래 이분 탐색의 횟수 상한 — 예산 범위(청크 설정 최대 16,000 × 4자 = 64,000자)를 4자 안팎까지 좁힌다.
 */
const INTEGRATION_FIT_STEPS = 14;

/**
 * 청크 요약들을 통합 요약 **한 요청**에 담을 크기로 줄인다 — 청크와 같은 두 상한(글자 수·추정 토큰).
 * 종전에는 글자 수 상한뿐이라, 인용 표기·숫자·줄바꿈이 많은 청크 요약들이 설정의 두세 배 토큰으로
 * 들어가 통합 요약이 창에 걸려 끊겼다. 전체·커스텀 두 경로가 이 함수 하나를 쓴다.
 */
export function fitChunkSummariesForIntegration(
  chunkSummaries: string[],
  maxChunkSize: number,
  truncatedLabel: string,
): string {
  // 위치기반 절단(앞 청크만 남고 후반 누락) 대신 청크별 비례 절단으로 전 구간 대표.
  const cut = (budget: number): string => truncateChunkSummariesForIntegration(chunkSummaries, budget, truncatedLabel);
  const fits = (text: string): boolean => fitsChunkTokenLimit(text, maxChunkSize);

  // 1) 글자 수 상한 — 종전의 예산 그대로. 이것만으로 토큰 상한까지 지켜지면 결과도 종전과 같다
  //    (산문 요약은 늘 그렇다).
  const charLimit = chunkCharLimit(chunkSummaries.join('\n\n'), maxChunkSize);
  const byChars = cut(charLimit);
  if (fits(byChars)) return byChars;

  // 2) 토큰 상한을 넘는다 — 상한 안에 드는 **가장 큰** 글자 수 예산을 찾는다(예산이 클수록 결과도
  //    무거워지므로 이분 탐색). 토큰 상한을 평균 밀도로 글자 수로 바꿔 한 번에 자르는 방법은 어느
  //    쪽으로든 빗나갔다: 자르는 쪽은 긴 요약부터 줄이는데, 긴 요약이 성기면 성긴 글자만 빠져
  //    상한을 넘고(상한 6,000 에 11,564토큰), 빽빽하면 필요 없이 깎는다(2,502토큰 — 절반도 못 쓴다).
  //    줄인 결과를 직접 재므로 말줄임표와 생략 표식의 몫도 함께 들어간다.
  let best = cut(0);
  // 청크가 수백 개면 말줄임표와 생략 표식만으로도 상한을 넘는다 — 더 줄일 것이 없으니 그대로 보낸다.
  if (!fits(best)) return best;
  let lo = 0;
  let hi = charLimit;
  for (let step = 0; step < INTEGRATION_FIT_STEPS && hi - lo > 1; step++) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = cut(mid);
    if (fits(candidate)) {
      lo = mid;
      best = candidate;
    } else {
      hi = mid;
    }
  }
  return best;
}
import type { PdfDocument, PageImage, DefaultSummaryType, ActiveSummaryType, AiProviderType, AppSettings, ProgressInfo, AppError, SummaryTemplate } from '../types';

// TrackFn은 요약 파이프라인 내부에서만 사용되며 'qa' 타입은 호출되지 않음.
// 'qa'는 use-qa.ts 의 handleAsk 에서 ai-client.summarize 를 직접 호출하는 별도 경로.
type TrackFn = (text: string, type: DefaultSummaryType) => AsyncGenerator<string>;

/**
 * 로컬 LLM이 생성한 대화형 멘트를 후처리로 제거.
 *
 * R37 P6 (v0.18.23): export 로 전환해 단위 테스트 가능화 (QA M4). 이 함수는 ~30개 다국어
 * 정규식으로 구성돼 인라인 주석에 R28~R37 회귀원으로 명시돼 있었으나 회귀 가드가 없었다.
 * use-summarize-strip.test.ts 가 대표 패턴/본문 보존/빈줄·중복개행 정규화를 가드한다.
 */
export function stripConversationalText(text: string): string {
  // 줄 단위로 처리 — 대화형 패턴이 포함된 줄 제거
  const patterns = [
    // 한국어
    /도움이\s*되[길었]?\s*(바랍|되었|되셨)/,
    /궁금한\s*(점|사항|것|내용)이?\s*(있으시면|있으면)/,
    /추가(로|적인)?\s*(궁금|질문|문의)/,
    /언제든지?\s*(물어|말씀|문의|연락)/,
    /말씀해\s*주세요/,
    /필요하시면\s*(언제|말씀|연락)/,
    /자세한\s*정보가?\s*필요하시면/,
    /요약해\s*드리겠습니다/,
    /설명해\s*드리겠습니다/,
    /정리해\s*드리겠습니다/,
    /알려\s*드리겠습니다/,
    // QA post-v0.31.15: 콜론(인용 리드인)으로 끝날 때만 strip. 이전 `.*:?\s*$` 는 "…를 다루고
    // 있습니다." 같은 실문장도 통째로 삭제했다(아래 인용 가드와 함께 이중 방어).
    /다루고\s*있습니다\s*[:：]\s*$/,
    // 독립 헤딩 라인일 때만 strip (본문 중간의 "주요 내용 요약" 표현 보존).
    /^주요\s*내용을?\s*요약\s*[:：]?\s*$/,
    /이상으로\s*.*(마치|끝|정리)/,
    /좋은\s*자료입니다/,
    /잘\s*정리되어/,
    /강점을\s*잘\s*보여/,
    /도움이\s*되(었으면|길)\s*좋겠/,
    // English
    /^(I\s+)?hope\s+this\s+helps/i,
    /feel\s+free\s+to\s+ask/i,
    /let\s+me\s+know\s+if\s+you/i,
    /if\s+you\s+have\s+any\s+(other\s+)?questions/i,
    /I[''\u2019]d\s+be\s+happy\s+to\s+help/i,
    /here[''\u2019]?s?\s+(a\s+)?summary\s+of/i,
    /in\s+conclusion\s*[,.:]/i,
    /to\s+summarize\s*[,.:]/i,
    // 日本語
    /お役に立てれば/,
    /ご質問があれば/,
    /^以上(です|になります|となります)/,
    /お気軽にお聞き/,
    // 짧은 리드인 라인일 때만 strip (본문 문장 "…を要約します。" 보존).
    /^.{0,12}要約(いた)?します[。：:]?\s*$/,
    // 中文
    /希望(对你|这)有(所)?帮助/,
    /如有(任何)?疑问/,
    /^以上(就是|是|为)/,
    // 리드인 "总结如下(:)" 이 라인 끝일 때만 strip — 본문 중간 등장은 보존(끝-앵커).
    /总结如下\s*[：:]?\s*$/,
  ];
  // 인용 [p.N] 을 담은 라인은 실질 본문이므로 대화체 strip 대상에서 제외한다(QA post-v0.31.15).
  // 비앵커드 패턴이 "…를 다루고 있습니다[p.5]." 같은 실문장을 통째로 지워 인용까지 소실하던
  // 결함의 근본 방어. g 플래그 제외본을 써 .test() 가 lastIndex 무상태(라인 간 재사용 안전).
  const citationLine = new RegExp(CITATION_REGEX.source, 'i');
  const lines = text.split('\n');
  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true; // 빈 줄 유지
    // 여러 쪽 표기(`[p.47, 48]`)는 풀어서 본다 — 안 풀면 인용으로 안 보여 본문이 근거째 지워진다.
    if (citationLine.test(expandMultiPageCitations(trimmed))) return true; // 인용 포함 = 본문, 보존
    return !patterns.some((p) => p.test(trimmed));
  });
  return filtered.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function analyzeDocumentImages(
  doc: PdfDocument,
  client: { analyzeImage: (base64: string, requestId?: string) => Promise<string | null> },
  setProgress: (p: number) => void,
  setProgressInfo: ((info: ProgressInfo) => void) | null,
  startTime: number,
  isAborted: () => boolean,
  provider: 'ollama' | 'claude' | 'openai' | 'gemini' = 'ollama',
  // R30 P2 (v0.18.18): Stop / 문서 전환 시 in-flight Vision 호출을 즉시 abort 하기 위한
  // hook. 호출자(use-summarize 메인 흐름) 가 in-flight requestId 들을 추적해 두면
  // isAborted() 가 true 가 된 직후 abortInFlight() 한 번 호출로 모두 끊을 수 있다.
  registerInFlight?: (requestId: string) => void,
  unregisterInFlight?: (requestId: string) => void,
  // QA36(R-1): 이 문서·이 Vision 으로 이미 받은 그림 설명(enrich-doc 의 문서 수명 캐시). 있으면 그
  // 그림은 보내지 않고, 새로 받은 설명은 put 으로 돌려준다(소유권 확인은 호출자 몫).
  cache?: { get: (img: PageImage) => string | undefined; put: (img: PageImage, description: string) => void },
): Promise<Map<number, string[]>> {
  const imageDescriptions = new Map<number, string[]>();
  if (doc.images.length === 0) return imageDescriptions;

  // QA36(R-1, High): 종전에는 run 마다 그림을 **전부** 다시 보냈다(다시 요약·유형 전환마다 같은 그림이
  // 재청구). 이미 설명이 있는 그림은 건너뛰고 빠진 그림만 보낸다 — preflight 도 빠진 그림 중 첫 장이다.
  const described = new Map<PageImage, string>();
  for (const img of doc.images) {
    const hit = cache?.get(img);
    if (hit) described.set(img, hit);
  }
  const pending = doc.images.filter((img) => !described.has(img));
  const record = (img: PageImage, description: string): void => {
    described.set(img, description);
    cache?.put(img, description);
  };

  const firstImg = pending[0];
  if (firstImg) {
    // preflight도 client를 통해 호출 (일관된 에러 처리 경로)
    const preflightRequestId = crypto.randomUUID();
    registerInFlight?.(preflightRequestId);
    let preflightResult: string | null;
    try {
      preflightResult = await client.analyzeImage(firstImg.base64, preflightRequestId);
    } finally {
      unregisterInFlight?.(preflightRequestId);
    }
    if (preflightResult !== null) {
      record(firstImg, preflightResult);
    } else if (described.size === 0) {
      // preflight 는 "이 Vision 이 아예 안 된다" 의 판정이다(→ 호출자가 텍스트 전용으로 강등).
      throw new Error(t('ai.imageAnalysisFail'));
    }
    // 받아 둔 설명이 있으면 이 Vision 은 동작한다 — 빠진 그림 한 장의 실패로 보고 나머지를 계속한다.
    // (재사용 전에는 preflight 가 늘 첫 장이라, 한 장만 실패하는 문서도 배치의 개별 실패로 흡수됐다.)
  }

  // R29 (v0.18.15): Provider-aware 동시성 — OCR 가 이미 채택한 패턴 (Ollama 3 / cloud 8)
  // 을 이미지 분석에도 동일 적용. Ollama 는 단일 인스턴스라 3 이상은 의미 없지만,
  // Claude/OpenAI 는 REST 동시 요청을 권장 throughput 까지 허용.
  // 이미지 많은 PDF 의 분석 시간 30~40% 단축 (cloud provider 한정).
  // R44(R43 후속 M5): Gemini 는 무료 티어 분당 한도가 낮아 동시 8 이 429 폭주를 유발 —
  // 3 으로 하향 (429 는 ai-service 의 retryOn429 백오프가 추가 방어 — Vision/임베딩 경로 한정, generate 미적용). pdf-parser OCR 동일.
  // 진행률은 **보낼 그림** 기준이다(재사용분은 즉시 끝난 것으로 본다).
  const BATCH = provider === 'ollama' || provider === 'gemini' ? 3 : 8;
  for (let bi = 1; bi < pending.length && !isAborted(); bi += BATCH) {
    const batch = pending.slice(bi, bi + BATCH);
    const processed = bi + batch.length;
    setProgressInfo?.({
      percent: Math.min(20, Math.round((processed / pending.length) * 20)),
      phase: 'image',
      current: Math.min(processed, pending.length),
      total: pending.length,
      elapsedMs: Date.now() - startTime,
    });
    const batchIds = batch.map(() => crypto.randomUUID());
    batchIds.forEach((id) => registerInFlight?.(id));
    let results: PromiseSettledResult<string | null>[];
    try {
      // QA21(A-MED): 진전 신호를 **이미지 개별 settle 마다** 낸다. 이전엔 배치 시작 시 1회뿐이라
      // 배치 전체(Promise.allSettled)가 무진전 구간이었다. 클라우드 배치(8장)가 429 를 만나면
      // retryOn429(2회) × Retry-After(최대 60s) + 요청 타임아웃(60s) 로 한 배치가 ~180s 까지
      // 늘어나 renderer 감시견의 무진전 상한(120s)을 넘긴다 → 텍스트 한 글자 없이
      // GENERATE_TIMEOUT. **v0.31.31 회귀와 똑같은 증상**(그때는 이미지 단계 전체가 무신호였고,
      // 지금은 배치 하나가 무신호다). 개별 settle 을 신호로 삼으면 배치 크기·백오프와 무관해진다.
      let settled = 0;
      results = await Promise.allSettled(
        batch.map((img, idx) => client.analyzeImage(img.base64, batchIds[idx]).finally(() => {
          settled++;
          const done = bi + settled;
          setProgressInfo?.({
            percent: Math.min(20, Math.round((done / pending.length) * 20)),
            phase: 'image',
            current: Math.min(done, pending.length),
            total: pending.length,
            elapsedMs: Date.now() - startTime,
          });
        })),
      );
    } finally {
      batchIds.forEach((id) => unregisterInFlight?.(id));
    }
    for (let ri = 0; ri < results.length; ri++) {
      const r = results[ri]!;
      const img = batch[ri]!;
      // 완주한 설명만 기록한다 — 실패·중단(null)은 캐시에 남기지 않아 다음 run 이 다시 보낸다.
      if (r.status === 'fulfilled' && r.value) record(img, r.value);
    }
    setProgress(Math.min(20, Math.round((processed / pending.length) * 20)));
  }

  // 문서의 그림 순서대로 조립한다 — 재사용분과 새 분석분이 섞여도 결과가 run 마다 같아야 enriched 가
  // 같은 내용이 되고(store 가 버전을 올리지 않는다) RAG 재임베딩이 일어나지 않는다.
  for (const img of doc.images) {
    const description = described.get(img);
    if (!description) continue;
    const list = imageDescriptions.get(img.pageIndex) || [];
    list.push(description);
    imageDescriptions.set(img.pageIndex, list);
  }
  return imageDescriptions;
}

// v0.18.19 patch R34 P2: enrichDocumentWithImages 는 enrich-doc.ts 로 추출. use-summarize.ts
// 가 무거운 의존성을 가져 vitest 가 본 함수만 단위 테스트하기 어려웠다 — pure 한 부분만
// 별도 모듈로 분리하여 R34 회귀 가드 추가.
// 기존 호출자 (line 523 부근) 는 import 만 바꾸면 시그니처 동일.

async function summarizeByChapter(
  doc: PdfDocument, settings: AppSettings, track: TrackFn,
  checkTimeout: () => boolean, isTimedOut: () => boolean,
  append: (s: string) => void, setProgress: (p: number) => void,
  setProgressInfo: (info: ProgressInfo) => void, startTime: number,
  progressOffset: number,
) {
  const progressRange = 100 - progressOffset; // 요약 단계에서 사용할 진행률 범위
  const labeledChapters = labelChaptersWithPages(doc.chapters, doc.pageTexts);
  const chaptersData = chunkChapters(labeledChapters, settings.maxChunkSize);
  const total = chaptersData.reduce((sum, c) => sum + c.chunks.length, 0);
  // 모든 챕터의 청크가 비어있는 경우 → chunkText가 [] 반환(공백뿐인 텍스트)
  // 사용자에게 무음 실패 대신 명시적 에러 surface
  if (total === 0) {
    throw Object.assign(
      new Error(t('ai.noText')),
      { code: 'PDF_NO_TEXT' },
    );
  }
  let processed = 0;
  let chapterIdx = 0;
  for (const { chapter, chunks } of chaptersData) {
    if (isTimedOut()) break;
    chapterIdx++;
    let chapterHeaderPending = `\n## ${chapter.title}\n\n`;
    // chunks 는 이미 단락 수준 [p.N] 인라인 마커를 포함 — 추가 prefix 불필요
    for (const chunk of chunks) {
      if (isTimedOut()) break;
      const elapsedMs = Date.now() - startTime;
      const rawPercent = total > 0 ? (processed / total) : 0;
      const percent = Math.min(100, progressOffset + rawPercent * progressRange);
      const estimatedRemainingMs = processed > 0
        ? Math.round((elapsedMs / processed) * (total - processed))
        : undefined;
      setProgressInfo({
        percent,
        phase: 'summarize',
        current: chapterIdx,
        total: chaptersData.length,
        chapterName: chapter.title,
        elapsedMs,
        estimatedRemainingMs,
      });
      for await (const token of track(chunk, 'chapter')) {
        if (checkTimeout()) break;
        if (chapterHeaderPending) {
          append(chapterHeaderPending + token);
          chapterHeaderPending = '';
        } else {
          append(token);
        }
      }
      processed++;
      const completedRaw = total > 0 ? (processed / total) : 1;
      const completedPercent = Math.min(100, progressOffset + completedRaw * progressRange);
      setProgress(completedPercent);
      setProgressInfo({
        percent: completedPercent,
        phase: 'summarize',
        current: chapterIdx,
        total: chaptersData.length,
        chapterName: chapter.title,
        elapsedMs: Date.now() - startTime,
        estimatedRemainingMs: processed < total
          ? Math.round(((Date.now() - startTime) / processed) * (total - processed))
          : 0,
      });
    }
    append('\n\n---\n');
  }
}

// 청크 통합 단계 라벨(summarizeFull·summarizeCustomChunked 공유) — heading=결과 구분 헤딩,
// instruction='full' 통합 지시(커스텀 청크 경로는 미사용, 커스텀 프롬프트 재적용), truncated=결합
// 초과 시 비례절단 마커.
const INTEGRATION_LABELS: Record<string, { heading: string; instruction: string; truncated: string }> = {
  ko: { heading: '📋 통합 요약', instruction: '다음은 문서의 파트별 요약입니다. 이를 하나의 통합 요약으로 정리해주세요.', truncated: '[... 이하 생략 — 청크 수가 많아 일부만 포함]' },
  en: { heading: 'Integrated Summary', instruction: 'The following are per-section summaries of the document. Please consolidate them into a single integrated summary.', truncated: '[... truncated — too many chunks to include all]' },
  ja: { heading: '統合要約', instruction: '以下は文書のセクション別要約です。これらを一つの統合要約にまとめてください。', truncated: '[... 以下省略 — チャンク数が多いため一部のみ含む]' },
  zh: { heading: '综合总结', instruction: '以下是文档各部分的摘要。请将它们整合为一个综合总结。', truncated: '[... 以下省略 — 分块过多仅包含部分]' },
  auto: { heading: 'Integrated Summary', instruction: 'The following are per-section summaries of the document. Consolidate them into a single integrated summary.', truncated: '[... truncated]' },
};

async function summarizeFull(
  doc: PdfDocument, summaryType: DefaultSummaryType, settings: AppSettings, track: TrackFn,
  checkTimeout: () => boolean, isTimedOut: () => boolean,
  append: (s: string) => void, setProgress: (p: number) => void,
  setProgressInfo: (info: ProgressInfo) => void, startTime: number,
  progressOffset: number,
) {
  const progressRange = 100 - progressOffset;
  // page-citation-viewer: 페이지 경계마다 inline [p.N] 마커를 **단락 수준** 으로 삽입.
  // 이전 구현(청크 prefix 1개)은 LLM 이 청크 전체가 어느 페이지 "범위" 인지만 알 수 있어
  // 실제 출력에서 인용이 거의 나오지 않는 문제가 있었음.
  // 단락마다 `[p.N] ` 을 붙이면 LLM 이 각 문장의 정확한 페이지를 보게 되어 자연스럽게
  // 여러 인용을 생성. chunkText 가 \n\n 으로 분할해도 각 청크의 모든 문단에 라벨이 있음.
  const hasPageTexts = Array.isArray(doc.pageTexts) && doc.pageTexts.length > 0;
  const labeledText = hasPageTexts
    ? labelParagraphsWithPages(doc.pageTexts)
    : doc.extractedText;
  const chunks = chunkText(labeledText, settings.maxChunkSize);
  // chunkText는 공백/빈 입력 시 []를 반환. 빈 배열로 진입하면 루프 스킵 →
  // 사용자는 스피너가 사라지지만 content/에러가 없는 무음 실패를 겪음.
  if (chunks.length === 0) {
    throw Object.assign(
      new Error(t('ai.noText')),
      { code: 'PDF_NO_TEXT' },
    );
  }
  const chunkSummaries: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    if (isTimedOut()) break;
    const elapsedMs = Date.now() - startTime;
    const rawPercent = (i / chunks.length) * 0.9; // 90% of summarize range
    const percent = progressOffset + rawPercent * progressRange;
    const estimatedRemainingMs = i > 0
      ? Math.round((elapsedMs / i) * (chunks.length - i))
      : undefined;
    setProgressInfo({
      percent,
      phase: 'summarize',
      current: i + 1,
      total: chunks.length,
      elapsedMs,
      estimatedRemainingMs,
    });
    let chunkResult = '';
    const chunkText = chunks[i];
    if (chunkText === undefined) continue;
    for await (const token of track(chunkText, summaryType)) {
      if (checkTimeout()) break;
      append(token);
      chunkResult += token;
    }
    chunkSummaries.push(chunkResult);
    setProgress(progressOffset + ((i + 1) / chunks.length) * 0.9 * progressRange);
    if (i < chunks.length - 1) append('\n\n---\n\n');
  }
  if (!isTimedOut() && chunks.length > 1 && summaryType === 'full') {
    setProgressInfo({
      percent: progressOffset + 0.95 * progressRange,
      phase: 'integrate',
      current: chunks.length,
      total: chunks.length,
      elapsedMs: Date.now() - startTime,
    });
    const lang = settings.summaryLanguage || 'ko';
    const labels = INTEGRATION_LABELS[lang] || INTEGRATION_LABELS['ko'] || INTEGRATION_LABELS.ko;
    if (!labels) {
      setProgress(100);
      return;
    }
    append(`\n\n---\n\n## ${labels.heading}\n\n`);
    const safeCombined = fitChunkSummariesForIntegration(chunkSummaries, settings.maxChunkSize, labels.truncated);
    for await (const token of track(
      `${labels.instruction}\n\n${safeCombined}`,
      'full',
    )) {
      if (checkTimeout()) break;
      append(token);
    }
    setProgress(100);
  } else {
    setProgress(100);
  }
}

// 커스텀 요약 템플릿 단일 패스 문자 예산 — 초과분은 앞부분으로 절단(단일 요청이라 chunk/통합 파이프라인을
// 타지 않음). 커스텀 프롬프트("액션아이템 추출" 등)는 문서 전체 홀리스틱 처리가 의미상 맞기 때문.
const CUSTOM_TEMPLATE_CHAR_BUDGET = 16000;

// 커스텀 템플릿 요약: 페이지 라벨 텍스트를 사용자 프롬프트로 단일 패스 생성. 인용([p.N])은 유지되며,
// 예산 초과 문서는 앞부분으로 절단한다. chunk/chapter/통합 로직을 타지 않아 기존 파이프라인과 격리.
async function summarizeCustom(
  doc: PdfDocument, template: SummaryTemplate,
  runCustom: (text: string, prompt: string) => AsyncGenerator<string>,
  checkTimeout: () => boolean, isTimedOut: () => boolean,
  append: (s: string) => void, setProgress: (p: number) => void,
  setProgressInfo: (info: ProgressInfo) => void, startTime: number, progressOffset: number,
): Promise<boolean> {
  const progressRange = 100 - progressOffset;
  const hasPageTexts = Array.isArray(doc.pageTexts) && doc.pageTexts.length > 0;
  let text = hasPageTexts ? labelParagraphsWithPages(doc.pageTexts) : doc.extractedText;
  if (!text.trim()) {
    throw Object.assign(new Error(t('ai.noText')), { code: 'PDF_NO_TEXT' });
  }
  let inputTruncated = false;
  if (text.length > CUSTOM_TEMPLATE_CHAR_BUDGET) {
    // QA(②A): 단일 패스라 예산 초과 문서는 앞부분만 요약된다 — 무음 절단은 "문서 전체"라는 기대와
    // 어긋나므로 사용자에게 고지(summarizeFull 의 가시적 통합 절단 라벨과 대칭, imagesSkipped 패턴).
    // QA32(C): notice 는 **1회성**이라 세션에 남지 않는다. 산출물 자체에도 표식을 남겨야
    // 재오픈했을 때 "이 문서의 커스텀 요약" 으로만 보이는 일이 없다(아래 반환값 → 커밋 지점).
    inputTruncated = true;
    useAppStore.getState().setNotice({ message: t('summary.customTruncated') });
    // QA28(A-Important): 이 텍스트는 단락마다 `[p.N]` 이 박힌 모델 입력이다 — QA27 이
    // truncateChunkSummariesForIntegration 에만 넣은 반쪽 인용 제거의 형제 경로.
    text = stripTrailingPartialCitation(text.slice(0, CUSTOM_TEMPLATE_CHAR_BUDGET)) + '\n\n[...]';
  }
  setProgressInfo({
    percent: progressOffset + 0.1 * progressRange,
    phase: 'summarize', current: 1, total: 1,
    elapsedMs: Date.now() - startTime,
  });
  for await (const token of runCustom(text, template.prompt)) {
    if (checkTimeout()) break;
    append(token);
  }
  if (!isTimedOut()) setProgress(100);
  return inputTruncated;
}

// 청크+통합 전략 커스텀 요약: 문서 전체를 청크로 나눠 각 청크를 커스텀 프롬프트로 요약(길이 누락 없음),
// 여러 청크면 결합 요약에 커스텀 프롬프트를 한 번 더 적용해 문서 전체 관점의 결과로 통합한다.
// summarizeFull 과 동일한 청크/진행/통합-절단 인프라를 재사용하되, 'full' 통합 지시 대신 사용자 프롬프트를 쓴다.
async function summarizeCustomChunked(
  doc: PdfDocument, template: SummaryTemplate, settings: AppSettings,
  runCustom: (text: string, prompt: string) => AsyncGenerator<string>,
  checkTimeout: () => boolean, isTimedOut: () => boolean,
  append: (s: string) => void, setProgress: (p: number) => void,
  setProgressInfo: (info: ProgressInfo) => void, startTime: number, progressOffset: number,
) {
  const progressRange = 100 - progressOffset;
  const hasPageTexts = Array.isArray(doc.pageTexts) && doc.pageTexts.length > 0;
  const labeledText = hasPageTexts ? labelParagraphsWithPages(doc.pageTexts) : doc.extractedText;
  const chunks = chunkText(labeledText, settings.maxChunkSize);
  if (chunks.length === 0) {
    throw Object.assign(new Error(t('ai.noText')), { code: 'PDF_NO_TEXT' });
  }
  const chunkSummaries: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    if (isTimedOut()) break;
    const elapsedMs = Date.now() - startTime;
    const percent = progressOffset + (i / chunks.length) * 0.9 * progressRange;
    const estimatedRemainingMs = i > 0 ? Math.round((elapsedMs / i) * (chunks.length - i)) : undefined;
    setProgressInfo({ percent, phase: 'summarize', current: i + 1, total: chunks.length, elapsedMs, estimatedRemainingMs });
    let chunkResult = '';
    const chunk = chunks[i];
    if (chunk === undefined) continue;
    for await (const token of runCustom(chunk, template.prompt)) {
      if (checkTimeout()) break;
      append(token);
      chunkResult += token;
    }
    chunkSummaries.push(chunkResult);
    setProgress(progressOffset + ((i + 1) / chunks.length) * 0.9 * progressRange);
    if (i < chunks.length - 1) append('\n\n---\n\n');
  }
  // 통합: 청크가 여러 개면 결합 요약에 커스텀 프롬프트를 재적용해 문서 전체 관점의 커스텀 결과 생성.
  if (!isTimedOut() && chunks.length > 1) {
    setProgressInfo({ percent: progressOffset + 0.95 * progressRange, phase: 'integrate', current: chunks.length, total: chunks.length, elapsedMs: Date.now() - startTime });
    const lang = settings.summaryLanguage || 'ko';
    const labels = INTEGRATION_LABELS[lang] || INTEGRATION_LABELS['ko'] || INTEGRATION_LABELS.ko;
    if (!labels) { setProgress(100); return; }
    append(`\n\n---\n\n## ${labels.heading}\n\n`);
    // summarizeFull 의 통합 단계와 같은 예산(글자 수·추정 토큰 두 상한).
    const safeCombined = fitChunkSummariesForIntegration(chunkSummaries, settings.maxChunkSize, labels.truncated);
    for await (const token of runCustom(safeCombined, template.prompt)) {
      if (checkTimeout()) break;
      append(token);
    }
    setProgress(100);
  } else {
    setProgress(100);
  }
}

export function useSummarize() {
  // QA18(D-LOW): document/summaryType/isGenerating/settings 를 구독하지 않는다 — 훅 본문은
  // 전부 useAppStore.getState() 로 읽으므로 값이 쓰이지 않는데, 이 훅은 App 루트에서 호출돼
  // settings/summaryType 전체 구독이 App.tsx 의 "설정 전체 구독 금지"(무관한 설정 변경에
  // 루트 전체 리렌더) 최적화를 그대로 되돌리고 있었다.
  const setIsGenerating = useAppStore((s) => s.setIsGenerating);
  const setProgress = useAppStore((s) => s.setProgress);
  const setProgressInfo = useAppStore((s) => s.setProgressInfo);
  const appendStream = useAppStore((s) => s.appendStream);
  const clearStream = useAppStore((s) => s.clearStream);
  const flushStream = useAppStore((s) => s.flushStream);
  const setSummary = useAppStore((s) => s.setSummary);
  const setError = useAppStore((s) => s.setError);
  const clientRef = useRef<AiClient | null>(null);
  const timeoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * QA29(C-3, 데이터손실): 스트림이 **환경 요인**으로 끊겼을 때 이미 받아 둔 부분 요약.
   *
   * catch 는 배너만 세우고 setSummary 를 호출하지 않는데, `summaryStreamComplete` 를 세우는
   * 것은 setSummary 뿐이고(store.ts:543) 자동저장 게이트는 그 플래그를 요구한다(use-session.ts:281).
   * 그래서 화면에는 보이는 토큰이 **디스크에 한 글자도 닿지 않은 채** 다음 문서 전환에서
   * 사라졌다 — 로컬 모델이 20분 돌다 언로드되면 그 20분이 통째로 없어진다.
   *
   * 라운드 19 는 이 커밋을 의도적으로 보류했지만 그 근거는 **사용자 중단**(재시도 의사가 있다)
   * 만 고려했다. 자동 커밋은 QA12 의 "생성 중 skip 과 구분" 원칙을 깨므로 하지 않고, 사용자가
   * 명시적으로 승인할 때만 커밋한다(getPartialRecovery().commit).
   */
  const partialRecoveryRef = useRef<{
    docId: string; type: ActiveSummaryType; content: string; model: string; provider: AiProviderType; durationMs: number;
  } | null>(null);

  const handleAbort = useCallback(() => {
    // QA29(C-3): 사용자 중단은 라운드 19 판단대로 **재시도 의사**로 해석한다 — 부분 저장 제안을
    // 남기지 않는다(제안이 남으면 중단 직후 뜬 배너가 이전 실패의 것인지 헷갈린다).
    partialRecoveryRef.current = null;
    // 타임아웃 타이머 클리어 — 사용자 수동 abort 시 이중 abort 방지
    if (timeoutTimerRef.current) {
      clearTimeout(timeoutTimerRef.current);
      timeoutTimerRef.current = null;
    }
    const reqId = useAppStore.getState().currentRequestId;
    if (reqId) {
      window.electronAPI.ai.abort(reqId);
    }
    clientRef.current = null;
    useAppStore.getState().setCurrentRequestId(null);
    flushStream();
    // QA(post-v0.31.14): finally 의 진행상태 정리가 ownership 가드 안으로 들어가면서
    // (clientRef.current === runClient), abort 로 clientRef 를 null 화한 run 은 finally 에서
    // setProgressInfo(null) 을 건너뛴다. abort 시점에 여기서 직접 정리해 진행률 스피너 잔존 방지.
    setProgressInfo(null);
    setIsGenerating(false);
  }, [flushStream, setIsGenerating, setProgressInfo]);

  // 언마운트 시 진행 중인 요약 정리 (타이머 + AI 요청)
  // v0.18.22 R36 P4: cleanup 은 ref (`timeoutTimerRef`) 와 store 의 latest 값
  // (`useAppStore.getState()`) 만 참조하므로 의도된 빈 deps. 향후 reactive 외부 상태가
  // 추가되면 deps 누락이 stale closure 회귀를 유발할 수 있어 명시 disable 로 의도 고정.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    return () => {
      if (timeoutTimerRef.current) {
        clearTimeout(timeoutTimerRef.current);
        timeoutTimerRef.current = null;
      }
      const reqId = useAppStore.getState().currentRequestId;
      if (reqId) {
        window.electronAPI.ai.abort(reqId);
      }
    };
  }, []);

  const handleSummarize = async () => {
    // stale closure 방지: store에서 최신 상태 직접 읽기
    const currentState = useAppStore.getState();
    // isCollectionBusy: 교차 요약 준비(gather) 중에는 단일 요약도 차단 — race 클로버링 방지(QA R).
    // QA20(C-MED, 데이터손실): isParsing 중에도 차단한다. handlePdfData 는 진입부에서 isGenerating
    // 을 검사하지만 그 검사는 **함수 진입 1회뿐**이고, 이후 `await parsePdf`(스캔 PDF 의 OCR 이면
    // 분 단위) 동안 store 는 여전히 이전 문서를 담고 있어 요약 버튼이 그대로 살아 있었다. 그 사이
    // 시작한 요약은 파싱이 끝나는 순간 조용히 폐기된다 — pdf-parser 가 setDocument 직전에 호출하는
    // persistCurrentSession() 은 "생성 중" 이라 skip(no-op) 하고, 곧바로 clearStream/setSummary(null)/
    // setDocument 가 진행 중이던 요약을 지워 버린다(디스크에도 화면에도 남지 않음). 탭 전환(TabBar)·
    // 설정 진입은 이미 isParsing 을 차단 조건에 넣고 있는데 요약 버튼만 예외였다.
    // QA21(A-MED): isTabSwitching 추가 — QA20 의 isParsing 가드만으로는 부족했다. 탭 전환의 주
    // 경로인 **세션-우선 복원**(restoreTabFromSession)은 isParsing 을 세우지 않으므로, 탭 클릭
    // 직후 요약을 시작하면 복원이 끝나며 그 요약이 그대로 증발했다(같은 증상, 다른 경로).
    if (!currentState.document || currentState.isGenerating || currentState.isQaGenerating
        || currentState.isCollectionBusy || isDocSwapPending(currentState)) return;
    const currentSettings = currentState.settings;
    const currentSummaryType = currentState.summaryType;
    // 페이지 범위 요약: 범위가 일부면 문서를 마스킹된 사본으로 좁힌다(인용 [p.N] 절대번호 보존).
    // 범위 요약 시에는 Vision enriched 를 RAG store 에 공유하지 않아 Q&A 는 전체 문서 컨텍스트를
    // 유지한다(아래 setEnrichedPageTexts 가드). 슬라이스는 ...doc 라 id/fileName 등은 그대로.
    const rawDoc = currentState.document;
    const pageRange = currentState.summaryPageRange;
    const isPartialRange = pageRange != null && !isFullRange(pageRange, rawDoc.pageCount);
    // QA32(B·C): 입력이 잘렸다는 사실을 커밋 지점까지 나른다 — 커스텀 템플릿의 예산 초과는
    // summarizeCustom 이 반환한다(그 안의 notice 는 1회성이라 저장본에 남지 않는다).
    let customInputTruncated = false;
    const doc = isPartialRange
      ? slicePdfDocumentByPageRange(rawDoc, pageRange.start, pageRange.end)
      : rawDoc;

    // Vision 토글 일관성: 이미지 분석이 꺼진 채로 재요약할 때 이전 run 의 enrichedPageTexts 가
    // RAG 에 남아 있으면 "Vision 은 꺼졌는데 Q&A 검색 결과에는 이미지 설명이 섞여 나오는"
    // 비대칭 발생. 요약 시작 직전에 명시적으로 raw 상태로 되돌려 useRagBuilder 가
    // raw pageTexts 로 재빌드하도록 유도.
    if (!currentSettings.enableImageAnalysis && currentState.enrichedPageTexts !== null) {
      useAppStore.getState().setEnrichedPageTexts(null);
    }

    setIsGenerating(true);
    // QA29(C-3): 새 run 이 시작하면 이전 실패의 부분 저장 제안은 무효다 — 남겨 두면 이 run 의
    // 스트림을 지운 자리(clearStream)에 **이전 run 의 본문**을 커밋할 수 있다.
    partialRecoveryRef.current = null;
    // QA18(A-MED): 이 run 이 만들 스트림의 소유 타입을 등록 — 중단·실패로 setSummary 가
    // 호출되지 않아도 영속 경로가 올바른 타입 키로 저장한다.
    clearStream(currentSummaryType);
    setProgress(0);
    setProgressInfo(null);
    setError(null);

    const startTime = Date.now();
    // QA19(B-MED): 무진전(idle) 기준 + 넉넉한 백스톱으로 전환. 기존 5분 단일 총상한은 정상
    // 진행을 죽였다 — 500p 한국어 문서는 ≈125청크 ≈31분인데 상한이 5분이라, 문서 상한(500p)
    // 안의 정상 요약이 앞 15~20%만 남고 잘렸다. 개별 청크의 응답 정지는 main 의 스트림 idle
    // (ai-service.ts IDLE_TIMEOUT_MS=60초)이 이미 res.destroy() 로 끊으므로, renderer 는 그보다
    // 넉넉한 "마지막 토큰 이후 무진전" 상한 + 폭주(무한 루프)만 막는 절대 백스톱만 둔다.
    // 토큰이 흐르는 한 요약은 규모와 무관하게 완주한다(사용자는 언제든 중지 가능).
    // QA30(A-F1): 두 상한은 모듈 상수로 승격됐다(위 정의 참조) — main 의 절대 상한과 값이
    // 어긋나지 않도록 테스트가 대조할 수 있어야 하기 때문.
    const IDLE_TIMEOUT_MS = SUMMARY_IDLE_TIMEOUT_MS;
    let timedOut = false;
    // 무진전 판정의 기준 — guardedAppend(토큰 수신)마다 갱신된다.
    let lastProgressAt = startTime;
    // 이 run 의 소유권 토큰. clientRef.current 와 비교해 Stop→재요약 race 에서 stale run 이
    // 새 run 의 timeoutTimer/isGenerating/progressInfo 를 클로버링하는 것을 막는다(use-qa 의
    // finallyStillOurs 패턴을 요약 쌍둥이에 적용). try 블록의 `client` 는 finally 에서 보이지
    // 않으므로(블록 스코프) try 밖에 캡처. QA post-v0.31.14.
    let runClient: AiClient | null = null;

    // 무진전 감시견 — 매 토큰 리셋(빈번) 대신 self-reschedule 로 구현한다: 데드라인에 깨어나
    // 마지막 진전을 확인하고, 아직 진전이 있었으면 남은 무진전 시간만큼 재예약한다. clearTimeout
    // 호환이라 handleAbort/cleanup 의 기존 정리 코드를 그대로 쓴다(단일 timeoutTimerRef).
    const fireTimeout = () => {
      timedOut = true;
      timeoutTimerRef.current = null;
      handleAbort();
      setError({
        code: 'GENERATE_TIMEOUT',
        message: t('ai.summaryTimeout'),
      });
    };
    const scheduleWatchdog = (delay: number) => {
      timeoutTimerRef.current = setTimeout(function watchdog() {
        const now = Date.now();
        if (isSummaryTimedOut(now, startTime, lastProgressAt, IDLE_TIMEOUT_MS, MAX_TOTAL_MS)) {
          fireTimeout();
          return;
        }
        // 진전이 있었다 — 다음 무진전 데드라인(또는 백스톱, 먼저 오는 쪽)까지 재예약.
        const nextDelay = Math.max(1000, Math.min(
          IDLE_TIMEOUT_MS - (now - lastProgressAt),
          MAX_TOTAL_MS - (now - startTime),
        ));
        timeoutTimerRef.current = setTimeout(watchdog, nextDelay);
      }, delay);
    };
    scheduleWatchdog(IDLE_TIMEOUT_MS);

    try {
      const client = new AiClient(currentSettings);
      clientRef.current = client;
      runClient = client;

      // C5-M1(QA cycle5): 취소 술어를 소유권 토큰 기준으로 판정. 이전엔 ambient `!isGenerating`
      // 만 봐서 Stop→즉시 재요약 시 새 run 이 isGenerating 을 true 로 되돌리면 이미지분석 단계의
      // stale run 이 "부활" — Vision 을 계속 호출(이중 과금)하고 구분선/후처리를 새 run 의
      // 스트림에 주입했다. 소유권(clientRef)이 넘어간 run 은 영구 취소 상태가 된다.
      const stillOwns = () => clientRef.current === client;
      // QA20(C-MED): 문서 소유권 — 이 run 이 시작될 때의 문서가 아직 활성인가. clientRef 소유권과
      // 직교한다(문서 교체가 곧 새 run 을 의미하지는 않는다).
      const stillSameDoc = () => useAppStore.getState().document?.id === doc.id;
      const isRunAborted = () => timedOut || !stillOwns() || !useAppStore.getState().isGenerating;
      // 스트림 append 도 소유권 게이트 — store.appendStream 의 입구 게이트(isGenerating)는
      // 새 run 이 다시 켜 두므로 stale run 의 구분선(`\n\n---\n\n`)/통합 헤딩 주입을 막지 못한다.
      // QA19(B-MED): 토큰 수신은 무진전 감시견의 진전 신호다 — 여기서 lastProgressAt 를 갱신해야
      // 정상 진행 중인 요약이 무진전으로 오판돼 중단되지 않는다.
      const guardedAppend = (s: string) => { if (stillOwns()) { lastProgressAt = Date.now(); appendStream(s); } };
      // QA20(A-MED, v0.31.31 회귀): 진전 신호를 토큰 수신에만 두면 **이미지 분석 단계가 통째로
      // 무진전으로 오판**된다 — analyzeDocumentImages 는 append 를 한 번도 하지 않고 진행률만
      // 갱신하기 때문이다(이미지 최대 50장, 로컬 Ollama 기준 수 분). 그 결과 기본 설정
      // (enableImageAnalysis=true)에서 이미지가 조금만 많아도 요약이 시작조차 못 하고 2분에
      // 죽었다. 진행률 갱신도 동등한 진전 신호로 취급한다(이미지 배치·청크 전환 모두 여기를 지난다).
      const progressSetter = (info: ProgressInfo) => { lastProgressAt = Date.now(); setProgressInfo(info); };

      const trackSummarize = (text: string, type: DefaultSummaryType) => {
        // clientRef 비교로 stale closure 방지: abort 후 재요약 시 이전 client 토큰 무시.
        // stale 체크를 prepareSummarize / setCurrentRequestId 이전에 수행해야
        // stale 빌드가 store에 고아 requestId를 남기지 않음.
        if (clientRef.current !== client) return (async function*(): AsyncGenerator<string> {})();
        const requestId = client.prepareSummarize();
        useAppStore.getState().setCurrentRequestId(requestId);
        return client.summarize(text, type, requestId);
      };

      // 커스텀 템플릿 track — type 'custom' + 사용자 프롬프트를 관통(trackSummarize 와 동일 stale 가드).
      const trackCustom = (text: string, prompt: string) => {
        if (clientRef.current !== client) return (async function*(): AsyncGenerator<string> {})();
        const requestId = client.prepareSummarize();
        useAppStore.getState().setCurrentRequestId(requestId);
        return client.summarize(text, 'custom', requestId, prompt);
      };

      const available = await client.isAvailable();
      if (!available) {
        setError({
          code: currentSettings.provider === 'ollama' ? 'OLLAMA_NOT_RUNNING' : 'API_KEY_MISSING',
          message: currentSettings.provider === 'ollama'
            ? t('ai.ollamaNotRunning')
            : t('ai.apiKeyMissing', { provider: PROVIDER_LABELS[currentSettings.provider] ?? 'AI' }),
        });
        // 중복 cleanup 제거 — outer finally에서 setIsGenerating, flushStream 일괄 처리
        return;
      }

      // 이미지 분석
      let textForSummary = doc.extractedText;
      let enrichedPagesRef: string[] | null = null;
      // QA6-D: 파싱 당시 이미지 분석 OFF 로 추출이 스킵된 문서(imagesSkipped)는 지금 ON 이어도
      // 분석할 이미지가 메모리에 없어 무음 no-op 이었다 — 재오픈 안내로 표면화(텍스트-only PDF
      // 의 정당한 images=0 과 마커로 구분).
      // QA27(A-Important): 마커가 "설정 OFF" 만 표현해 **소수 케이스만** 덮고 있었다. 이미지
      // 분석은 기본 ON 이고 세션 복원 문서는 언제나 images:[] 이므로, 탭을 옮겼다 돌아오거나
      // 재기동 후 최근 문서로 연 문서는 imagesSkipped=false + images:[] 가 되어 정당한
      // 텍스트-only PDF 와 구분되지 않았다 — 재요약이 Vision 없이 조용히 끝났다.
      // 두 사유는 사용자가 할 일이 다르므로(설정을 켜라 / 문서를 다시 열어라) 문구를 나눈다.
      if (currentSettings.enableImageAnalysis && doc.images.length === 0 && (doc.imagesSkipped || doc.hadImages)) {
        useAppStore.getState().setNotice({
          message: t(doc.imagesSkipped ? 'summary.imagesSkippedNotice' : 'summary.imagesUnloadedNotice'),
        });
      }
      if (doc.images.length > 0 && currentSettings.enableImageAnalysis) {
        setProgressInfo({
          percent: 0, phase: 'image', current: 0, total: doc.images.length, elapsedMs: 0,
        });
        // R30 P2 (v0.18.18): in-flight Vision 호출 추적 — Stop / 문서 전환 / 타임아웃 시
        // 즉시 ai.abort 로 끊어 cloud 토큰 비용 추가 청구를 막는다.
        // R31 P2 (v0.18.19): stopWatch interval 을 try 안으로 이동 + finally 단일 출구화.
        // 이전엔 catch/정상 경로에서 중복 `clearInterval` 호출 + 향후 동기 throw 가 setInterval
        // 호출 직후에 끼면 interval leak 위험이 있었다. try/finally 패턴으로 통일.
        const visionInFlight = new Set<string>();
        const abortAllVisionInFlight = (): void => {
          if (visionInFlight.size === 0) return;
          for (const id of visionInFlight) {
            try { window.electronAPI.ai.abort(id); } catch { /* ignore */ }
          }
          visionInFlight.clear();
        };
        let stopWatch: ReturnType<typeof setInterval> | null = null;
        let imageAnalysisFailed = false;
        try {
          // isGenerating 이 false 가 되는 순간을 폴링으로 감지해 즉시 abort.
          // store.subscribe 도 가능하나 isGenerating 외 다른 필드 변경에도 발화하므로
          // 가벼운 셀프 폴링이 동등 효과 + 의존성 최소.
          stopWatch = setInterval(() => {
            if (isRunAborted()) {
              abortAllVisionInFlight();
              if (stopWatch !== null) { clearInterval(stopWatch); stopWatch = null; }
            }
          }, 250);
          // QA36(R-1): 그림 설명은 (문서, Vision 프로바이더·모델) 단위로 재사용한다. 넣을 때는 문서
          // 소유권을 본다 — 교체된 문서의 run 이 늦게 받은 설명이 닫힌 문서의 슬롯을 되살리지 않게.
          // 사용자 Stop 으로 끝난 run 이라도 **완주한 그림 한 장**의 설명은 유효하므로 넣는다(끊긴
          // 호출은 null 이라 애초에 기록되지 않는다).
          const visionScope = visionCacheScope(currentSettings);
          const imageDescriptions = await analyzeDocumentImages(
            doc, client, setProgress, progressSetter, startTime,
            isRunAborted,
            currentSettings.provider,
            (id) => visionInFlight.add(id),
            (id) => visionInFlight.delete(id),
            {
              get: (img) => getCachedImageDescription(doc.id, visionScope, img),
              put: (img, description) => {
                if (stillSameDoc()) putCachedImageDescription(doc.id, visionScope, img, description);
              },
            },
          );
          const enriched = enrichDocumentWithImages(doc, imageDescriptions);
          textForSummary = enriched.textForSummary;
          enrichedPagesRef = enriched.enrichedPages;
          // Q&A RAG 가 이미지 분석 결과를 함께 인덱싱하도록 store 에 공유.
          // useRagBuilder 는 이 값이 세팅되면 key 에 enrichment 플래그가 바뀌어 재빌드.
          // C5-M1: enriched 공유도 소유권 게이트 — stale run 의 부분 결과가 RAG 재빌드를
          // 유발해 새 run 과 인덱스 churn 을 일으키는 것을 방지.
          if (enrichedPagesRef && !isPartialRange && stillOwns()) {
            // 범위 요약일 때는 마스킹된(부분) enriched 를 RAG 에 공유하지 않는다 — Q&A 는 전체
            // 문서 컨텍스트(useRagBuilder 의 raw pageTexts)를 유지해야 직관적이기 때문.
            useAppStore.getState().setEnrichedPageTexts(enrichedPagesRef);
          } else if (!isPartialRange && stillOwns() && useAppStore.getState().enrichedPageTexts !== null) {
            // v0.18.19 patch R32 P2: 이미지 분석은 켜져 돌았으나 모든 이미지가 실패하여 결과가
            // null 인 경우, 이전 run 에서 세팅된 enrichedPageTexts 가 그대로 남아 RAG 가 stale
            // enriched 데이터로 검색을 수행하던 결함. raw pageTexts 재빌드를 강제하기 위해 명시적
            // null 세팅. (R32 Surface 1 P3)
            useAppStore.getState().setEnrichedPageTexts(null);
          }
        } catch (imgErr) {
          // QA post-v0.31.15: 두 결함 통합 수정.
          // (1) abort/타임아웃/문서전환 중 이미지 분석이 throw 하면(analyzeImage 가 ABORTED 를
          //     null 로 뭉갬) 이전엔 무조건 GENERATE_FAIL 배너를 띄워, 사용자 Stop 에 스퍼리어스
          //     배너가 뜨거나 타임아웃 콜백이 세팅한 GENERATE_TIMEOUT 을 덮어썼다. → 이 경우
          //     에러를 표시하지 않고 요약만 중단(imageAnalysisFailed=true → 아래 return).
          // (2) 진짜 Vision 실패(예: vision 모델 미설치 — enableImageAnalysis 는 default ON 이라
          //     Ollama 사용자에게 흔함)면 이전엔 전체 요약이 통째로 중단됐다. → 텍스트 전용으로
          //     강등(비차단 notice) 후 계속 진행. textForSummary 는 이미 doc.extractedText(raw),
          //     enrichedPagesRef 는 null 이라 텍스트 요약이 정상 진행된다.
          const aborted = isRunAborted();
          const cur = useAppStore.getState().document;
          const ours = !!cur && cur.id === doc.id;
          if (aborted || !ours) {
            imageAnalysisFailed = true;
          } else {
            // QA36(R-3): 처방은 프로바이더별이다 — Ollama 는 이미지를 읽는 모델로 바꾸거나 설치,
            // 클라우드는 설치할 것이 없으니 다른 모델 또는 이미지 분석 끄기.
            useAppStore.getState().setNotice({
              message: currentSettings.provider === 'ollama'
                ? t('ai.imageAnalysisSkipped')
                : t('ai.imageAnalysisSkippedCloud', { provider: PROVIDER_LABELS[currentSettings.provider] ?? 'AI' }),
            });
            // 이전 run 의 enriched 잔존 방지 — raw pageTexts 재빌드 강제(성공 경로 R32 P2 와 동형).
            if (!isPartialRange && useAppStore.getState().enrichedPageTexts !== null) {
              useAppStore.getState().setEnrichedPageTexts(null);
            }
          }
        } finally {
          if (stopWatch !== null) { clearInterval(stopWatch); stopWatch = null; }
          abortAllVisionInFlight();
        }
        if (imageAnalysisFailed) {
          // abort/타임아웃/문서전환만 여기 도달 — outer finally 에서 flushStream/setIsGenerating/
          // timeout 정리 일괄 처리. (진짜 Vision 실패는 위에서 텍스트 강등 후 계속 진행)
          return;
        }
      }

      // 토큰 루프 내 즉시 감지 — 감시견(scheduleWatchdog)과 동일한 무진전+백스톱 기준.
      // 루프가 도는 동안에는 이쪽이 먼저 break 시키고, track await 로 루프가 멈춘 동안에는
      // 감시견이 능동 발화한다(두 경로 모두 lastProgressAt/startTime 을 공유).
      const checkTimeout = () => {
        if (timedOut) return true;
        if (isSummaryTimedOut(Date.now(), startTime, lastProgressAt, IDLE_TIMEOUT_MS, MAX_TOTAL_MS)) {
          timedOut = true;
          if (timeoutTimerRef.current) { clearTimeout(timeoutTimerRef.current); timeoutTimerRef.current = null; }
          return true;
        }
        return false;
      };

      if (isRunAborted()) return;

      const docWithImages = { ...doc, extractedText: textForSummary };
      if (enrichedPagesRef) {
        // pageTexts 를 enriched 로 교체하는 것으로 충분.
        // summarizeByChapter (use-summarize.ts:162-178) 가 doc.pageTexts 에서 챕터별로
        // 재slicing + labelParagraphsWithPages 로 [p.N] 라벨을 재생성하므로, 여기서 별도로
        // docWithImages.chapters[*].text 를 갱신해도 그 값은 아래에서 덮어써지는 dead write.
        // (과거 v0.17.9 의 chapters rewrite 블록은 multi-line prefix 보존 휴리스틱의 잠재 버그도
        //  갖고 있었음 — 단순화해 진실의 원천을 pageTexts 한 곳으로 통일.)
        docWithImages.pageTexts = enrichedPagesRef;
      }

      // C5-M1: isCancelled 도 소유권 포함(isRunAborted) — 이전 ambient 술어는 새 run 시작 시
      // stale run 을 되살렸다.
      const isCancelled = isRunAborted;
      // R31 (v0.18.18 patch): timeoutTimerRef 콜백이 이미 발화해 timedOut=true 가 됐고
      // handleAbort 가 이전 requestId 를 abort 한 상태에서, 이 시점에 도달하면 새 requestId 가
      // 발급되어 abort 가 무력화되는 race 가 가능했다. 이미지 분석 완료 직후 / cancellation
      // 미감지 사이의 짧은 window. 명시적 가드로 즉시 종료.
      if (isRunAborted()) {
        return;
      }
      // 이미지 분석이 진행된 경우 진행률 20%부터 이어서 시작 (역행 방지)
      const progressOffset = (doc.images.length > 0 && currentSettings.enableImageAnalysis) ? 20 : 0;
      if (isCustomSummaryType(currentSummaryType)) {
        // 커스텀 템플릿: settings 에서 id 로 해석 후 단일 패스 생성. 템플릿이 삭제된 경우 안내 후 종료.
        const template = currentSettings.customSummaryTemplates.find((tpl) => `custom:${tpl.id}` === currentSummaryType);
        if (!template) {
          useAppStore.getState().setNotice({ message: t('summary.templateNotFound') });
          return;
        }
        // 전략 분기: 'chunked'=문서 전체 청크+통합(긴 문서 커버), 그 외(미지정 포함)=단일 패스.
        if (template.strategy === 'chunked') {
          await summarizeCustomChunked(docWithImages, template, currentSettings, trackCustom, checkTimeout, isCancelled, guardedAppend, setProgress, progressSetter, startTime, progressOffset);
        } else {
          customInputTruncated = await summarizeCustom(docWithImages, template, trackCustom, checkTimeout, isCancelled, guardedAppend, setProgress, progressSetter, startTime, progressOffset);
        }
      } else if (currentSummaryType === 'chapter' && docWithImages.chapters.length > 1) {
        await summarizeByChapter(docWithImages, currentSettings, trackSummarize, checkTimeout, isCancelled, guardedAppend, setProgress, progressSetter, startTime, progressOffset);
      } else {
        await summarizeFull(docWithImages, currentSummaryType, currentSettings, trackSummarize, checkTimeout, isCancelled, guardedAppend, setProgress, progressSetter, startTime, progressOffset);
      }

      const durationMs = Date.now() - startTime;
      // C5-M1: 후처리(flush→strip→replace)도 소유권 가드 — stale run 이 새 run 의 live 스트림을
      // 조기 strip/치환하던 결함. 비소유 run 은 커밋 없이 종료(표시 정리는 handleAbort/새 run 몫).
      // QA20(C-MED): **문서** 소유권도 함께 본다. clientRef 소유권은 "이 훅의 최신 run 인가" 만
      // 말해줄 뿐, 그 사이 문서가 교체됐는지는 말해주지 않는다 — catch 블록(currentDoc.id === doc.id)
      // 과 use-qa(stillOurs)에는 있는 절이 성공 커밋 경로에만 빠져 있었다. 문서 A 의 요약이 문서 B
      // 로 흘러 들어가면 setSummary 가 B 의 화면에 A 본문을 띄우고, 자동저장이 그 본문을
      // summaries[A타입] 으로 **B 세션 파일에 기록**한다(디스크 오염, 재오픈해도 그대로).
      if (!stillOwns() || !stillSameDoc()) return;
      flushStream();
      const rawContent = useAppStore.getState().summaryStream;
      // 후처리: (1) 대화형 멘트 제거 → (2) 인용 배치 정규화
      //  - 괄호 감싸기: `([p.5])` → `[p.5]`
      //  - 독립 라인 bullet 인용: `- [p.44]` → 이전 문장 끝에 부착
      //  LLM (특히 로컬 Ollama) 이 프롬프트의 금지 패턴을 완전히 따르지 않을 때의 안전망.
      const strippedContent = stripConversationalText(rawContent);
      const finalContent = normalizeCitationPlacement(strippedContent);
      if (finalContent !== rawContent) {
        useAppStore.getState().replaceSummaryStream(finalContent);
      }
      // ownership 가드: Stop→재요약 race 에서 stale run 이 새 run 의 summary 를 덮어쓰거나,
      // abort 된 부분 콘텐츠를 "완료된" 요약으로 커밋하는 것을 방지(use-qa 의 stillOurs 와 동형).
      if (!timedOut && clientRef.current === runClient) {
        // QA30(A-F8): 판정을 truthy → **공백 아님** 으로 바꾸고, 빈 경우를 조용히 넘기지 않는다.
        // main 이 공백 토큰만 흘리고 정상 종료(ai:done)하면 여기 finalContent 가 비는데,
        // 이전 코드는 setSummary 를 건너뛰기만 해서 **요약도 에러도 없이 스피너만 사라졌다**.
        // (main 쪽 형제 수정: streamRequest 의 0토큰 판정도 공백 기준으로 교정 — 그쪽이
        //  먼저 걸리면 emptyResponse 로 reject 되고, 그래도 새는 경로를 여기가 받는다.)
        if (finalContent.trim()) {
          // QA30(A-F5): 출력 상한에 걸려 잘린 본문은 완주본과 구분되어야 한다. 표식은 이 파일의
          // 기존 규약(INTEGRATION_LABELS.truncated / summary.partialMarker)과 같은 자리·형식 —
          // 본문 말미의 대괄호 한 줄. 배지가 아니라 본문에 넣는 이유는 **저장본만 봐도** 미완성
          // 임을 알 수 있어야 하기 때문이다(세션에서 다시 연 요약에는 UI 상태가 남지 않는다).
          //
          // QA32(B·C): 표식이 **출력 절단 하나뿐**이었다. 입력이 잘린 두 경우 — 페이지 범위
          // 요약과 커스텀 템플릿 예산 초과 — 는 표식 없이 정규 키에 저장돼, 재오픈하면
          // "이 문서의 요약" 으로만 보였다(범위 선택기는 전체로 되돌아가 있고, customTruncated
          // notice 는 1회성이라 세션에 남지 않는다). 게다가 교차 요약의 pickSummary 가 그것을
          // 집어 가 200쪽 문서가 10쪽짜리 요약으로 통합 요약에 참여했다.
          // 같은 규약(본문 말미 대괄호 한 줄)으로 통일하고, 복수일 수 있으므로 목록으로 모은다.
          const markers: string[] = [];
          if (runClient.lastTruncated) markers.push(t('summary.outputLimitMarker'));
          // QA36(R-4): 본문 뒤 안전 필터·인용 거부로 멈춘 응답 — main 이 ai:done 의 `blocked` 로 알린다.
          if (runClient.lastBlocked) markers.push(t('summary.blockedMarker'));
          if (isPartialRange && pageRange) {
            // QA35: 문서 단위로 쓴다 — 이 줄은 저장본에 남으므로 슬라이드 덱에 "페이지" 가 박히면
            // 재오픈·교차 요약 모두 번호 체계를 잘못 읽는다(formatUnitRange 는 'p.' 를 쓰지 않는다).
            markers.push(t('summary.pageRangeMarker', {
              range: formatUnitRange(pageRange.start, pageRange.end, rawDoc.unitKind ?? 'page'),
            }));
          }
          // QA33(H5): main 이 보내는 `inputTruncated`(컨텍스트 상한 초과로 프롬프트 앞부분이
          // 잘림)도 같은 표식을 단다. 종전에는 커스텀 템플릿의 문자 예산 초과만 여기 닿았고,
          // 정작 **모든 요약 유형**에 걸리는 컨텍스트 초과는 소비자가 없어 무음이었다.
          //
          // 두 경우는 **잃은 쪽이 반대**라 표식도 다르다(재검토 2026-11-30 — 종전에는 한 문구였다).
          // 커스텀 템플릿의 글자 수 예산 초과는 문서 뒤를 잘라 낸 것이고, 컨텍스트 초과는 엔진이
          // 앞(시스템 지시문·입력 앞부분)을 버린 것이다.
          if (customInputTruncated) markers.push(t('summary.inputTruncatedMarker'));
          if (runClient.lastInputTruncated) markers.push(t('summary.contextOverflowMarker'));
          const committed = markers.length > 0
            ? [finalContent.trimEnd(), '', ...markers].join('\n')
            : finalContent;
          if (committed !== finalContent) {
            useAppStore.getState().replaceSummaryStream(committed);
          }
          setSummary({
            id: crypto.randomUUID(),
            documentId: doc.id,
            type: currentSummaryType,
            content: committed,
            model: currentSettings.model,
            provider: currentSettings.provider,
            createdAt: new Date(),
            durationMs,
          });
        } else {
          setError({ code: 'GENERATE_FAIL', message: t('ai.emptySummary') });
        }
      }
    } catch (err) {
      const rawCode = (err instanceof Error && 'code' in err ? (err as Error & { code?: string }).code : undefined);
      // 사용자 의도적 abort는 에러로 표시하지 않음 (timeout은 별도 메시지 이미 표시됨)
      // v0.18.19 patch R32 P3: docId 비교 추가 — 이전엔 단순 truthy 체크라 사용자가 mid-summarize
      // 에 문서를 전환하면 old run 의 streamInterrupted 같은 non-ABORTED 에러가 새 문서 banner
      // 에 표시되던 ownership leak (R32 Surface 1 P4).
      const currentDoc = useAppStore.getState().document;
      if (rawCode !== 'ABORTED' && !timedOut && currentDoc && currentDoc.id === doc.id) {
        // 유효한 AppErrorCode만 허용, 그 외는 GENERATE_FAIL로 매핑
        const validCodes = new Set(['PDF_NO_TEXT', 'GENERATE_TIMEOUT', 'API_KEY_MISSING', 'API_KEY_INVALID', 'OLLAMA_NOT_RUNNING']);
        const code = (rawCode && validCodes.has(rawCode) ? rawCode : 'GENERATE_FAIL') as AppError['code'];
        const message = err instanceof Error ? err.message : String(err);
        // QA29(C-3, 데이터손실): 이미 받아 둔 토큰이 있으면 **버리기 전에** 사용자에게 저장
        // 기회를 준다. 여기서 자동 커밋하지 않는 이유는 QA12 원칙 — 자동저장이 "생성 중"과
        // "완주"를 구분하는 유일한 신호가 summaryStreamComplete 이고, 실패한 run 을 완주로
        // 위장하면 그 구분이 사라진다. 승인 경로(getPartialRecovery)만 열어 둔다.
        // 소유권: 이 run 이 아직 훅을 소유할 때만 — stale run 이 새 run 의 스트림을 자기
        // 부분물로 착각해 제안하는 것을 막는다.
        let recoverable = '';
        if (clientRef.current === runClient) {
          try { flushStream(); } catch { /* 버퍼 flush 실패는 무시 */ }
          recoverable = useAppStore.getState().summaryStream;
        }
        if (recoverable.trim()) {
          partialRecoveryRef.current = {
            docId: doc.id,
            type: currentSummaryType,
            content: recoverable,
            model: currentSettings.model,
            provider: currentSettings.provider,
            durationMs: Date.now() - startTime,
          };
        }
        setError({
          code,
          message: (message || t('ai.generateFail'))
            + (partialRecoveryRef.current ? ` ${t('summary.partialRecoveryHint')}` : ''),
        });
      }
    } finally {
      // ownership 가드(use-qa C25-M2 finallyStillOurs 와 동형): 이 run 이 여전히 hook 을
      // 소유할 때(clientRef.current === runClient)만 공유 상태(timeoutTimer/stream/progress/
      // isGenerating)를 정리한다. Stop→재요약 race 에서 stale run 의 finally 가 새 run 의
      // timeoutTimer 를 clear 하고 isGenerating 을 false 로 클로버링해 재요약이 빈 결과로
      // 끝나던 결함을 차단. abort 로 clientRef 가 null 화된 run 은 handleAbort 가 이미 정리.
      if (clientRef.current === runClient) {
        try {
          if (timeoutTimerRef.current) { clearTimeout(timeoutTimerRef.current); timeoutTimerRef.current = null; }
          if (useAppStore.getState().document) {
            flushStream();
          }
        } catch { /* finally 블록 에러 무시 */ }
        setProgressInfo(null);
        setIsGenerating(false);
        clientRef.current = null;
      }
    }
  };

  /**
   * QA29(C-3): 중단된 요약의 부분 저장 제안. 제안이 없으면 null — UI 는 이 값이 있을 때만
   * 배너에 버튼 하나를 그리면 된다(`label` 을 그대로 쓰고 클릭에 `commit` 호출).
   *
   * `commit` 은 사용자의 승인이 있을 때만 호출돼야 하며, 커밋 시점에 조건이 바뀌었으면
   * (새 요약이 돌고 있거나 문서가 교체됨) 아무 것도 하지 않고 false 를 돌려준다.
   */
  const getPartialRecovery = useCallback((): { label: string; commit: () => boolean } | null => {
    if (!partialRecoveryRef.current) return null;
    return {
      label: t('summary.partialRecoverAction'),
      commit: () => {
        const pending = partialRecoveryRef.current;
        if (!pending) return false;
        const st = useAppStore.getState();
        // 새 run 이 돌고 있으면 그 스트림을 덮어쓰게 되고, 문서가 바뀌었으면 남의 세션 파일에
        // 이 본문이 기록된다(QA20 C-MED 가 성공 커밋 경로에서 막은 것과 같은 오염).
        if (st.isGenerating || st.document?.id !== pending.docId) return false;
        partialRecoveryRef.current = null;
        // 절단 표식은 이 파일의 기존 규약(INTEGRATION_LABELS.truncated)과 같은 자리·형식 —
        // 본문 말미에 대괄호 한 줄. 저장본만 봐도 미완성임을 알 수 있어야 한다.
        const marked = `${pending.content.trimEnd()}\n\n${t('summary.partialMarker')}`;
        st.replaceSummaryStream(marked);
        // setSummary 가 summaryStreamComplete 를 세워 자동저장 게이트를 통과시킨다 —
        // 영속 경로가 실제로 집는 값은 summaryStream 이므로 replace 가 먼저다.
        st.setSummary({
          id: crypto.randomUUID(),
          documentId: pending.docId,
          type: pending.type,
          content: marked,
          model: pending.model,
          provider: pending.provider,
          createdAt: new Date(),
          durationMs: pending.durationMs,
        });
        st.setError(null);
        st.setNotice({ message: t('summary.partialSaved') });
        return true;
      },
    };
  }, []);

  return { handleSummarize, handleAbort, getPartialRecovery };
}
