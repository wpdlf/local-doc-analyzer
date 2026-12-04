// Design Ref: §3.3.2 parseCitations — 단일 진실원, 순수 함수
// Plan SC: SC-01 (청크 page 메타데이터), SC-02 (인용 토큰), SC-05 (legacy 호환)
import type { UnitKind } from '../types';
import { t, type TranslationKey } from './i18n';

/**
 * 페이지 인용 토큰 정규식.
 * 매칭 예시: `[p.12]`, `[p. 5]`, `[P.100]`, 그리고 컬렉션 Q&A 의 문서명 접두 `[Beta.pdf p.5]`
 * 명명 그룹 `page`: 페이지 번호 (숫자), `doc`: 선택적 문서명 접두 (multi-doc Phase 2)
 *
 * 'g' flag — matchAll 반복 사용
 * 'i' flag — 대소문자 무시 (LLM 이 간혹 `[P.5]` 출력)
 *
 * multi-doc Phase 2: 여러 문서에 걸친 답변은 출처를 `[문서명 p.N]` 으로 인용한다. 접두 그룹
 * `(?:(?<doc>[^[\]|]+?)\s+)?` 은 선택적 — `[p.5]` 는 doc 없이 그대로 매칭(후방 호환). doc 명은
 * 대괄호/파이프를 포함할 수 없고 `p.` 직전 공백으로 구분된다.
 *
 * 파이프 이후의 quote 포맷(`[p.N|...]`)도 관용적으로 허용 — 과거 DR-03 하이라이트 기능에서
 * 사용한 확장이지만 기능이 제거된 후에도 LLM 이 quote 를 포함할 수 있어, 정규식이 호환적으로
 * 인식하되 quote 내용은 무시한다. `\|[^\]\n]{0,200}` 는 선택적으로 소비만 한다.
 */
// 보안(ReDoS): doc 그룹을 `{1,120}` 로, quote-tail 을 `{0,200}` 로 상한 — 무제한 `[^\]]*` 는
// 닫히지 않은 파이프 인용(`[p.5| [p.5| …`, 악성 PDF→LLM)에서 시작 위치당 O(n) 백트래킹 × n
// 개 opener = O(n²) UI 프리즈였다(QA14 B-MED: 192KB 22s). 상한으로 opener 당 백트래킹을 200 에
// 묶어 전체 O(200·n) 선형화. \n 제외로 줄 경계 차단.
// QA27(D-Low): 종전 주석은 "quote 는 어차피 무시하므로 **절단** 무해" 라고 적었는데 사실이
// 아니다 — 상한을 넘는 quote 는 잘리는 게 아니라 **토큰 전체가 매칭에 실패**해 그 인용이
// 평문으로 강등된다(클릭 불가). quote 포맷은 제거된 기능의 잔재라 실사용 빈도가 사실상 0 이고
// 상한을 풀면 위 ReDoS 가 되살아나므로 동작은 그대로 둔다 — 주석만 실제와 맞춘다.
// 2026-12: 상한만으로는 모자랐다. 꼬리가 `(?:\s*\|\s*[^\]\n]{0,200})?\s*\]` 이던 시절, 파이프 뒤의 공백을
// 세 조각(`\|` 뒤 `\s*` · `{0,200}` · 닫기 앞 `\s*`)이 나눠 읽을 수 있어 **opener 하나**로도 이차였다 —
// 닫히지 않은 `[p.1|` 뒤 공백 8,000자에 3.3초, 길이가 두 배면 네 배(상한은 가운데 조각만 묶는다).
// 지금 꼴은 쪽 번호 뒤 공백을 한 번만 읽고(`\s*`), 파이프 뒤는 `{0,200}` 하나가 공백까지 맡는다 — 같은
// 글자를 읽을 수 있는 조각이 이웃하지 않으므로 opener 당 "공백 길이 + 200" 으로 끝난다. 아래
// BARE_TOKEN_RE 와 같은 꼬리다. 값: 파이프 뒤는 **공백을 합쳐 한 줄 200자**가 됐다(종전에는 quote 앞뒤
// 공백 · 줄바꿈을 상한 밖에서 따로 받았다). 넘는 토큰은 위 "긴 quote" 와 같은 길로 평문이 된다.
export const CITATION_REGEX = /\[(?:(?<doc>[^[\]|\n]{1,120}?)\s+)?p\.\s*(?<page>\d+)\s*(?:\|[^\]\n]{0,200})?\]/gi;

