// 요약 마인드맵 — 요약 마크다운의 heading 계층(# ## ###…)을 트리로 파싱하는 순수 함수.
// heading 이 하나도 없는 요약은 굵은 소제목 구조(굵은 글씨만 있는 줄 · 굵은 라벨로 시작하는 목록 항목)를 대신 읽고,
// 굵은 글씨조차 없으면 꾸밈 없는 구획 이름(`Key concepts:`)과 라벨(`- Term: …`)을 읽는다.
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

/** 한 목록(같은 깊이로 이어진 항목들)의 집계 — 꾸밈 없는 라벨의 형제 과반 규칙에 쓴다. */
interface ListTally { items: number; labelled: number; }

/** 구조 줄(노드가 될 줄) 하나. 헤딩이면 level · title 뿐이고, 헤딩 없는 요약의 구조 줄에는 역할과 꾸밈이 붙는다. */
interface OutlineLine {
  level: number;
  title: string;
  /** 구획(목록 밖의 줄)인가 라벨(목록 항목의 머리)인가. 헤딩에는 없다. */
  role?: 'section' | 'label';
  /** 굵게 꾸미지 않은 줄. 굵은 것이 있으면 물러난다(dropPlainBesideBold). */
  plain?: true;
  /** 본문이 딸린 꾸밈 없는 라벨에만: 그 항목이 든 목록의 집계. 수집이 끝난 뒤에 읽는다(끝나야 수가 찬다). */
  siblings?: ListTally;
}

interface RawHeading extends OutlineLine { line: number; }

/** 한 줄을 구조 줄로 읽는다. 아니면 null. 문서 처음부터 순서대로 한 줄씩 불린다(뒤따르는 줄을 봐야 하는 판정을 위해 전체도 받는다). */
type LineReader = (line: string, index: number, lines: string[]) => OutlineLine | null;

/** 정규식 `\s` 에 드는 한 글자. */
function isSpace(ch: string): boolean {
  return /\s/.test(ch);
}

