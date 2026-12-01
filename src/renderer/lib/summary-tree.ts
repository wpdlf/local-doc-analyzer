// 요약 마인드맵 — 요약 마크다운의 heading 계층(# ## ###…)을 트리로 파싱하는 순수 함수.
// heading 이 하나도 없는 요약은 굵은 소제목 구조(굵은 글씨만 있는 줄 · 굵은 라벨로 시작하는 목록 항목)를 대신 읽는다.
// 외부 의존 0. 각 노드는 섹션(해당 heading ~ 다음 heading 직전) 내 첫 [p.N] 인용을 실어
// 마인드맵 노드 클릭 시 해당 페이지로 점프하는 데 쓴다. citation.ts 의 CITATION_REGEX 를 재사용.

import { CITATION_REGEX, expandMultiPageCitations } from './citation';

export interface SummaryTreeNode {
  /** 안정적 노드 id (heading 등장 순서 기반). */
  id: string;
  /** 단계 — heading 레벨(1~6). 굵은 소제목 구조는 구획 1 · 목록 라벨 2~6 이고, 제목 heading 아래에 붙을 때는 그 레벨만큼 더한다. */
  level: number;
  /** 인용 토큰·강조 마커를 제거한 표시용 제목. */
  title: string;
  /** 섹션 내 첫 [p.N] 인용 페이지(≥1). 없으면 null → 점프 배지 미표시. */
  page: number | null;
  /** 교차 문서 인용(`[문서명 p.N]`)의 출처 문서명. 단일 문서 인용이면 null. CitationButton 라우팅용. */
  docName: string | null;
  children: SummaryTreeNode[];
}

/** 매 호출마다 stateful g-flag 오염을 피하려 fresh RegExp 를 만든다(citation.ts stripCitations 와 동일 원리). */
function freshCitationRe(): RegExp {
  return new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
}

/**
 * heading 텍스트에서 인용 토큰과 "짝을 이룬" 강조 마커만 제거.
 * QA15(A-LOW): 이전엔 `[*_`~]` 를 무조건 제거해 정당한 제목(snake_case `my_doc`, 범위 `2020~2024`,
 * 코드/수식)을 훼손했다. 단일 `_`/`~` 는 보존하고 페어(**·*·__·`·~~)만 벗긴다.
 */
function cleanTitle(raw: string): string {
  return raw
    .replace(freshCitationRe(), '')
    .replace(/\*\*([^*]+?)\*\*/g, '$1')  // **bold**
    // *italic* — QA18(A-LOW): flanking 규칙 적용. 여는 `*` 뒤와 닫는 `*` 앞에 공백이 오면
    // CommonMark 은 강조로 보지 않는다. 미적용 시 `## 2 * 3 * 4 계산` 의 곱셈 기호가 통째로
    // 사라져(`2 3 4 계산`) 텍스트뷰와 제목이 달라졌다.
    .replace(/\*(?!\s)([^*\n]*[^*\s])\*/g, '$1')
    .replace(/__([^_]+?)__/g, '$1')      // __bold__ (단일 _ 는 미제거 → snake_case 보존)
    .replace(/`([^`]+?)`/g, '$1')        // `code`
    .replace(/~~([^~]+?)~~/g, '$1')      // ~~strike~~ (단일 ~ 는 미제거 → 범위 보존)
    .replace(/\s+/g, ' ')
    .trim();
}

/** 텍스트 내 첫 유효 인용(≥1). 없으면 null. 교차 문서 접두 doc 도 함께 추출. */
function firstCitationIn(text: string): { page: number; doc: string | null } | null {
  const m = freshCitationRe().exec(text);
  const raw = m?.groups?.page;
  if (raw === undefined) return null;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return null;
  const doc = m?.groups?.doc;
  return { page: n, doc: doc ? doc.trim() : null };
}

interface RawHeading { level: number; title: string; line: number; }

/** 한 줄을 구조 줄(노드가 될 줄)로 읽는다. 아니면 null. 문서 처음부터 순서대로 한 줄씩 불린다. */
type LineReader = (line: string) => { level: number; title: string } | null;

/** ATX heading(`#`~`######`) 한 줄. */
const readAtxHeading: LineReader = (line) => {
  // 닫는 `#` 시퀀스(예: `## 제목 ##`)도 허용, 제목만 캡처.
  // QA18(A-LOW): 선행 공백 0~3칸 허용 — CommonMark 이 3칸까지 heading 으로 인정하므로,
  // 불허하면 텍스트뷰엔 제목으로 렌더되는 줄이 마인드맵에서만 노드로 누락되고 그 본문이
  // 앞 노드 섹션에 흡수돼 페이지 배지까지 어긋난다(4칸 이상은 코드블록이라 계속 제외).
  const h = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  return h && h[1] && h[2] ? { level: h[1].length, title: h[2] } : null;
};