/**
 * 한 대괄호에 **여러 쪽**을 적은 인용을 단일 토큰의 연속으로 푼다.
 *
 *   `[p.2, p.27]`        → `[p.2][p.27]`
 *   `[p.47, 48, 57]`     → `[p.47][p.48][p.57]`
 *   `[p.17-23]`          → `[p.17][p.23]`
 *   `[Beta.pdf p.2, 27]` → `[Beta.pdf p.2][Beta.pdf p.27]`
 *
 * ## 왜 필요한가 (실측 2026-10-30, 한국어 실문서 5종)
 *
 * 프롬프트는 "단일 페이지 하나를 골라 `[p.N]`" 을 요구하지만 로컬 모델은 지키지 않는다 —
 * gemma4:e2b 가 문서당 23회, gemma3 가 11회 `[p.2, p.27]` 을 냈다. 위 CITATION_REGEX 는 단일
 * 쪽만 알기 때문에:
 *   - `[p.2, p.27]` 은 doc 그룹이 `p.2,` 를 **문서명**으로 삼켜 "문서 `p.2,` 의 27쪽" 이 된다.
 *     화면에는 닫힌 문서의 인용으로 뜨고 2쪽 인용은 흔적도 없다.
 *   - `[p.47, 48, 57]` · `[p.17-23]` 은 아예 매칭되지 않아 평문으로 남는다(클릭 불가).
 *
 * ## 왜 정규식을 넓히지 않고 앞 단계에서 푸는가
 *
 * CITATION_REGEX 는 "토큰 하나 = 쪽 하나" 를 전제로 여러 곳이 쓴다(문서명 승격·맨 인용 제거·
 * 마인드맵·수식 판정). 정규식이 여러 쪽을 물어 오게 바꾸면 그 전부가 새 모양을 알아야 한다.
 * 반대로 **읽기 전에 단일 토큰으로 풀어 두면** 뒤쪽은 지금 그대로 옳다. 그래서 이 파일의 인용
 * 프리미티브는 전부 첫 줄에서 이 함수를 거친다 — 하나라도 빠지면 순서에 따라 새는 자리가
 * 생긴다(예: `stripBareCitations` 가 `[p.2, p.27]` 을 문서명 달린 인용으로 보고 통과시킨 뒤
 * 다음 단계가 풀면, 컬렉션 답변에 **출처 없는 맨 인용**이 남아 활성 문서의 버튼이 된다).
 *
 * ## 무엇을 건드리지 않는가
 *
 * 대괄호 안을 쉼표·세미콜론으로 쪼갠 **모든 조각이 쪽 표기일 때만** 푼다. 그래서
 * `[1, 2, 3]`·`[Report, final.pdf p.5]`(문서명에 쉼표)·`[p.1-30.pdf p.5]`(쪽 표기처럼 생긴
 * 파일명)는 그대로다. 쪽이 하나뿐인 토큰과 `|` 가 든 quote 확장도 손대지 않는다.
 *
 * 그리고 **인용이 아닐 수 있는 모양은 풀지 않는다**(2026-11-30 리뷰) — 틀리게 풀면 멀쩡하던 것이
 * 깨지고, 안 풀면 종전 그대로일 뿐이다:
 *   - 문서명은 **첫 조각의 것 하나**다. 뒤 조각은 그 이름을 되풀이할 수만 있다(`[Beta.pdf p.2,
 *     Beta.pdf p.27]`). `[A p.3, B.pdf p.7]` 을 두 문서로 풀면, 이름에 쪽 표기와 쉼표가 든 파일
 *     (`수학의정석 p.12, 15.pdf`)은 앱이 붙인 자기 라벨이 전부 두 동강 난다.
 *   - 문서명 자리가 쪽 표기나 구분자로 끝나거나(`[p.3 - p.5 - p.9]` 의 "p.3 -") 쪽 표기를 품고 있으면
 *     (`[p.2 and p.5-7]` 의 "p.2 and") 문서명이 아니다. 풀면 쪽이 문서명 속으로 사라지거나, 한 번 더
 *     풀리는 모양이 나와 멱등이 깨진다.
 *   - 거꾸로 가는 범위(`[p.3-1]`)는 범위가 아니라 절 번호이기 쉽다.
 *   - 바로 뒤에 주소 괄호가 오는 대괄호(`[매뉴얼 p.3-5](https://…)` · `![p.3-5](img.png)`)는 마크다운
 *     링크·그림의 글자다.
 *
 * 알고도 두는 것: 쪽 표기 앞의 **글**은 문서명과 구별할 수 없다(`[see p.3, 5]` → `[see p.3][see p.5]`).
 * 단일 토큰 `[see p.3]` 을 CITATION_REGEX 가 원래 그렇게 읽으므로 여기서만 달리 볼 근거가 없다.
 *
 * 범위는 **양 끝 쪽**만 남긴다. 사이 쪽을 전부 버튼으로 만들면 `[p.17-83]` 한 번에 버튼
 * 67개가 줄을 덮고, 시작 쪽만 남기면 모델이 적은 끝 쪽이 사라진다.
 */
export function expandMultiPageCitations(text: string): string {
  if (!text.includes('[')) return text;
  // 먼저 잘못 닫힌 인용을 바로잡는다 — 바로잡힌 `[p.19, p.20]` 은 아래에서 이어서 풀린다.
  const source = repairBrokenCitationClose(text);
  return source.replace(MULTI_CANDIDATE_RE, (raw: string, inner: string, offset: number) => {
    // 싼 사전 판정 — 대부분의 대괄호(링크·배열·단일 인용)는 여기서 끝난다.
    if (!MULTI_HINT_RE.test(inner) || !PAGE_HINT_RE.test(inner)) return raw;
    const after = offset + raw.length;
    if (source.charCodeAt(after) === 0x28) {
      LINK_TAIL_RE.lastIndex = after;
      if (LINK_TAIL_RE.test(source)) return raw;
    }
    return expandBracket(inner) ?? raw;
  });
}

/**
 * 닫는 대괄호 자리에 닫는 소괄호가 온 인용(`…구현한다[p.34).`)을 `[p.34]` 로 바로잡는다.
 *
 * ## 왜 필요한가 (실측 2026-11-30, gemma4:e2b · thinking 끔 · 실문서의 통합 요약)
 *
 * 같은 입력으로 통합 요약을 15회씩 만들었을 때 thinking 을 끈 쪽은 3회에서 인용 732개 중 28개가 이 꼴이었다
 * (켠 쪽 15회 814개 중 0). 한 번 미끄러지면 그 뒤 줄들이 같은 꼴을 따라 해 한 요약에 7~14개가 몰린다.
 * CITATION_REGEX 는 `]` 로 닫힌 것만 알므로 그대로 두면 평문 `[p.34).` 가 화면에 남는다(버튼이 되지 않는다).
 * 관찰된 28개는 전부 "쪽 표기뿐 + 앞에 안 닫힌 소괄호 없음" 이었다.
 *
 * ## 무엇을 건드리지 않는가
 *
 * - 대괄호 안이 **쪽 표기뿐**(`p.N` · 나열 · 범위)일 때만 고친다. 문서명이나 글이 섞인 것(`[Beta.pdf p.3)` ·
 *   `[see p.3)`)은 재 본 적이 없는 모양이라 그대로 둔다.
 * - 같은 줄의 앞쪽에 **닫히지 않은 여는 소괄호**가 있으면 그대로 둔다(`(자세한 내용은 [p.34)`). 그 닫는 소괄호는
 *   앞 소괄호의 짝이고 빠진 것이 `]` 일 수 있다 — 어느 쪽인지 알 수 없다.
 *
 * 여기서 고치는 이유는 expandMultiPageCitations 와 같다: 인용 프리미티브가 전부 첫 줄에서 그 함수를 거치므로
 * 뒤쪽은 지금 그대로 옳다.
 */