/** 정규식 `.` 이 받지 않는 줄 끝 글자 — 줄은 `\n` 으로 이미 나눴으므로 나머지 셋. */
function isLineBreak(ch: string): boolean {
  return ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

/**
 * ATX heading(`#`~`######`) 한 줄.
 * 닫는 `#` 시퀀스(예: `## 제목 ##`)도 허용, 제목만 캡처.
 * QA18(A-LOW): 선행 공백 0~3칸 허용 — CommonMark 이 3칸까지 heading 으로 인정하므로,
 * 불허하면 텍스트뷰엔 제목으로 렌더되는 줄이 마인드맵에서만 노드로 누락되고 그 본문이
 * 앞 노드 섹션에 흡수돼 페이지 배지까지 어긋난다(4칸 이상은 코드블록이라 계속 제외).
 *
 * QA36: 종전에는 정규식 `/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/` 였다. 게으른 제목이 한 글자 늘 때마다 꼬리
 * `\s*#*\s*$` 가 남은 공백을 두 겹으로 되짚어, 제목 안의 공백 한 덩어리에 **삼차** 시간이었다(4천 칸에 9초).
 * 판정은 그대로 두고 앞뒤에서 한 번씩 걷는다 — summary-tree.test 가 짧은 줄 전부를 종전 정규식과 대 본다.
 */
const readAtxHeading: LineReader = (line) => {
  let pos = 0;
  while (pos < line.length && line[pos] === ' ') pos++;
  if (pos > 3) return null;
  const hashes = pos;
  while (pos < line.length && line[pos] === '#') pos++;
  const level = pos - hashes;
  if (level < 1 || level > 6) return null;
  let start = pos; // 제목의 시작 — `#` 뒤의 공백(적어도 한 칸)을 건넌 자리
  while (start < line.length && isSpace(line[start]!)) start++;
  if (start === pos) return null;
  if (start < line.length) {
    // 닫는 꼬리(공백 · `#` · 공백)가 시작하는 자리를 뒤에서부터 찾는다. 제목은 그 앞까지, 적어도 한 글자.
    let tail = line.length;
    while (tail > pos && isSpace(line[tail - 1]!)) tail--;
    while (tail > pos && line[tail - 1] === '#') tail--;
    while (tail > pos && isSpace(line[tail - 1]!)) tail--;
    const end = Math.max(start + 1, tail);
    for (let i = start; i < end; i++) if (isLineBreak(line[i]!)) return null;
    return { level, title: line.slice(start, end) };
  }
  // `#` 뒤가 공백뿐 — 종전 정규식은 첫 공백을 구분자로 남기고 줄 끝 글자가 아닌 마지막 공백 하나를 제목으로 삼았다.
  for (let i = line.length - 1; i > pos; i--) if (!isLineBreak(line[i]!)) return { level, title: line[i]! };
  return null;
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

/**
 * 굵은 라벨에서 표시용 제목을 낸다 — 라벨 끝의 쌍점은 제목이 아니다(`**핵심 개념:**`). 남는 것이 없으면 빈 문자열(노드가 아니다).
 * QA36: 꼬리는 뒤에서부터 걸어 뗀다. 종전 `/[\s:：]+$/` 는 공백 자리마다 공백 덩어리를 끝까지 훑어 이차였다
 * (8만 칸 한 줄에 3.8초). v1.13.2 부터는 목록 밖의 모든 줄이 이것을 거친다.
 */
function labelTitle(raw: string): string {
  let end = raw.length;
  while (end > 0 && (isSpace(raw[end - 1]!) || raw[end - 1] === ':' || raw[end - 1] === '：')) end--;
  return raw.slice(0, end).trim();
}

/**
 * 꾸밈 없는 제목의 길이 상한. 표본(2026-12-01, 꾸밈 없는 줄을 읽게 된 요약 13건)에서 상한 없이 읽은 제목 175개 중
 * 172개가 이 안이었고(가장 긴 것 54자), 넘는 3개(66 · 70 · 70자)는 모두 제목이 아니라 문장 조각이었다.
 */
const MAX_PLAIN_TITLE = 60;
/** 문장으로 끝나는 줄 — 쌍점 없는 구획 이름 후보에서 뺀다. */
const SENTENCE_END_RE = /[.!?。！？…]["'”’)\]]?$/;

/** 꾸밈 없는 제목이 될 수 있는가: 길이 상한 안 · 글자나 숫자가 있음 · 굵은 표시가 섞이지 않음(섞인 줄은 굵은 규칙만 판정한다). */
function isPlainTitle(title: string): boolean {
  return title.length <= MAX_PLAIN_TITLE && !title.includes('**') && /[\p{L}\p{N}]/u.test(title);
}

/** `index` 줄 다음의 첫 비어 있지 않은 줄이 목록 항목인가. */
function listFollows(lines: string[], index: number): boolean {
  for (let i = index + 1; i < lines.length; i++) {
    const next = lines[i]!;
    if (next.trim()) return LIST_ITEM_RE.test(next);
  }
  return false;
}

/**
 * `index` 줄이 문단의 첫 줄이고, 바로 다음 줄이 제목일 수 없을 만큼 긴 본문인가 — 목록 없이 줄글로 쓴 구획
 * (`Main content` 바로 아래에 문단이 붙은 꼴, gemma4:e2b 영어 표본 12건 중 1건).
 * 다음 줄이 길어야 한다는 조건이 줄바꿈한 줄글(짧은 줄끼리 이어진 문단)의 첫 줄을 걸러낸다.
 */
function headsLongParagraph(lines: string[], index: number): boolean {
  const prev = index > 0 ? lines[index - 1]! : '';
  const next = lines[index + 1] ?? '';
  return !prev.trim() && next.trim().length > MAX_PLAIN_TITLE;
}

/**
 * 꾸밈 없는 구획 이름(`Key concepts:` · 쌍점 없는 `Key concepts`). `text` 는 인용을 지우고 앞뒤 공백을 뗀 줄이다.
 * 이름다운 줄(짧고 문장으로 끝나지 않는 줄)이라도 그 아래에 구획의 몸이 있어야 한다 — 바로 뒤의 목록, 또는 바로 붙은 긴 문단.
 * 그래야 머리말(`Here is the summary:`)이나 한 문장만 뒤따르는 `Formulas:` 가 걸러진다. 구획이 아니면 빈 문자열.
 */
function plainSectionTitle(text: string, index: number, lines: string[]): string {
  if (/^[|>]/.test(text)) return ''; // 표의 행 · 인용문
  // 대괄호로 감싼 줄 — 앱이 요약 끝에 붙이는 표식(`[알림 — …]` · `[... 이하 생략 — …]`)이다. 표식은 줄마다 이어져,
  // 짧은 표식 아래에 긴 표식이 오면 "긴 문단의 머리" 로 읽혀 구획이 됐다(QA36).
  if (text.startsWith('[') && text.endsWith(']')) return '';
  // 길이 상한을 먼저 본다 — 목록 밖의 줄은 대부분 문단이라 여기서 끝난다(QA36).
  const title = labelTitle(text);
  if (!isPlainTitle(title)) return '';
  const named = /[:：]$/.test(text);
  if (!named && SENTENCE_END_RE.test(text)) return '';
  return listFollows(lines, index) || headsLongParagraph(lines, index) ? title : '';
}

/**
 * 목록 항목 본문 머리의 꾸밈 없는 라벨(`Active member: …`). 첫 쌍점 앞이 라벨이다.
 * 반각 쌍점은 뒤가 공백이거나 줄 끝이어야 한다 — `10:30` · `https://…` 는 라벨이 아니다. 전각 쌍점은 붙여 쓰므로 그대로 받는다.
 * `bare` 는 쌍점 뒤에 본문이 없다는 뜻이다(아래 들여쓴 항목들의 상위).
 */
function plainLabel(body: string): { title: string; bare: boolean } | null {
  const text = body.replace(freshCitationRe(), '');
  const at = labelColonAt(text);
  if (at < 0) return null;
  const rest = text.slice(at + 1);
  if (text[at] === ':' && rest !== '' && !/^\s/.test(rest)) return null;
  const title = text.slice(0, at).trim();
  // 라틴 글자 하나(`Q: …` · `A: …` · `x: …`)는 주제 이름이 아니다(QA36). 한글 · 한자 한 글자 용어(`열` · `일`)는 이름이다.
  if (/^[A-Za-z]$/.test(title)) return null;
  return isPlainTitle(title) ? { title, bare: rest.trim() === '' } : null;
}

/**
 * 라벨을 끊는 첫 쌍점의 자리. 없으면 -1.
 * 인라인 코드(`` `timeout: 30s` ``) 안의 쌍점은 건너뛴다 — 종전에는 그 쌍점에서 끊어 백틱 하나가 남은 제목이 됐다(QA36).
 * 짝이 없는 백틱은 코드의 시작이 아니다. 짝이 없으면 그 뒤에 백틱이 더 없으므로 다시 찾지 않는다(선형).
 */
function labelColonAt(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > 0) { i = close; continue; }
    }
    if (ch === ':' || ch === '：') return i;
  }
  return -1;
}