/** 목록 항목 한 줄: 들여쓰기 · 표식(`-` `*` `+` `1.` `1)`) · 본문. */
const LIST_ITEM_RE = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
/** 굵은 글씨 한 덩어리로만 된 줄(뒤의 쌍점은 허용). 인용을 지우고 앞뒤 공백을 뗀 줄에 댄다. */
const BOLD_ONLY_RE = /^\*\*([^*\n]+?)\*\*[ \t]*[:：]?$/;
/** 목록 항목 본문 머리의 굵은 라벨. */
const BOLD_LABEL_RE = /^\*\*([^*\n]+?)\*\*/;
/** 노드 단계의 상한 — ATX 헤딩과 같은 6. 그보다 깊은 목록은 6단계의 형제로 붙는다. */
const MAX_OUTLINE_LEVEL = 6;

/** 들여쓰기 폭(탭은 4칸으로 센다). */
function indentWidth(ws: string): number {
  let w = 0;
  for (const ch of ws) w += ch === '\t' ? 4 : 1;
  return w;
}

/** 굵은 라벨에서 표시용 제목을 낸다 — 라벨 끝의 쌍점은 제목이 아니다(`**핵심 개념:**`). 남는 것이 없으면 빈 문자열(노드가 아니다). */
function labelTitle(raw: string): string {
  return raw.replace(/[\s:：]+$/, '').trim();
}

/**
 * 헤딩 없는 요약의 굵은 소제목 구조를 읽는 LineReader 를 만든다(목록 깊이를 기억하므로 수집마다 새로 만든다).
 *
 * 로컬 소형 모델의 단일 패스 요약은 `##` 를 쓰지 않고 이렇게 적는다(실측 2026-12-01, 4개 모델 · 짧은 문서 표본):
 *
 *     **주요 내용**                      ← 구획: 굵은 글씨만 있는 줄            → 1단계
 *     - **속도 제한 (Rate Limiting)**:   ← 주제: 굵은 라벨로 시작하는 목록 항목  → 2단계
 *         - **한도**: 분당 120개[p.2].   ← 들여쓴 목록의 굵은 라벨              → 3단계 …
 *
 * 깊이는 들여쓴 칸 수가 아니라 "더 얕은 목록 항목이 몇 겹 있나" 로 센다 — 모델마다 2칸·4칸·탭이 섞인다.
 * 굵은 글씨로 시작하지 않는 항목(`- 일반 문장`)과 문장 안의 굵은 글씨는 노드가 아니다.
 */
function boldOutlineReader(): LineReader {
  const listIndents: number[] = [];
  return (line) => {
    if (!line.trim()) return null; // 빈 줄은 목록을 끊지 않는다
    const item = LIST_ITEM_RE.exec(line);
    if (!item) {
      const indent = indentWidth(/^[ \t]*/.exec(line)![0]);
      // 4칸 이상 들여쓴 일반 줄은 코드 블록이거나 목록 항목에 딸린 문단이다 — 어느 쪽도 구획이 아니다.
      if (indent > 3) return null;
      const bold = BOLD_ONLY_RE.exec(line.replace(freshCitationRe(), '').trim());
      const title = bold?.[1] ? labelTitle(bold[1]) : '';
      return title ? { level: 1, title } : null;
    }
    const width = indentWidth(item[1] ?? '');
    while (listIndents.length > 0 && listIndents[listIndents.length - 1]! >= width) listIndents.pop();
    const depth = listIndents.length;
    listIndents.push(width);
    const label = BOLD_LABEL_RE.exec(item[2] ?? '');
    const title = label?.[1] ? labelTitle(label[1]) : '';
    return title ? { level: Math.min(MAX_OUTLINE_LEVEL, 2 + depth), title } : null;
  };
}

/**
 * 코드펜스를 (선택적으로) 건너뛰며 구조 줄 수집. 어떤 줄이 구조 줄인지는 `read` 가 정한다.
 * respectFences=true 로 1차 수집하되 EOF 에서 펜스가 안 닫혔으면(danglingFence) 호출측이
 * respectFences=false 로 재수집한다(QA15 A/B-MED: 미닫힌 stray 펜스가 이후 모든 heading 을 삼켜
 * 마인드맵 구조가 통째로 붕괴하던 것 방지 — 네비게이션 보조용이라 CommonMark 보다 관용적으로 처리).
 */