function repairBrokenCitationClose(text: string): string {
  if (!text.includes(')')) return text;
  return text.replace(BROKEN_CLOSE_RE, (raw: string, inner: string, offset: number) => {
    let closers = 0;
    const floor = Math.max(0, offset - PAREN_LOOKBACK_CHARS);
    for (let i = offset - 1; i >= floor; i--) {
      const c = text.charCodeAt(i);
      if (c === 0x0a) break;
      if (c === 0x29) closers++;
      else if (c === 0x28) {
        if (closers === 0) return raw;
        closers--;
      }
    }
    return `[${inner}]`;
  });
}

// 보안(ReDoS): 반복마다 상한이 있고, 숫자 뒤에는 구분자나 닫는 괄호만 올 수 있어 되짚을 갈래가 없다.
// 공백은 한 줄 안의 것만(`[ \t]`) — 줄을 넘는 것은 인용이 아니다.
// 머리의 `(?:p\.)` 묶음은 뜻이 없다 — 수량자 닫는 중괄호 바로 뒤에 `p` 가 오면 source-scan 의 개수 표기 가드
// (`${n}p` 조립 금지)가 이 줄을 잡는다.
// 꼬리의 `(?!\])`: `[p.34)]` 처럼 대괄호가 뒤따르면 그대로 둔다 — 고치면 `[p.34]]` 로 대괄호가 하나 남는다(관찰된 적 없는 꼴).
const BROKEN_CLOSE_RE = /\[([ \t]{0,3}(?:p\.)[ \t]{0,3}\d{1,7}(?:[ \t]{0,3}[,;\-\u2013\u2014~\uFF5E\u301C][ \t]{0,3}(?:p\.[ \t]{0,3})?\d{1,7}){0,30}[ \t]{0,3})\)(?!\])/gi;
/**
 * 앞에서 연 소괄호를 찾아 되짚는 거리. 줄 머리까지 매번 되짚으면 깨진 인용이 많은 긴 줄에서 이차가 된다.
 * 이보다 멀리서 연 소괄호는 못 보지만, 그때는 고칠 뿐이다(인용은 살고 소괄호 짝 하나가 어긋난다).
 */
const PAREN_LOOKBACK_CHARS = 300;

// 보안(ReDoS): 길이 상한으로 여는 괄호 하나당 스캔을 200자에 묶는다(CITATION_REGEX 와 같은 방침).
// `|`·개행·중첩 괄호를 빼므로 quote 확장과 여러 줄에 걸친 대괄호는 후보가 되지 않는다.
const MULTI_CANDIDATE_RE = /\[([^[\]|\n]{1,200})\]/g;
/**
 * 나열 구분자(쉼표·세미콜론 · 전각 `、` `，` · `&` · `/` · 낱말 `및` `and`) 또는 범위 구분자(하이픈·대시·물결)가 하나라도 있는가.
 * 싼 사전 판정일 뿐이다 — 전각 쉼표부터 `and` 까지는 PAGE_CONNECTOR_RE 가 쪽 번호 사이에서만 구분자로 읽는다.
 */
const MULTI_HINT_RE = /[,;\-\u2013\u2014~\uFF5E\u301C\u3001\uFF0C&/]|\s(?:및|and)\s/i;
const PAGE_HINT_RE = /p\.\s*\d/i;
/** 첫 조각의 끝에 붙은 쪽 표기 — `p.N` 또는 `p.N-M`(`pp.` 도 받는다). 그 앞은 문서명이다. */
const PIECE_PAGE_TAIL_RE = /p{1,2}\.\s*(\d{1,7})(?:\s*[-\u2013\u2014~\uFF5E\u301C]\s*(?:p{1,2}\.\s*)?(\d{1,7}))?$/i;
/** 둘째 조각부터 — 쪽뿐이다. `p.` 는 생략할 수 있다(`[p.47, 48]` 의 `48`). 문서명은 올 수 없다. */
const PIECE_LATER_RE = /^(?:p{1,2}\.\s*)?(\d{1,7})(?:\s*[-\u2013\u2014~\uFF5E\u301C]\s*(?:p{1,2}\.\s*)?(\d{1,7}))?$/i;
/** 문서명 자리가 범위 구분자로 끝난다 = 문서명이 아니라 범위 표기의 일부다(`[3 - p.5, 7]` 의 "3 -"). */
const NOT_A_DOC_NAME_RE = /[-\u2013\u2014~\uFF5E\u301C]$/;
/** 문서명 자리에 든 쪽 표기(`p.2 참고` 의 `p.2` · `pp.2`). 낱말 속의 `p.`(`Chap.2` · `app.3`)는 쪽 표기가 아니다. */
const PAGE_TOKEN_IN_DOC_RE = /(?:^|\s)p{1,2}\.\s*\d/i;
/**
 * 쪽 번호 사이의 나열 구분자(QA36) — 전각 쉼표 `、` `，` · `&` · `/` · 낱말 `및` `and`. 쉼표로 바꿔 쪼개기에 넘긴다.
 * 바로 앞이 쪽 번호(숫자)이고 바로 뒤가 쪽(`p.` · 숫자)일 때만이며, 첫 쪽 표기 **뒤에서만** 찾는다 — 그 앞은 문서명이라
 * `R&D` · `2024/03` · `第1、2章` 같은 글자를 건드리면 문서명이 쪼개진다. `또는` · `or` 는 나열이 아니라 그대로 둔다.
 * 보안(ReDoS): 대괄호 안(200자 상한)에만 쓰고, 숫자 하나당 공백을 몇 번 되짚을 뿐이다.
 */
const PAGE_CONNECTOR_RE = /(\d)(?:\s*[\u3001\uFF0C&/]|\s+(?:및|and)(?=\s))\s*(?=(?:p{1,2}\.\s*)?\d)/gi;