/**
 * 헤딩 없는 요약의 소제목 구조를 읽는 LineReader 를 만든다(목록 깊이를 기억하므로 수집마다 새로 만든다).
 *
 * 로컬 소형 모델의 단일 패스 요약은 `##` 를 쓰지 않고 이렇게 적는다(실측 2026-12-01, 4개 모델 · 짧은 문서 표본):
 *
 *     **주요 내용**                      ← 구획: 굵은 글씨만 있는 줄            → 1단계
 *     - **속도 제한 (Rate Limiting)**:   ← 주제: 굵은 라벨로 시작하는 목록 항목  → 2단계
 *         - **한도**: 분당 120개[p.2].   ← 들여쓴 목록의 굵은 라벨              → 3단계 …
 *
 * gemma4:e2b 의 영어 요약은 같은 뼈대를 굵은 글씨 없이 적는다(실측 2026-12-01, 실앱 파이프라인 12건: 굵은 구조만 읽으면
 * 7건이 노드 0 · 긴 문서 2건은 앱이 넣은 제목 하나 · 3건은 구획 이름이 빠진 라벨 7개):
 *
 *     Key concepts:                      ← 구획: 바로 뒤에 목록이 오는 짧은 줄(통합 요약에서는 쌍점도 없다)
 *     *   Active member: A member …      ← 주제: 쌍점으로 끊은 목록 항목의 앞부분
 *
 * 둘 다 읽어 꾸밈 없는 줄에는 `plain` 을 달아 둔다 — 무엇을 남길지는 dropPlainBesideBold 가 정한다.
 * 깊이는 들여쓴 칸 수가 아니라 "더 얕은 목록 항목이 몇 겹 있나" 로 센다 — 모델마다 2칸·4칸·탭이 섞인다.
 * 라벨 없이 시작하는 항목(`- 일반 문장`)과 문장 안의 굵은 글씨는 노드가 아니다.
 */