function collectHeadings(lines: string[], respectFences: boolean, read: LineReader): { heads: RawHeading[]; danglingFence: boolean } {
  const heads: RawHeading[] = [];
  // QA28(B2-Low): 펜스 문자 종류·길이를 보지 않고 토글하면 ``` 블록 안의 `~~~` 줄에서 닫힌 것으로
  // 오판해 EOF 가 inFence=true 로 끝나고, dangling 폴백(펜스 무시 재수집)이 코드 내부 `#` 을 전부
  // 노드로 승격시킨다. math-normalize 와 같은 규칙(같은 문자·같은 길이 이상)으로 닫는다.
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    if (respectFences) {
      const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (m && m[1]!.startsWith(fence[0]!) && m[1]!.length >= fence.length) fence = null;
        continue;
      }
      if (m) { fence = m[1]!; continue; }
    }
    const h = read(line);
    if (h) heads.push({ level: h.level, title: h.title, line: i });
  }
  return { heads, danglingFence: fence !== null };
}

/** 구조 줄 수집 + 미닫힌 펜스가 남으면 펜스 무시로 재수집(구조 붕괴 방지). */
function collectOutline(lines: string[], makeReader: () => LineReader): RawHeading[] {
  const first = collectHeadings(lines, true, makeReader());
  return first.danglingFence ? collectHeadings(lines, false, makeReader()).heads : first.heads;
}

/**
 * 요약 마크다운을 heading 계층 트리로 변환.
 * - ATX heading(`#`~`######`)을 읽는다. 닫힌 코드펜스 안의 `#` 은 무시(미닫힌 펜스는 위 참조).
 * - 레벨 점프(예: `#` 다음 바로 `###`)는 스택으로 그대로 수용(가장 가까운 상위에 부착).
 * - heading 이 **없거나 하나뿐일 때만** 굵은 소제목 구조를 읽는다(boldOutlineReader):
 *     · 없으면 문서 전체에서 읽어 그것이 트리가 된다.
 *     · 하나뿐이면(맨 위의 제목 하나, 또는 긴 문서에서 앱이 넣는 `## 📋 통합 요약`) 그 heading **뒤쪽**에서 읽어
 *       heading 의 하위로 붙인다. 앞쪽은 읽지 않는다 — 긴 문서에서 그 앞은 파트별 요약이라 노드가 수백 개가 된다.
 *   둘 이상이면 heading 만 읽는다 — 헤딩으로 구조를 잡은 요약의 트리는 종전 그대로다.
 * - 구조가 전혀 없으면 [] (호출측이 빈 상태 안내를 렌더).
 */
export function parseSummaryToTree(markdown: string): SummaryTreeNode[] {
  if (!markdown) return [];
  // 여러 쪽 인용(`[p.2, p.27]`)을 먼저 단일 토큰으로 푼다 — 아래는 CITATION_REGEX 를 직접 쓰므로
  // 안 풀면 `p.2,` 가 문서명으로 읽힌다. 개행을 만들지 않는 치환이라 줄 번호는 그대로다.
  const lines = expandMultiPageCitations(markdown).split('\n');

  // 1) 구조 줄 수집 — heading 이 둘 이상이면 heading 만, 아니면 굵은 소제목 구조까지(위 주석).
  const atx = collectOutline(lines, () => readAtxHeading);
  let heads = atx;
  if (atx.length <= 1) {
    const only = atx[0];
    const bold = collectOutline(lines, boldOutlineReader);
    heads = only
      ? [only, ...bold.filter((b) => b.line > only.line).map((b) => ({ ...b, level: only.level + b.level }))]
      : bold;
  }
  if (heads.length === 0) return [];

  // 2) heading 별 섹션(자기 줄 ~ 다음 heading 직전)에서 첫 인용 추출.
  const flat: SummaryTreeNode[] = heads.map((h, idx) => {
    const next = heads[idx + 1];
    const end = next ? next.line : lines.length;
    const section = lines.slice(h.line, end).join('\n');
    const cite = firstCitationIn(section);
    return {
      id: `mm-${idx}`,
      level: h.level,
      title: cleanTitle(h.title),
      page: cite ? cite.page : null,
      docName: cite ? cite.doc : null,
      children: [],
    };
  });

  // 3) 레벨 기반 스택으로 계층 구성.
  const roots: SummaryTreeNode[] = [];
  const stack: SummaryTreeNode[] = [];
  for (const node of flat) {
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top && top.level < node.level) break;
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}