/** 첫 쪽 표기 뒤의 나열 구분자를 쉼표로 바꾼다. 쪽 표기가 없으면 그대로. */
function normalizePageConnectors(inner: string): string {
  const at = inner.search(PAGE_TOKEN_IN_DOC_RE);
  if (at < 0) return inner;
  return inner.slice(0, at) + inner.slice(at).replace(PAGE_CONNECTOR_RE, '$1,');
}
/**
 * 대괄호 바로 뒤가 마크다운 링크의 **주소 자리**인가 — `(주소)` · `(주소 "제목")` · `(<공백 든 주소>)` · `()`.
 * 그러면 대괄호는 링크(또는 `![…](…)` 그림)의 글자다.
 *
 * 주소는 공백을 품지 못한다. 그래서 괄호 안에 공백이 있는데 따옴표 제목 꼴이 아니면 그냥 글이다
 * (`[p.2, p.27](단, 예외 있음)`). 첫 판은 주소의 머리말 목록(http·mailto·www·#·/)으로 판정했는데,
 * 목록에 없는 주소(`file.pdf`·`docs/a.md`)의 링크를 풀어 깨뜨렸다 — 목록 대신 문법을 본다.
 * 공백 없는 한 낱말짜리 괄호(`(참고)`)도 주소로 보게 되지만, 그쪽은 안 풀려도 종전 그대로일 뿐이다.
 *
 * sticky(`y`) — 호출부가 `lastIndex` 를 대괄호 바로 뒤로 맞춘다(그 자리에서만 맞는다).
 * 보안(ReDoS): 구간마다 길이 상한이 있고, 주소의 두 갈래는 첫 글자로 갈려 되짚을 길이 하나뿐이다.
 */