function outlineReader(): LineReader {
  /** 지금 열려 있는 목록들(얕은 것부터). era 는 그 집계가 시작된 시점이다. */
  const open: { width: number; tally: ListTally; era: number }[] = [];
  /** 목록 밖의 줄을 만날 때마다 오른다 — 그 줄 앞뒤의 항목은 깊이가 같아도 한 목록이 아니다. */
  let era = 0;
  return (line, index, lines) => {
    if (!line.trim()) return null; // 빈 줄은 목록을 끊지 않는다
    const item = LIST_ITEM_RE.exec(line);
    if (!item) {
      const indent = indentWidth(/^[ \t]*/.exec(line)![0]);
      // 4칸 이상 들여쓴 일반 줄은 코드 블록이거나 목록 항목에 딸린 문단이다 — 어느 쪽도 구획이 아니다.
      if (indent > 3) return null;
      era++;
      const text = line.replace(freshCitationRe(), '').trim();
      const bold = BOLD_ONLY_RE.exec(text);
      const boldTitle = bold?.[1] ? labelTitle(bold[1]) : '';
      if (boldTitle) return { level: 1, title: boldTitle, role: 'section' };
      const plainTitle = plainSectionTitle(text, index, lines);
      return plainTitle ? { level: 1, title: plainTitle, role: 'section', plain: true } : null;
    }
    const width = indentWidth(item[1] ?? '');
    while (open.length > 0 && open[open.length - 1]!.width > width) open.pop();
    let list = open[open.length - 1];
    if (!list || list.width < width) {
      list = { width, tally: { items: 0, labelled: 0 }, era };
      open.push(list);
    } else if (list.era !== era) {
      list.tally = { items: 0, labelled: 0 };
      list.era = era;
    }
    const level = Math.min(MAX_OUTLINE_LEVEL, 1 + open.length);
    const tally = list.tally;
    tally.items++;
    const body = item[2] ?? '';
    const bold = BOLD_LABEL_RE.exec(body);
    const boldTitle = bold?.[1] ? labelTitle(bold[1]) : '';
    if (boldTitle) {
      tally.labelled++;
      return { level, title: boldTitle, role: 'label' };
    }
    const plain = plainLabel(body);
    if (!plain) return null;
    tally.labelled++;
    return plain.bare
      ? { level, title: plain.title, role: 'label', plain: true }
      : { level, title: plain.title, role: 'label', plain: true, siblings: tally };
  };
}

/**
 * 꾸밈 없는 구조 줄은 굵은 것이 없을 때만 남긴다 — 굵은 글씨로 구조를 잡은 요약의 트리는 종전 그대로다.
 *  - 구획 이름: 굵은 구획 줄이 하나도 없을 때. (굵은 라벨만 있고 구획 이름은 맨 글씨인 요약이 있다 — 그 이름은 읽는다.)
 *  - 라벨: 굵은 구획도 굵은 라벨도 없을 때. 굵은 글씨를 쓰는 요약에서 굵지 않은 `이름: 본문` 항목은 주제가 아니라 본문이다.
 *    본문이 딸린 라벨은 같은 목록 항목의 절반 이상이 라벨일 때만 — 평문 항목들 사이에 쌍점이 든 문장 하나는 주제가 아니다.
 */
function dropPlainBesideBold(outline: RawHeading[]): RawHeading[] {
  const hasBold = (role: 'section' | 'label'): boolean => outline.some((h) => h.role === role && !h.plain);
  const boldSection = hasBold('section');
  const anyBold = boldSection || hasBold('label');
  return outline.filter((h) => {
    if (!h.plain) return true;
    if (h.role === 'section') return !boldSection;
    if (anyBold) return false;
    return !h.siblings || h.siblings.labelled * 2 >= h.siblings.items;
  });
}