const LINK_TAIL_RE = /\((?:<[^<>\n]{0,200}>|(?:[^\s()<>]|\([^\s()<>]{0,100}\)){0,200})(?:[ \t]+(?:"[^"\n]{0,200}"|'[^'\n]{0,200}'))?[ \t]*\)/y;
/** CITATION_REGEX 의 doc 그룹 상한과 같다 — 넘으면 풀어도 다시 읽히지 않는다. */
const MAX_DOC_LABEL_CHARS = 120;

function expandBracket(inner: string): string | null {
  const pieces = normalizePageConnectors(inner).split(/[,;]/);
  let multi = pieces.length > 1;
  let doc = '';
  const tokens: string[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!.trim();
    let first: string | undefined;
    let last: string | undefined;
    if (i === 0) {
      const m = PIECE_PAGE_TAIL_RE.exec(piece);
      if (!m) return null;
      const head = piece.slice(0, m.index);
      if (head) {
        // `exp.5` 처럼 낱말 속에 든 `p.` 는 쪽 표기가 아니다 — 문서명과는 공백으로 떨어져 있어야 한다.
        if (!/\s$/.test(head)) return null;
        // 문서명은 뒤 조각이 이어받는다(`[Beta.pdf p.2, 27]` 의 27 도 Beta.pdf 다).
        doc = head.trim();
        if (doc.length > MAX_DOC_LABEL_CHARS || NOT_A_DOC_NAME_RE.test(doc)) return null;
        // `[p.2 and p.5-7]` 의 "p.2 and" 는 문서명이 아니다 — 받으면 2쪽이 문서명 속으로 사라진다.
        if (PAGE_TOKEN_IN_DOC_RE.test(doc)) return null;
      }
      [, first, last] = m;
    } else {
      // 첫 조각과 **같은 문서명**을 되풀이한 조각(`[Beta.pdf p.2, Beta.pdf p.27]`)은 그 문서의 쪽이다.
      // 이름을 떼고 나면 `p.` 가 바로 와야 한다 — 아니면 이름이 더 이어지는 다른 문서일 수 있다.
      let rest = piece;
      if (doc && piece.startsWith(doc)) {
        const tail = piece.slice(doc.length);
        if (/^\s+p{1,2}\./i.test(tail)) rest = tail.trimStart();
      }
      const m = PIECE_LATER_RE.exec(rest);
      if (!m) return null;
      [, first, last] = m;
    }
    if (first === undefined) return null;
    // 숫자로 한 번 읽어 `p.07`·`p.7` 을 같은 쪽으로 본다(중복 제거의 기준).
    const pages = [Number.parseInt(first, 10)];
    if (last !== undefined) {
      const end = Number.parseInt(last, 10);
      if (end < pages[0]!) return null;
      pages.push(end);
      multi = true;
    }
    for (const page of pages) {
      const token = doc ? `[${doc} p.${page}]` : `[p.${page}]`;
      if (!tokens.includes(token)) tokens.push(token);
    }
  }
  return multi ? tokens.join('') : null;
}

/**
 * 인용 토큰을 지운 자리 표시용 sentinel 과 "남은 것이 sentinel/구분자뿐인가" 판정 정규식.
 *
 * QA25(C-LOW): 이전에는 이 값을 **날 NUL 바이트로 소스에 직접 박아** 넣었다. 그래서 ripgrep 이
 * 이 파일을 binary 로 분류해 검색 결과에서 통째로 빠졌다(매칭 라인을 하나도 내놓지 않음).
 * 이 저장소는 소스 스캔을 회귀 가드로 쓰는 곳이 여럿이라(i18n 계약·IPC 배선·updater 캐시명),
 * 검색에서 사라지는 파일은 그 가드가 조용히 무력화될 수 있다는 뜻이다. safe-markdown 이 R29 에서
 * 정확히 같은 이유로 고쳤던 것의 형제 누락이다.
 *
 * WARNING 정규식은 **리터럴로** 쓴다. 템플릿 리터럴로 조립하면 JS 가 백슬래시-s 를 알 수 없는
 * 이스케이프로 보고 백슬래시를 떨어뜨려, 공백 대신 **문자 s** 를 매칭하게 되어 조용히 오작동한다.
 */
const SENTINEL = '\u0000';
const SENTINEL_ONLY_RE = /^[\u0000\s.,]*$/;

/**
 * 교차 문서 인용 라벨(`[문서명 p.N]`)에 쓸 문서명으로 정규화.
 *
 * 위 CITATION_REGEX 의 doc 그룹(`[^[\]|\n]{1,120}?`)이 허용하지 않는 문자를 공백으로 치환하고
 * 길이를 110 으로 제한한다(뒤에 붙는 ` p.N` 여유). 정규화하지 않으면 `[2024] Report.pdf` 같은
 * 파일명이 doc 그룹에 걸리지 않아 인용이 비클릭 plain text 로 강등된다(QA9 B-LOW).
 *
 * QA21(D-MED): **생산자와 소비자가 같은 함수를 써야 한다.** 이전에는 라벨 생산(use-qa)에만
 * 이 정규화가 있고, 클릭 해석(CitationButton)은 **가공 전 원본 fileName 과 정확 일치**를
 * 요구했다. 그래서 파일명에 `[ ] |`·연속 공백이 있거나 110자를 넘으면 두 값이 구조적으로
 * 어긋나 그 문서로의 인용이 전부 "문서 닫힘" 으로 비활성화됐다(열려 있는데도).
 * 순수 함수로 분리해 양쪽이 공유한다 — citation.test.ts 가 왕복 불변식을 가드한다.
 */
export function sanitizeDocLabelName(fileName: string): string {
  return fileName
    .replace(/[[\]|\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110)
    .trim();
}

/**
 * 맨 인용(`[p.N]`)에 출처 문서명을 붙여 교차 문서 라벨(`[문서명 p.N]`)로 승격한다.
 *
 * QA27(B-High, 조용한 오답): 교차 문서 합성(컬렉션 통합/비교 요약)은 각 멤버의 **저장된
 * 단일-문서 요약**을 그대로 reduce 프롬프트에 넣는데, 그 요약은 정의상 맨 `[p.N]` 로 가득하다.
 * 출처 접두는 프롬프트 지시로만 요구했으므로, 모델이 한 문장이라도 원문의 라벨을 그대로
 * 복사하면 doc 그룹이 없는 인용이 최종 답변에 남는다. 그러면 CitationButton 은 그것을
 * **활성 문서의 인용**으로 해석해(isCrossDoc=false → activePageCount 로 검증) 멀쩡히 클릭
 * 가능한 버튼으로 렌더하고, 클릭하면 지금 보고 있는 문서의 그 페이지로 점프한다 —
 * 근거는 다른 문서에 있는데. docName 이 아예 없으므로 QA21 이 세운 동명 모호성·닫힌 문서
 * 가드는 전부 비껴간다.
 *
 * 모델의 지시 이행에 의존하지 않고 **입력 쪽에서 미리 승격**해, 모델이 그대로 복사해도
 * 이미 올바른 라벨이 되게 한다. 이미 doc 접두가 있는 토큰은 손대지 않는다 — 그 멤버 요약이
 * 또 다른 문서를 인용하고 있을 수 있고, 그 출처를 이 파일명으로 덮으면 새 오답이 된다.
 */
export function qualifyBareCitations(text: string, fileName: string): string {
  const label = sanitizeDocLabelName(fileName);
  if (!label) return text;
  const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
  return expandMultiPageCitations(text).replace(re, (raw: string, ...args: unknown[]) => {
    const groups = args[args.length - 1] as { doc?: string; page?: string } | undefined;
    if (!groups?.page) return raw;
    if (groups.doc !== undefined) return raw; // 이미 출처가 붙어 있으면 그대로(다른 문서의 인용일 수 있다)
    return `[${label} p.${groups.page}]`;
  });
}

/**
 * 문자 예산으로 잘린 텍스트의 **끝에 남은 반쪽 인용 토큰**을 제거한다.
 *
 * QA27(B-MED): 예산 절단(`slice`)은 임의 오프셋에서 자르는데, 대상은 문단마다 `[p.N]` 이 박힌
 * LLM 출력이라 토큰 한가운데가 잘릴 확률이 낮지 않다. `[p.123]` 이 `[p.12` 로 남으면 그 자체는
 * CITATION_REGEX 에 안 걸려 평문이 되지만, 이 텍스트는 **다음 단계 모델의 입력**이다 —
 * 통합 요약·컬렉션 합성 모델이 그 반쪽을 보고 `[p.12]` 로 완성해 버리면, 범위 안의 번호라
 * clampCitationPage 를 통과해 **엉뚱한 페이지를 가리키는 정상 버튼**이 된다.
 *
 * 상한 130 = doc 그룹 상한(120) + `p.N` 여유. 닫히지 않은 `[` 만 지우므로 완성된 토큰은
 * `]` 를 포함해 매칭되지 않는다.
 */
export function stripTrailingPartialCitation(text: string): string {
  return text.replace(/\[[^\]\n]{0,130}$/, '');
}

/**
 * 텍스트에서 모든 인용 토큰(`[p.N]`, `[p.N|quote]`) 을 제거.
 *
 * v0.18.22 (C-L1): R36 P2-b 가 `use-qa.splitIntoSentences` 에 인라인으로 두었던 strip
 * 정규식과 `CITATION_REGEX` 간 비대칭(non-greedy `*?` vs greedy `*`)을 single source of
 * truth 로 통합. 본문 의미 기반 처리가 필요한 곳(예: `verifyAnswerSentences` 의 sentence
 * split) 에서 토큰을 사전 strip 하여 fragment noise 를 차단.
 *
 * 주의: g flag 가 stateful 이므로 매 호출마다 fresh RegExp 인스턴스를 생성한다.
 * `CITATION_REGEX` 자체를 직접 `replace` 에 넘기면 lastIndex 가 호출 간 누적되어 silent
 * miss 가 발생할 수 있다 (`parseCitations` 가 사용하는 dispose 패턴과 동일 원리).
 */
export function stripCitations(text: string): string {
  if (text.length === 0) return text;
  const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
  return expandMultiPageCitations(text).replace(re, '');
}

/**
 * safe-markdown 의 text renderer 에서 사용할 단일 세그먼트.
 * - `type: 'text'`  → 일반 텍스트 (content 사용)
 * - `type: 'citation'` → 페이지 인용 (page 사용, raw 는 디버그용)
 */
export interface CitationSegment {
  type: 'text' | 'citation';
  content?: string;
  page?: number;
  /** 컬렉션 Q&A 교차 문서 인용의 출처 문서명 (`[문서명 p.N]`). 단일 문서 인용은 undefined. */
  docName?: string;
  raw?: string;
}

/**
 * 텍스트를 text/citation 세그먼트 배열로 파싱.
 *
 * 동작 원칙:
 * - 인용이 하나도 없으면 전체를 단일 `{type:'text'}` 세그먼트로 반환 (FR-12 legacy 호환)
 * - 공백 문자열은 단일 text 세그먼트로 반환 (호출자가 처리)
 * - 빈 문자열은 빈 배열
 * - 0 이나 음수 페이지는 text 로 취급 (정규식 `\d+` 이 매칭 안 함)
 */
export function parseCitations(source: string): CitationSegment[] {
  if (source.length === 0) return [];
  // 여러 쪽 인용을 먼저 푼다 — 스트리밍 중인 본문과, 이 수정 이전에 저장된 요약이 여기로 온다
  // (저장 시점의 정규화는 `normalizeCitationPlacement` 가 맡지만 그 둘에는 닿지 않는다).
  const text = expandMultiPageCitations(source);
  const segments: CitationSegment[] = [];
  let lastIdx = 0;
  // matchAll 은 iterable — 매 호출마다 새 iterator 가 필요하므로 정규식을
  // 지역 복제해 lastIndex 오염을 방지. (g flag 정규식의 전역 상태 문제)
  const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
  for (const match of text.matchAll(re)) {
    const raw = match[0];
    const pageStr = match.groups?.page;
    if (!pageStr) continue;
    const docName = match.groups?.doc?.trim() || undefined;
    const start = match.index ?? 0;
    if (start > lastIdx) {
      segments.push({ type: 'text', content: text.slice(lastIdx, start) });
    }
    const page = Number.parseInt(pageStr, 10);
    if (Number.isFinite(page) && page >= 1) {
      segments.push({ type: 'citation', page, docName, raw });
    } else {
      // 0 이나 invalid 는 원본 text 를 유지 (LLM 이 잘못 생성한 경우 대비)
      segments.push({ type: 'text', content: raw });
    }
    lastIdx = start + raw.length;
  }
  if (lastIdx < text.length) {
    segments.push({ type: 'text', content: text.slice(lastIdx) });
  }
  // 인용이 하나도 없었으면 전체를 단일 text 로 반환 (상위 코드 분기 단순화)
  if (segments.length === 0 && text.length > 0) {
    segments.push({ type: 'text', content: text });
  }
  return segments;
}

/** 괄호 해제가 보는 인용 토큰 — 문서명 없는 `[p.N]` · `[p.N|quote]`. quote 는 CITATION_REGEX 와 같은 상한. */
const BARE_TOKEN_RE = /\[p\.\s*\d+\s*(?:\|[^\]\n]{0,200})?\]/gi;

function isBlankBetween(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (!/\s/.test(text[i]!)) return false;
  return true;
}

/**
 * 인용만 든 괄호를 벗긴다: `([p.5])` → `[p.5]`, `( [p.2][p.27] )` → `[p.2][p.27]`.
 *
 * 보안(ReDoS): 종전에는 정규식 하나로 했다. 토큰 하나짜리(`\(\s*(토큰)\s*\)`)일 때도 quote 꼬리가
 * 무제한이라 닫히지 않은 파이프 인용에서 이차였고, 여러 토큰을 받도록 `(토큰\s*)+` 로 넓히자
 * **지수**가 됐다(quote 꼬리의 공백을 나누는 길이 여럿 — 닫는 괄호가 없으면 토큰 14개에 4.25초,
 * 하나 늘 때마다 4배). 정규식을 손보는 대신 **토큰을 한 번만 찾고** 그 앞뒤를 직접 본다:
 * 토큰 탐색은 꼬리 상한(200자) 덕에 선형이고, 묶음 앞뒤의 공백은 묶음마다 한 번씩만 훑는다.
 */
function unwrapParenthesizedCitations(text: string): string {
  if (!text.includes('(')) return text;
  const re = new RegExp(BARE_TOKEN_RE.source, BARE_TOKEN_RE.flags);
  let out = '';
  let copied = 0; // text[0, copied) 는 이미 out 에 옮겼다
  let m = re.exec(text);
  while (m) {
    // 사이에 공백만 두고 이어지는 토큰들을 한 묶음으로 본다.
    const start = m.index;
    let end = start + m[0].length;
    let next = re.exec(text);
    while (next && isBlankBetween(text, end, next.index)) {
      end = next.index + next[0].length;
      next = re.exec(text);
    }
    let open = start - 1;
    while (open >= copied && /\s/.test(text[open]!)) open--;
    let close = end;
    while (close < text.length && /\s/.test(text[close]!)) close++;
    if (open >= copied && text[open] === '(' && text[close] === ')') {
      out += text.slice(copied, open) + text.slice(start, end);
      copied = close + 1;
    }
    m = next;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * LLM 이 자주 어기는 인용 배치 실수를 후처리로 정리.
 * - `([p.N])` / `( [p.N] )` → `[p.N]` (괄호 stripping — 학술 스타일 관성)
 * - `(  [p.N|quote]  )` → `[p.N|quote]`
 * - 독립된 줄의 `- [p.N]` 또는 `* [p.N]` 또는 공백만의 `[p.N]` → 이전 비어있지 않은 줄 끝에 이동
 *
 * 스트리밍 도중에는 적용 불가 (부분 토큰 파괴 위험) — 각 청크 스트림 종료 후 호출.
 */
export function normalizeCitationPlacement(text: string): string {
  if (!text) return text;
  // 0) 여러 쪽 인용을 단일 토큰들로 푼다 — 저장본이 이 모양으로 남아야 뒤 단계(교차 요약 입력의
  //    문서명 승격·마인드맵·검증)가 전부 단일 토큰만 보면 된다.
  // 1) 괄호로 감싸진 인용 해제: `([p.N])` 또는 `([p.N|quote])` → `[p.N...]`. 0) 이 `([p.2, p.27])` 을
  //    `([p.2][p.27])` 로 풀어 놓으므로 토큰이 연달아 올 수 있다.
  let result = unwrapParenthesizedCitations(expandMultiPageCitations(text));

  // 2) 독립적 목록 항목 또는 공백 라인으로 떨어진 인용을 이전 라인 끝으로 이동
  //    정규식: 줄 시작 (선택적 bullet 기호 + 공백) + 인용 (여러 개 가능) + 공백만 → 끝
  const lines = result.split('\n');
  const stripped: string[] = [];
  // 보안(ReDoS): 기존 단일 정규식 `(?:[인용]\s*[.,]?\s*)+$` 은 중첩 반복 + 인접 `\s*` 로
  // 지수적 백트래킹(악성 입력 한 줄로 UI 동결)을 일으켰다. 인용 토큰을 제거한 뒤 남는 것이
  // 구분자(공백/마침표/쉼표)뿐인지 선형 검사로 대체 — CITATION_REGEX 단일 출처 재사용.
  const isStandaloneCitationLine = (line: string): boolean => {
    const body = line.replace(/^[\s\-*•]+/, '');
    if (!body) return false;
    let hadCitation = false;
    const remainder = body.replace(
      new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags),
      () => { hadCitation = true; return SENTINEL; },
    );
    return hadCitation && SENTINEL_ONLY_RE.test(remainder);
  };
  // 보안(이차 시간): 종전에는 인용 줄을 만날 때마다 **붙을 줄을 통째로 다시 만들었다** — 끝 구두점을
  // 찾느라 처음부터 훑고(`[.!?]\s*$` 는 인용 속 마침표마다 시도한다) 잘라 이어 붙였다. 인용 줄이 n 개
  // 이어지면 전부 같은 줄에 붙으므로 O(n²): 2만 줄에 2.5초, 4만 줄에 10초. 줄마다 붙일 인용을
  // 모아 두었다가 끝에서 **한 번만** 조립한다. 결과는 같다 — 인용은 늘 끝 구두점 앞(없으면 줄 끝)에
  // 온 순서대로 쌓이므로, 하나씩 끼우나 한꺼번에 끼우나 같은 자리다.
  const pending = new Map<number, string[]>();
  let anchor = -1; // stripped 에서 마지막으로 비어 있지 않은 줄 — 인용 줄이 붙을 자리
  for (const line of lines) {
    if (isStandaloneCitationLine(line)) {
      // 이 라인의 인용들을 추출 (CITATION_REGEX 단일 출처)
      const citations = Array.from(
        line.matchAll(new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags)),
      ).map((m) => m[0]);
      if (anchor >= 0) {
        const queued = pending.get(anchor);
        if (queued) queued.push(...citations);
        else pending.set(anchor, citations);
      } else {
        // v0.18.5 B6 fix: 부착 대상 비어있지 않은 라인이 위에 없으면 (첫 줄이 단독 인용이거나
        // 직전이 모두 공백 라인) 인용을 버리지 않고 토큰만 든 줄로 남긴다.
        // 과거: `continue` 로 단순 drop → 사용자에게 출처 메타데이터 데이터 손실.
        // 이 줄이 뒤따르는 인용 줄들의 붙을 자리가 된다(비어 있지 않으므로).
        stripped.push(citations.join(''));
        anchor = stripped.length - 1;
      }
    } else {
      stripped.push(line);
      if (line.trim().length > 0) anchor = stripped.length - 1;
    }
  }
  for (const [index, citations] of pending) {
    const prev = stripped[index]!;
    // 끝 구두점 앞에 끼우거나 끝에 붙인다. 구두점은 줄 끝의 공백을 건너뛴 자리 하나만 보면 된다.
    let end = prev.length;
    while (end > 0 && /\s/.test(prev[end - 1]!)) end--;
    const at = end > 0 && '.!?。！？'.includes(prev[end - 1]!) ? end - 1 : prev.length;
    stripped[index] = prev.slice(0, at) + citations.join('') + prev.slice(at);
  }
  result = stripped.join('\n');

  return result;
}

/**
 * 프롬프트 컨텍스트 빌더에서 사용할 페이지 라벨 생성. **항상 단일 `[p.N]`** 만 방출한다.
 * - page 가 없거나 1 미만이면 빈 문자열 (라벨 미첨부)
 *
 * v0.18.21 R35: 과거에는 멀티페이지 청크에 `[p.N-M]` 범위 라벨을 방출하고, LLM 이 이를
 * 단일 페이지로 변환하도록 시스템 프롬프트로 지시했다. 그러나 최종 출력 파서
 * (`CITATION_REGEX`)는 단일 `[p.N]` 만 인식하므로, LLM 이 `[p.5-7]` 을 그대로 복사하면
 * `-7]` 에서 매칭에 실패해 인용이 일반 텍스트로 렌더되며 소실됐다. 범위→단일 변환을
 * 로컬 소형 모델의 지시 준수에 의존한 것이 citation 매치율 88.8% 미달의 1차 원인이었다.
 * 라벨 생성 단계에서 청크 body 시작 페이지로 고정해 근본 원인을 제거한다.
 *
 * Task12 계획 결함 정정: 이 함수는 표시용이 아니다 — `use-qa.ts` 가 이 반환값을 **그대로
 * AI 프롬프트 컨텍스트에 주입**하고, LLM 이 그것을 베껴 응답에 실으면 `CITATION_REGEX` 가
 * 다시 그 문자열을 파싱해 클릭 가능한 인용으로 되살린다. 이 왕복 계약 때문에 반환값은
 * **언제나 ASCII `[p.N]`** 이어야 하고, UI 언어나 문서의 `unitKind`(page/slide/chapter)에
 * 따라 달라지면 절대 안 된다 — 조금이라도 갈리면 그 순간부터 정규식이 매칭에 실패해
 * 모든 Q&A 답변의 인용이 조용히 평문으로 강등된다. 표시용 라벨은 `formatUnitLabel` 이
 * 별도로 맡는다. 이름을 개명한 이유도 이것이다: 이전 이름(`formatPageLabel`)이 "표시
 * 라벨"처럼 들려서, 이 함수를 표시 지점(unitKind 대응)으로 오인해 교체하려던 시도가
 * 있었다 — 프롬프트/정규식이 그대로라는 전제와 정면 충돌하는 변경이었다.
 */
export function formatPromptPageLabel(page?: number): string {
  if (!page || page < 1) return '';
  return `[p.${Math.floor(page)}]`;
}

/**
 * 인용 라벨의 **표시용 단일 통로**.
 *
 * 내부 표현은 언제나 정수 N 이고(프롬프트도 `[p.N]` 그대로, `formatPromptPageLabel` 참조),
 * 갈리는 것은 **화면에 보이는 문구**뿐이다.
 *
 * 대괄호는 붙이지 않는다 — 교차문서 라벨(`[문서명 p.N]`)처럼 대괄호 안에 다른 내용과 함께
 * 조합해야 하는 호출부가 있어, 대괄호 부착은 호출부(`CitationButton`)의 책임으로 둔다.
 *
 * source-scan 가드(`source-scan.test.ts`)가 여기를 거치지 않은 'p.' **문자열 리터럴/템플릿
 * 조립**을 잡는다 — 열거하면 사각이 생기므로(QA33 I3) 위치를 나열하지 않고 소스 전체에서
 * 도출한다. **주의**: 그 가드는 소스 텍스트 패턴만 본다 — i18n 키 참조로 라벨을 내는 자리는
 * 코드에 'p.' 가 없으므로 못 잡는다. 그런 우회였던 `search.page`(GlobalSearch)·`recent.pages`
 * 는 P4 에서 지우고 이 함수·formatUnitCount 로 옮겼다(검색 결과가 unitKind 를 싣게 됐다).
 */
export function formatUnitLabel(page?: number, unitKind: UnitKind = 'page'): string {
  if (page === undefined || !Number.isFinite(page)) return '';
  return t(`citation.unit.${unitKind}` as TranslationKey, { n: String(page) });
}

/**
 * 단위 **개수** 의 표시용 단일 통로(P4) — "12페이지" / "슬라이드 12장" / "(2p)".
 *
 * 최근 문서 목록·헤더·탭이 각자 `${pageCount}p`·`recent.pages` 를 조립해 unitKind 를 몰랐다.
 * 여기를 거치지 않은 개수 조립은 source-scan 가드가 잡는다.
 */
export function formatUnitCount(count: number, unitKind: UnitKind = 'page', style: 'long' | 'short' = 'long'): string {
  const key = style === 'short' ? `unit.countShort.${unitKind}` : `unit.count.${unitKind}`;
  return t(key as TranslationKey, { n: String(count) });
}

/**
 * 단위의 **말하기용** 단일 통로(P4) — 스크린리더·툴팁 문장에 끼워 넣는 "2 페이지"/"슬라이드 2"/"2장".
 * 버튼에 보이는 짧은 라벨(`formatUnitLabel`, "p.2")과 달리 문장 안에서 자연스럽게 읽히는 형태다.
 */
export function formatUnitSpoken(page: number, unitKind: UnitKind = 'page'): string {
  return t(`unit.spoken.${unitKind}` as TranslationKey, { n: String(page) });
}

/**
 * 단위의 **이름**(QA35) — "페이지"/"슬라이드"/"장". 문장 안에서 수식어와 함께 쓰는 자리("시작 {unit}")용.
 * 키를 리터럴 맵으로 두는 이유: 동적 조합(`unit.name.${k}`)이면 i18n 고아 키 가드가 DYNAMIC_PREFIXES
 * 허용 목록으로만 볼 수 있다 — 리터럴이면 가드가 그대로 참조를 확인한다. Record<UnitKind, …> 라
 * 새 단위가 생기면 타입 검사가 여기서 멈춘다.
 */
const UNIT_NAME_KEY: Record<UnitKind, TranslationKey> = {
  page: 'unit.name.page',
  slide: 'unit.name.slide',
  chapter: 'unit.name.chapter',
};
export function formatUnitName(unitKind: UnitKind = 'page'): string {
  return t(UNIT_NAME_KEY[unitKind]);
}

/**
 * 단위 **구간** 표기(QA35) — "2-4 페이지" / "슬라이드 2-4" / "2-4장" (en: "pages 2-4"…).
 *
 * ⚠️ 범위 요약 표식(summary.pageRangeMarker)이 이 값을 **요약 본문에 저장**하고, 그 본문은
 * 이후 교차 요약의 입력이 된다. 그래서 두 가지를 지킨다: ① 'p.' 를 쓰지 않는다 — CITATION_REGEX
 * 가 `[… p.N]` 로 읽어 저장본에 가짜 인용 버튼이 생긴다. ② 표시 라벨(formatUnitLabel)을 쓰지
 * 않는다 — 그쪽은 화면 전용이다. 구분자는 종전 표식과 같은 '-'.
 */
const UNIT_RANGE_KEY: Record<UnitKind, TranslationKey> = {
  page: 'unit.range.page',
  slide: 'unit.range.slide',
  chapter: 'unit.range.chapter',
};
export function formatUnitRange(start: number, end: number, unitKind: UnitKind = 'page'): string {
  return t(UNIT_RANGE_KEY[unitKind], { start: String(start), end: String(end) });
}

/**
 * 인용 페이지가 현재 문서의 유효 범위(1 ~ maxPage) 안에 있는지 검증.
 * 유효하면 page, 아니면 null (UI 에서 disabled 처리)
 */
export function clampCitationPage(page: number, maxPage: number): number | null {
  if (!Number.isFinite(page) || !Number.isFinite(maxPage)) return null;
  if (page < 1 || page > maxPage) return null;
  return Math.floor(page);
}

/**
 * **출처 없는** 맨 인용(`[p.N]`, `[p.N|quote]`)만 제거한다. `[문서명 p.N]` 은 그대로 둔다.
 *
 * QA29(B-Important): 컬렉션 Q&A 에서 컨텍스트는 전부 `[문서명 p.N]` 라벨을 달고 들어가는데,
 * `buildRefinePrompt` 의 규칙이 `[p.N] 인용은 …` 이라는 **단일 문서 형식**을 명시해 모델이
 * 출처를 떼어낼 유인을 직접 만들었다. 떨어진 `[p.5]` 는 `docName === undefined` → `isCrossDoc=false`
 * → **활성 문서**의 pageCount 로 검증돼 멀쩡한 클릭 버튼이 된다(QA21 의 동명 모호성·닫힌 문서
 * 가드를 전부 비껴간다). QA27 은 교차 **요약**의 입력에서 승격해 이 클래스를 닫았지만 Q&A 답변
 * 경로는 남아 있었다.
 *
 * 출력에서는 승격할 수 없다 — 맨 `[p.5]` 가 어느 멤버를 가리키는지 알 방법이 없고, 활성 문서로
 * 단정하면 그거야말로 확신 있는 오답이다. 이 저장소가 QA21·QA27 에서 반복해 택한 방향(모르면
 * 비활성/제거)에 맞춰 **지운다** — 인용 하나를 잃는 것이 엉뚱한 페이지로 보내는 것보다 낫다.
 * 프롬프트 규칙 자체도 함께 고쳐 애초에 떨어지지 않게 한다(use-qa.buildRefinePrompt).
 */
export function stripBareCitations(text: string): string {
  if (text.length === 0) return text;
  const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
  // 먼저 푼다 — 안 그러면 `[p.2, p.27]` 이 "문서명 `p.2,`" 가 달린 인용으로 보여 살아남는다.
  return expandMultiPageCitations(text).replace(re, (match, ...rest) => {
    const groups = rest[rest.length - 1] as { doc?: string } | undefined;
    return groups?.doc === undefined ? '' : match;
  });
}