/**
 * 굵은 라벨 목록 바로 위의 머리말(`다음은 문서의 핵심 내용입니다:` · `Here are the key points:`)을 버린다(QA36).
 * 굵은 구획이 없으면 꾸밈 없는 구획 이름을 읽게 된 뒤(v1.13.2), 이 머리말이 굵은 라벨들을 전부 거느린 유일한 루트가 됐다
 * (v1.13.1 은 라벨들이 루트였다). 대화체 제거(use-summarize)를 통과하는 머리말이 여럿이다.
 *
 * 꾸밈 없는 구획이 **하나뿐**이고, 읽는 범위(`from` 부터)의 첫 비어 있지 않은 줄이며, 굵은 라벨이 있을 때만 머리말로 본다.
 *  - 하나뿐: 구획이 둘 이상이면 첫 줄도 나란한 구획 이름이다(`Key concepts:` · `Main content:`).
 *  - 굵은 라벨: 라벨까지 꾸밈 없는 요약(영어 `Key concepts:` · `Term: …`)에서는 첫 줄도 구획 이름이다 — 그 트리는 그대로다.
 * 버려도 잃는 것은 노드 하나다 — 그 아래 라벨들이 한 단계 올라와 v1.13.1 의 모양이 된다.
 */
function dropPreamble(outline: RawHeading[], lines: string[], from: number): RawHeading[] {
  const sections = outline.filter((h) => h.role === 'section');
  const first = sections[0];
  if (sections.length !== 1 || !first?.plain) return outline;
  if (!outline.some((h) => h.role === 'label' && !h.plain)) return outline;
  for (let i = from; i < first.line; i++) if (lines[i]!.trim()) return outline;
  return outline.filter((h) => h !== first);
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
  // QA36: 들여쓰기는 묻지 않는다 — 목록 항목 안의 펜스는 항목 본문만큼(`*   ` 아래면 4칸) 들여 쓴다. 3칸까지만 보면
  // 그 펜스 속 YAML 의 `- name: Checkout` 이 라벨이 됐다. 4칸 들여 쓴 줄은 어차피 헤딩도 구획도 아니다.
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    if (respectFences) {
      const m = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (m && m[1]!.startsWith(fence[0]!) && m[1]!.length >= fence.length) fence = null;
        continue;
      }
      if (m) { fence = m[1]!; continue; }
    }
    const h = read(line, i, lines);
    if (h) heads.push({ ...h, line: i });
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
 * - heading 이 **없거나 하나뿐일 때만** 소제목 구조를 읽는다(outlineReader):
 *     · 없으면 문서 전체에서 읽어 그것이 트리가 된다.
 *     · 하나뿐이면(맨 위의 제목 하나, 또는 긴 문서에서 앱이 넣는 `## 📋 통합 요약`) 그 heading **뒤쪽**에서 읽어
 *       heading 의 하위로 붙인다. 앞쪽은 읽지 않는다 — 긴 문서에서 그 앞은 파트별 요약이라 노드가 수백 개가 된다.
 *   둘 이상이면 heading 만 읽는다 — 헤딩으로 구조를 잡은 요약의 트리는 종전 그대로다.
 * - 소제목 구조는 굵은 글씨(굵은 줄 · 굵은 라벨)가 먼저이고, 굵은 것이 없는 자리에서만 꾸밈 없는 구획 이름과
 *   라벨을 읽는다(dropPlainBesideBold).
 * - 구조가 전혀 없으면 [] (호출측이 빈 상태 안내를 렌더).
 */
export function parseSummaryToTree(markdown: string): SummaryTreeNode[] {
  if (!markdown) return [];
  // 여러 쪽 인용(`[p.2, p.27]`)을 먼저 단일 토큰으로 푼다 — 아래는 CITATION_REGEX 를 직접 쓰므로
  // 안 풀면 `p.2,` 가 문서명으로 읽힌다. 개행을 만들지 않는 치환이라 줄 번호는 그대로다.
  const lines = expandMultiPageCitations(markdown).split('\n');

  // 1) 구조 줄 수집 — heading 이 둘 이상이면 heading 만, 아니면 소제목 구조까지(위 주석).
  const atx = collectOutline(lines, () => readAtxHeading);
  let heads = atx;
  if (atx.length <= 1) {
    const only = atx[0];
    const read = collectOutline(lines, outlineReader);
    // 굵은 것이 있는지는 실제로 읽는 범위(제목 하나의 뒤쪽)에서만 따진다 — 앞쪽 파트별 요약의 꾸밈은 상관없다.
    const from = only ? only.line + 1 : 0;
    const outline = dropPreamble(dropPlainBesideBold(read.filter((b) => b.line >= from)), lines, from);
    heads = only ? [only, ...outline.map((b) => ({ ...b, level: only.level + b.level }))] : outline;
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
