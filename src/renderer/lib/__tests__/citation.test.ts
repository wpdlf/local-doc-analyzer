import { describe, it, expect, beforeEach } from 'vitest';
import { parseCitations, formatPromptPageLabel, formatUnitLabel, formatUnitCount, clampCitationPage, CITATION_REGEX, normalizeCitationPlacement, stripCitations, sanitizeDocLabelName, qualifyBareCitations, stripTrailingPartialCitation, stripBareCitations, formatUnitName, formatUnitRange, expandMultiPageCitations } from '../citation';
import { useAppStore } from '../store';

describe('parseCitations', () => {
  it('단일 인용을 3 세그먼트로 분리한다', () => {
    const segments = parseCitations('text [p.12] tail');
    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({ type: 'text', content: 'text ' });
    expect(segments[1]).toMatchObject({ type: 'citation', page: 12, raw: '[p.12]' });
    expect(segments[2]).toMatchObject({ type: 'text', content: ' tail' });
  });

  it('다중 인용을 올바른 순서로 파싱한다', () => {
    const segments = parseCitations('a [p.1] b [p.2] c');
    const citations = segments.filter((s) => s.type === 'citation');
    expect(citations).toHaveLength(2);
    expect(citations.map((c) => c.page)).toEqual([1, 2]);
  });

  it('p. 과 숫자 사이 공백을 허용한다', () => {
    const segments = parseCitations('[p. 12]');
    const citation = segments.find((s) => s.type === 'citation');
    expect(citation?.page).toBe(12);
  });

  it('대소문자 무시', () => {
    const segments = parseCitations('[P.5]');
    const citation = segments.find((s) => s.type === 'citation');
    expect(citation?.page).toBe(5);
  });

  it('인용이 없으면 단일 text 세그먼트 반환 (legacy 호환)', () => {
    const segments = parseCitations('plain text without citation');
    expect(segments).toHaveLength(1);
    expect(segments[0]).toEqual({ type: 'text', content: 'plain text without citation' });
  });

  it('빈 문자열은 빈 배열', () => {
    expect(parseCitations('')).toEqual([]);
  });

  it('잘못된 포맷 [p.abc] 는 text 로 취급', () => {
    const segments = parseCitations('[p.abc]');
    expect(segments.filter((s) => s.type === 'citation')).toHaveLength(0);
  });

  it('0 페이지는 invalid citation → text 로 보존', () => {
    const segments = parseCitations('[p.0]');
    // 정규식은 매칭하지만 page < 1 이므로 citation 이 아닌 text 로 보존
    expect(segments.filter((s) => s.type === 'citation')).toHaveLength(0);
    expect(segments[0]?.content).toBe('[p.0]');
  });

  it('연속 인용 [p.1][p.2] 도 각각 파싱', () => {
    const segments = parseCitations('[p.1][p.2]');
    const citations = segments.filter((s) => s.type === 'citation');
    expect(citations.map((c) => c.page)).toEqual([1, 2]);
  });

  it('문장 끝 인용 + 마침표', () => {
    const segments = parseCitations('결론[p.12].');
    expect(segments).toHaveLength(3);
    expect(segments[1]).toMatchObject({ type: 'citation', page: 12 });
    expect(segments[2]).toMatchObject({ type: 'text', content: '.' });
  });

  it('CITATION_REGEX 의 g flag 상태 오염이 발생하지 않음 (반복 호출 안전)', () => {
    // 같은 정규식 인스턴스를 여러 번 호출해도 동일 결과가 나와야 함
    const text = 'a [p.1] b [p.2]';
    const first = parseCitations(text);
    const second = parseCitations(text);
    const third = parseCitations(text);
    expect(first).toEqual(second);
    expect(second).toEqual(third);
  });

  // 레거시 quote 포맷 호환 — DR-03 하이라이트 기능은 제거됐지만 LLM 이 여전히
  // `[p.N|quote]` 를 생성할 수 있어 정규식이 이를 인식하되 quote 는 무시해야 함.
  it('quote 포함 형식 [p.12|원문] 도 page 만 추출 (quote 는 drop)', () => {
    const segments = parseCitations('결론[p.12|메모리 누수]');
    const citation = segments.find((s) => s.type === 'citation');
    expect(citation?.page).toBe(12);
    // quote 필드 자체가 interface 에서 제거됨
    expect((citation as { quote?: string }).quote).toBeUndefined();
  });

  it('quote 포함 + 연속 인용도 정상 파싱', () => {
    const segments = parseCitations('사실1[p.1|first] 사실2[p.2|second]');
    const citations = segments.filter((s) => s.type === 'citation');
    expect(citations).toHaveLength(2);
    expect(citations.map((c) => c.page)).toEqual([1, 2]);
  });
});

describe('normalizeCitationPlacement', () => {
  it('괄호로 감싸진 인용 `([p.5])` → `[p.5]`', () => {
    expect(normalizeCitationPlacement('문장 ([p.5]).')).toBe('문장 [p.5].');
  });

  it('괄호 내부 공백 허용 `( [p.5] )`', () => {
    expect(normalizeCitationPlacement('문장 ( [p.5] ).')).toBe('문장 [p.5].');
  });

  it('quote 포함 인용도 괄호 해제 `([p.5|quote])`', () => {
    expect(normalizeCitationPlacement('문장 ([p.5|원문 조각]).')).toBe('문장 [p.5|원문 조각].');
  });

  it('여러 괄호 인용 동시 해제', () => {
    const input = '사실 A ([p.1]). 사실 B ([p.2]).';
    expect(normalizeCitationPlacement(input)).toBe('사실 A [p.1]. 사실 B [p.2].');
  });

  it('독립 라인 `- [p.44]` 를 이전 문장 끝에 부착', () => {
    const input = '핵심 결론은 다음과 같다.\n- [p.44]';
    const out = normalizeCitationPlacement(input);
    expect(out).toContain('[p.44]');
    // 더 이상 독립 bullet 라인이 없어야 함
    expect(out).not.toMatch(/^-\s*\[p\.44\]/m);
  });

  it('독립 라인의 여러 인용 모두 이전 라인에 부착', () => {
    const input = '결론은 중요하다.\n- [p.10]\n- [p.11]';
    const out = normalizeCitationPlacement(input);
    expect(out).toContain('[p.10]');
    expect(out).toContain('[p.11]');
    expect(out.split('\n').filter((l) => /^-\s*\[p\./.test(l))).toHaveLength(0);
  });

  it('bullet 없는 단독 `[p.5]` 라인도 부착', () => {
    const input = '핵심 사실\n[p.5]';
    const out = normalizeCitationPlacement(input);
    expect(out).toBe('핵심 사실[p.5]');
  });

  it('이전 문장 끝 마침표 앞에 삽입', () => {
    const input = '결론이다.\n- [p.5]';
    const out = normalizeCitationPlacement(input);
    expect(out).toBe('결론이다[p.5].');
  });

  it('정상 인용은 건드리지 않음', () => {
    const input = '메모리 누수[p.12]. 해결책은 pipe[p.13].';
    expect(normalizeCitationPlacement(input)).toBe(input);
  });

  it('빈/공백 입력', () => {
    expect(normalizeCitationPlacement('')).toBe('');
    expect(normalizeCitationPlacement('   ')).toBe('   ');
  });

  it('일반 괄호 표현은 건드리지 않음', () => {
    const input = '함수 (foo) 는 인자를 받는다[p.3].';
    expect(normalizeCitationPlacement(input)).toBe(input);
  });

  // v0.18.5 B6 regression — 첫 줄이 단독 citation 일 때 drop 되던 데이터 손실 가드
  it('첫 줄이 단독 인용이면 dropped 되지 않고 보존된다', () => {
    const input = '[p.5]\n핵심 사실 본문';
    const out = normalizeCitationPlacement(input);
    // 인용이 살아있어야 함 (이전: continue 로 drop)
    expect(out).toContain('[p.5]');
  });

  it('연속된 단독 인용 라인 + 본문 → 인용 모두 보존', () => {
    const input = '[p.5]\n[p.6]\n본문 시작';
    const out = normalizeCitationPlacement(input);
    expect(out).toContain('[p.5]');
    expect(out).toContain('[p.6]');
  });

  it('단독 인용으로만 이루어진 답변 (비정상 LLM 응답) 도 인용 정보 보존', () => {
    const input = '[p.7]';
    const out = normalizeCitationPlacement(input);
    expect(out).toContain('[p.7]');
  });
});


describe('formatPromptPageLabel', () => {
  it('단일 페이지', () => {
    expect(formatPromptPageLabel(5)).toBe('[p.5]');
    expect(formatPromptPageLabel(1)).toBe('[p.1]');
  });

  it('page 없거나 1 미만이면 빈 문자열', () => {
    expect(formatPromptPageLabel(undefined)).toBe('');
    expect(formatPromptPageLabel(0)).toBe('');
    expect(formatPromptPageLabel(-3)).toBe('');
  });

  it('소수 페이지는 floor 처리', () => {
    expect(formatPromptPageLabel(5.9)).toBe('[p.5]');
  });

  // R35 회귀 가드: formatPromptPageLabel 은 멀티페이지 청크라도 절대 범위 라벨 `[p.N-M]` 을
  // 방출하지 않아야 한다. 범위 라벨은 CITATION_REGEX 가 인식하지 못해 인용이 소실되며,
  // 이것이 citation 매치율 88.8% 미달의 1차 원인이었다. 단일 라벨만 생산하므로,
  // 그 출력은 항상 CITATION_REGEX 로 다시 파싱 가능해야 한다(생산-소비 포맷 정합성).
  it('범위 라벨을 방출하지 않으며, 출력은 CITATION_REGEX 로 재파싱 가능하다', () => {
    const label = formatPromptPageLabel(7);
    expect(label).not.toMatch(/-/);
    const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
    const matches = Array.from(label.matchAll(re));
    expect(matches).toHaveLength(1);
    expect(matches[0]?.groups?.page).toBe('7');
  });
});

describe('clampCitationPage', () => {
  it('유효 범위 내 페이지 반환', () => {
    expect(clampCitationPage(2, 5)).toBe(2);
    expect(clampCitationPage(1, 5)).toBe(1);
    expect(clampCitationPage(5, 5)).toBe(5);
  });

  it('범위 초과는 null', () => {
    expect(clampCitationPage(6, 5)).toBeNull();
    expect(clampCitationPage(100, 5)).toBeNull();
  });

  it('0 또는 음수는 null', () => {
    expect(clampCitationPage(0, 5)).toBeNull();
    expect(clampCitationPage(-1, 5)).toBeNull();
  });

  it('non-finite 는 null', () => {
    expect(clampCitationPage(NaN, 5)).toBeNull();
    expect(clampCitationPage(Infinity, 5)).toBeNull();
    expect(clampCitationPage(5, NaN)).toBeNull();
  });

  it('소수점은 floor 처리', () => {
    expect(clampCitationPage(3.7, 5)).toBe(3);
  });
});

describe('CITATION_REGEX', () => {
  it('g flag 포함', () => {
    expect(CITATION_REGEX.flags).toContain('g');
  });

  it('i flag 포함 (대소문자 무시)', () => {
    expect(CITATION_REGEX.flags).toContain('i');
  });
});

// multi-doc Phase 2: 교차 문서 인용 `[문서명 p.N]` 파싱 (후방 호환 — `[p.N]` 은 docName 없음)
describe('parseCitations — 교차 문서 인용 (multi-doc Phase 2)', () => {
  it('단일 문서 인용 [p.N] 은 docName 없음 (후방 호환)', () => {
    const segs = parseCitations('결론 [p.12].');
    const cite = segs.find((s) => s.type === 'citation');
    expect(cite).toMatchObject({ page: 12 });
    expect(cite?.docName).toBeUndefined();
  });

  it('[문서명 p.N] 은 docName + page 파싱', () => {
    const segs = parseCitations('교차 근거 [Beta.pdf p.5] 입니다.');
    const cite = segs.find((s) => s.type === 'citation');
    expect(cite).toMatchObject({ page: 5, docName: 'Beta.pdf' });
  });

  it('공백 포함 한글 문서명도 파싱', () => {
    const segs = parseCitations('[Section 0 소개.pdf p.49] 참고');
    const cite = segs.find((s) => s.type === 'citation');
    expect(cite).toMatchObject({ page: 49, docName: 'Section 0 소개.pdf' });
  });

  it('[p. 5] (p 뒤 공백) 은 docName 으로 오인하지 않음', () => {
    const segs = parseCitations('본문 [p. 5] 끝');
    const cite = segs.find((s) => s.type === 'citation');
    expect(cite).toMatchObject({ page: 5 });
    expect(cite?.docName).toBeUndefined();
  });

  it('stripCitations 는 교차 문서 인용도 제거', () => {
    expect(stripCitations('본문 [Beta.pdf p.5] 끝')).toBe('본문  끝');
  });
});

// v0.18.22 C-L1: single source 통합. `use-qa.splitIntoSentences` 가 인라인 정규식 대신
// 본 헬퍼를 사용 — strip 동작이 CITATION_REGEX 정의와 1:1 매칭됨을 확인.
describe('stripCitations (C-L1)', () => {
  it('단일 [p.N] 인용 제거', () => {
    expect(stripCitations('본문 끝에 [p.5] 인용')).toBe('본문 끝에  인용');
  });

  it('연속 인용 클러스터 모두 제거 (R35 single-label 이후 패턴)', () => {
    expect(stripCitations('본문. [p.5] [p.6] [p.7]')).toBe('본문.   ');
  });

  it('파이프 quote 형태 [p.N|quote] 도 제거', () => {
    expect(stripCitations('A [p.3|some quote] B')).toBe('A  B');
  });

  it('대소문자 무시 — [P.5] 도 제거 (i flag 정합)', () => {
    expect(stripCitations('X [P.5] Y [p.6] Z')).toBe('X  Y  Z');
  });

  it('인용이 없는 텍스트는 그대로 반환', () => {
    expect(stripCitations('plain text no citations')).toBe('plain text no citations');
  });

  it('빈 문자열은 빈 문자열', () => {
    expect(stripCitations('')).toBe('');
  });

  it('인용만 있는 텍스트는 공백만 남는다 (호출자가 trim 처리)', () => {
    expect(stripCitations('[p.1][p.2][p.3]').replace(/\s+/g, '')).toBe('');
  });

  // C-L1 핵심: 매 호출마다 fresh RegExp 생성으로 lastIndex 누적 방지
  it('연속 호출 시 stateful lastIndex 누적 없이 안정적', () => {
    const input = '[p.1] middle [p.2]';
    expect(stripCitations(input)).toBe(' middle ');
    expect(stripCitations(input)).toBe(' middle '); // 두 번째 호출도 동일
    expect(stripCitations(input)).toBe(' middle '); // 세 번째도 동일
  });

  // CITATION_REGEX 가 인식하는 모든 매칭 패턴이 stripCitations 와 동일해야 함 (single source 보장)
  it('CITATION_REGEX 와 strip 동작 1:1 매칭 (single source invariant)', () => {
    const cases = [
      '[p.1]',
      '[p. 5]',     // 공백
      '[P.10]',    // 대문자
      '[p.100|q]', // quote
      '[p.1] middle [p.2]',
    ];
    for (const c of cases) {
      const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
      const expected = c.replace(re, '');
      expect(stripCitations(c), `case=${c}`).toBe(expected);
    }
  });
});

// R46 보안: 두 인용 정규식의 ReDoS 회귀 가드. 악성 입력(악성 PDF→LLM 답변)에서도
// 정규식 처리가 선형 시간에 끝나야 한다(과거 isStandaloneCitationLine 지수 / CITATION_REGEX 이차).
// QA21(D-MED): 라벨 생산(use-qa)과 클릭 해석(CitationButton)이 공유하는 단일 출처.
// 핵심 불변식: sanitize 한 이름은 **CITATION_REGEX 의 doc 그룹으로 다시 파싱돼 원래대로 나와야**
// 한다. 이게 깨지면 라벨은 만들어지지만 클릭 해석이 탭을 못 찾는다(왕복 실패 = 인용 사망).
describe('sanitizeDocLabelName — 라벨 왕복 불변식', () => {
  const roundTrip = (fileName: string): string | undefined => {
    const safe = sanitizeDocLabelName(fileName);
    const segs = parseCitations(`[${safe} p.5]`);
    return segs.find((s) => s.type === 'citation')?.docName;
  };

  it('파서 예약문자([ ] |)를 공백으로 치환해 doc 그룹에 걸리게 한다', () => {
    expect(sanitizeDocLabelName('[2024] Annual Report.pdf')).toBe('2024 Annual Report.pdf');
    expect(sanitizeDocLabelName('a|b.pdf')).toBe('a b.pdf');
  });

  it('연속 공백을 하나로 접고 양끝을 다듬는다 (파서가 doc↔p. 경계를 공백으로 잡으므로)', () => {
    expect(sanitizeDocLabelName('  Annual   Report.pdf  ')).toBe('Annual Report.pdf');
  });

  it('110자로 절단한다 (doc 그룹 상한 120 − " p.N" 여유)', () => {
    const long = 'x'.repeat(200) + '.pdf';
    expect(sanitizeDocLabelName(long).length).toBe(110);
  });

  it('왕복: 예약문자·연속공백·초장문 파일명 모두 파싱 결과가 sanitize 결과와 일치', () => {
    for (const name of [
      '[2024] Annual Report.pdf',
      'a|b|c.pdf',
      '  spaced   out.pdf  ',
      '한글 파일 이름.pdf',
      'x'.repeat(200) + '.pdf',
      'Service Discovery.pdf',
    ]) {
      expect(roundTrip(name), name).toBe(sanitizeDocLabelName(name));
    }
  });

  it('전부 예약문자면 빈 문자열 — 호출자가 페이지만 라벨링하도록', () => {
    expect(sanitizeDocLabelName('[]|')).toBe('');
  });
});

describe('ReDoS 회귀 가드 (R46)', () => {
  it('CITATION_REGEX: 닫히지 않은 [ + 다량 공백 입력도 즉시 처리(선형 — 카타스트로픽이면 수 초+)', () => {
    const evil = '[p.' + ' '.repeat(100000);
    const t0 = Date.now();
    stripCitations(evil); // 내부에서 CITATION_REGEX 사용
    parseCitations(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('CITATION_REGEX: 문서명 접두 유사 + 다량 공백도 즉시 처리(선형 — 카타스트로픽이면 수 초+)', () => {
    const evil = '[Annex' + ' '.repeat(100000) + 'x';
    const t0 = Date.now();
    parseCitations(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  // QA14(B-MED): 닫히지 않은 파이프 인용 다수 opener — quote-tail `[^\]]*` 무제한이던 시절
  // O(n²)(192KB 22s). `{0,200}` 상한 후 선형. 32000 opener(≈192KB)도 즉시 끝나야 한다.
  it('CITATION_REGEX: 닫히지 않은 파이프 인용(`[p.5| `) 다수 opener 도 즉시 처리(이차→선형)', () => {
    const evil = '[p.5| '.repeat(32000);
    const t0 = Date.now();
    stripCitations(evil);
    parseCitations(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('CITATION_REGEX: 정상 `[p.5|quote text]` 는 여전히 매칭(상한 회귀 아님)', () => {
    const hits = parseCitations('근거 [p.5|일부 인용문] 입니다').filter((s) => s.type === 'citation');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ type: 'citation', page: 5 });
  });

  // 2026-12: quote 꼬리가 `(?:\s*\|\s*[^\]\n]{0,200})?\s*\]` 이던 시절, 파이프 뒤 공백을 세 조각
  // (`\s*` · `{0,200}` · 닫기 앞 `\s*`)이 나눠 읽을 수 있어 **opener 하나**로도 이차였다 — 닫히지 않은
  // `[p.1|` 뒤 공백 8,000자에 3.3초, 길이가 두 배면 네 배. 위 "다수 opener" 가드는 opener 마다 공백이
  // 한 칸이라 이 꼴을 타지 않는다. 16,000자면 회귀 시 13초대 · 정상은 수 ms 라 2초 선이 둘을 가른다.
  it('CITATION_REGEX: 닫히지 않은 `[p.1|` + 긴 공백 한 줄도 즉시 처리(이차→선형)', () => {
    const evil = '[p.1|' + ' '.repeat(16000);
    const t0 = Date.now();
    parseCitations(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('CITATION_REGEX: 문서명이 붙은 `[Beta.pdf p.1|` + 긴 탭 + 꼬리 글자도 즉시 처리(이차→선형)', () => {
    const evil = '[Beta.pdf p.1|' + '\t'.repeat(16000) + 'x';
    const t0 = Date.now();
    stripCitations(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  // 꼬리 모양을 바꿔도 받는 꼴은 그대로여야 한다 — 파이프 앞뒤 · 닫기 앞의 공백, 빈 quote, 200자 quote.
  it('CITATION_REGEX: 파이프 앞뒤와 닫기 앞에 공백이 있어도 매칭한다', () => {
    for (const token of [
      '[p.5|quote]',
      '[p.5 | quote ]',
      '[p.5 |quote]',
      '[p.5| 여러 낱말로 된 인용문 ]',
      '[p.5|]',
      '[p.5 ]',
      '[p. 5]',
      '[Beta.pdf p.5 | quote ]',
      '[p.5|' + 'q'.repeat(200) + ']',
    ]) {
      const hits = parseCitations(`근거 ${token} 입니다`).filter((s) => s.type === 'citation');
      expect(hits, token).toHaveLength(1);
      expect(hits[0], token).toMatchObject({ type: 'citation', page: 5 });
      expect(stripCitations(`근거 ${token} 입니다`), token).toBe('근거  입니다');
    }
  });

  // 선형화의 값: 파이프 뒤는 **공백까지 합쳐** 한 줄 200자다. 종전에는 quote 앞뒤 공백(줄바꿈 포함)을
  // 상한 밖에서 따로 받았는데, 바로 그 겹침이 이차의 원인이었다. 넘는 토큰은 QA27 이 적어 둔
  // "긴 quote" 와 같은 길로 평문이 된다(quote 는 제거된 기능의 잔재 — 실제 모델 출력에서 본 적 없음).
  it('CITATION_REGEX: 파이프 뒤는 공백을 합쳐 한 줄 200자까지 — 넘거나 줄을 넘으면 평문으로 남는다', () => {
    const count = (s: string): number => parseCitations(s).filter((x) => x.type === 'citation').length;
    expect(count('[p.5|' + ' '.repeat(150) + 'q'.repeat(50) + ']')).toBe(1);
    expect(count('[p.5|' + ' '.repeat(150) + 'q'.repeat(51) + ']')).toBe(0);
    expect(count('[p.5|\nquote]')).toBe(0);
    expect(count('[p.5|quote\n]')).toBe(0);
    // 파이프가 없는 토큰의 닫기 앞 공백은 종전대로 줄바꿈도 받는다.
    expect(count('[p.5\n]')).toBe(1);
  });

  it('normalizeCitationPlacement: 한 줄 다수 인용 클러스터 + 비매칭 꼬리도 즉시 처리(선형 — 카타스트로픽이면 수 초+)', () => {
    const evil = '[p.5] '.repeat(2000) + 'x'; // 과거 standalone 정규식의 지수 백트래킹 트리거
    const t0 = Date.now();
    normalizeCitationPlacement(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

// QA25(C-LOW): 이 파일이 날 NUL 바이트를 품고 있어 ripgrep 이 binary 로 분류했다 — 소스 스캔을
// 회귀 가드로 쓰는 저장소에서 "검색에 안 잡히는 소스"는 그 가드를 조용히 무력화한다.
// safe-markdown 이 R29 에서 같은 이유로 고쳤던 것의 형제 누락이었다.
/**
 * QA29(B-Important): 컬렉션 Q&A 답변의 **맨 인용** 제거.
 *
 * 컬렉션 컨텍스트는 전부 `[문서명 p.N]` 라벨을 달고 들어가는데, refine 규칙이 단일 문서 형식을
 * 명시해 모델이 출처를 떼어낼 유인이 있었다. 떨어진 `[p.5]` 는 활성 문서 pageCount 로 검증돼
 * **엉뚱한 문서의 정상 버튼**이 된다. 출력에서는 어느 멤버인지 알 수 없어 승격이 불가능하므로,
 * 이 저장소가 QA21·QA27 에서 택한 방향대로 제거한다.
 */
describe('stripBareCitations (QA29 B-Important)', () => {
  it('출처 없는 맨 인용만 제거하고 [문서명 p.N] 은 보존한다', () => {
    const input = '매출은 증가했다[p.5]. 반면 비용은 감소했다[Beta.pdf p.7].';
    expect(stripBareCitations(input)).toBe('매출은 증가했다. 반면 비용은 감소했다[Beta.pdf p.7].');
  });

  it('quote 확장 형식의 맨 인용도 제거한다', () => {
    expect(stripBareCitations('근거[p.12|인용된 문장]')).toBe('근거');
  });

  it('공백 변형(`[p. 5]`, `[ Beta.pdf  p.7 ]`)도 같은 규칙으로 판정한다', () => {
    expect(stripBareCitations('a[p. 5]b')).toBe('ab');
    expect(stripBareCitations('a[Beta.pdf  p.7]b')).toBe('a[Beta.pdf  p.7]b');
  });

  it('인용이 없거나 빈 문자열이면 원문 그대로', () => {
    expect(stripBareCitations('')).toBe('');
    expect(stripBareCitations('인용 없는 문장')).toBe('인용 없는 문장');
  });

  it('g flag 상태 누수 없이 반복 호출해도 결과가 같다 (stripCitations 와 동일 원리)', () => {
    const input = 'x[p.1]y[p.2]z';
    expect(stripBareCitations(input)).toBe('xyz');
    expect(stripBareCitations(input)).toBe('xyz');
  });
});

describe('소스 위생 (QA25)', () => {
  // QA26(B-Low): 근거는 "검색에 안 잡히는 소스는 소스 스캔 가드를 무력화한다" 는 **저장소 전역**
  // 성질인데 검사는 citation.ts 한 파일이었다. 같은 사고가 다른 파일에서 나면 그대로 통과한다.
  it('src 의 어떤 소스에도 날 NUL 바이트가 없다 (rg 가 텍스트로 읽어야 한다)', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const { join } = await import('node:path');
    const root = fileURLToPath(new URL('../../../', import.meta.url)); // src/
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, d.name);
        if (d.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(d.name)) continue;
        if (readFileSync(full).includes(0)) offenders.push(full.replace(root, ''));
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });

  it('QA27(B-High): 맨 인용은 출처를 붙여 승격하고, 이미 출처가 있는 인용은 건드리지 않는다', () => {
    // 교차 문서 합성의 입력(멤버 요약)은 전부 맨 `[p.N]` 이다. 모델이 그대로 복사하면
    // parseCitations 가 docName 없이 파싱해 **활성 문서**의 인용으로 렌더된다.
    const src = '결론이다[p.7]. 그리고 다른 근거[Alpha.pdf p.3] 도 있다.';
    const out = qualifyBareCitations(src, 'Beta.pdf');
    expect(out).toContain('[Beta.pdf p.7]');
    // 다른 문서의 인용을 이 파일명으로 덮으면 새 오답이 된다.
    expect(out).toContain('[Alpha.pdf p.3]');
    // 승격 결과는 반드시 doc 그룹으로 재파싱돼야 한다(라벨 생산↔소비 왕복 불변식).
    const segs = parseCitations(out).filter((s) => s.type === 'citation');
    expect(segs.map((s) => (s as { docName?: string }).docName)).toEqual(['Beta.pdf', 'Alpha.pdf']);
  });

  it('QA27(B-High): 승격에 쓰는 문서명은 sanitizeDocLabelName 을 거친다(소비자와 같은 함수)', () => {
    // 정규화하지 않으면 doc 그룹(`[^[\]|\n]`)에 걸리지 않아 인용이 평문으로 강등된다.
    const out = qualifyBareCitations('본문[p.2]', '[2024] Report|v2.pdf');
    const segs = parseCitations(out).filter((s) => s.type === 'citation');
    expect(segs).toHaveLength(1);
    expect((segs[0] as { docName?: string }).docName).toBe(sanitizeDocLabelName('[2024] Report|v2.pdf'));
  });

  it('QA27(B-MED): 예산 절단이 남긴 반쪽 인용을 제거한다(완성 토큰은 보존)', () => {
    // `[p.123]` 이 `[p.12` 로 잘리면 다음 단계 모델이 `[p.12]` 로 완성해 오답 인용이 된다.
    expect(stripTrailingPartialCitation('앞 문장[p.1] 뒷 문장[p.12')).toBe('앞 문장[p.1] 뒷 문장');
    // 닫힌 토큰은 그대로.
    expect(stripTrailingPartialCitation('문장[p.12]')).toBe('문장[p.12]');
    // 인용이 없으면 무변화.
    expect(stripTrailingPartialCitation('그냥 문장')).toBe('그냥 문장');
    // 잘린 잔해가 재파싱에서 인용으로 살아나지 않는다.
    expect(parseCitations(stripTrailingPartialCitation('본문[Beta.pdf p.4')).some((s) => s.type === 'citation')).toBe(false);
  });

  it('인용만 있는 줄 판정이 공백을 공백으로 다룬다', () => {
    // sentinel 판정식을 템플릿 리터럴로 조립하면 `\s` 의 백슬래시가 떨어져 **문자 s** 를
    // 매칭하게 된다. 그러면 인용 사이 공백이 있는 줄이 "인용만 있는 줄"로 인식되지 않는다.
    const src = '본문 문장입니다.\n[p.1] [p.2]\n다음 문장.';
    const out = normalizeCitationPlacement(src);
    // 인용 전용 줄은 앞 문장 끝으로 흡수되어 독립 줄로 남지 않는다.
    expect(out.split('\n').some((l) => l.trim() === '[p.1] [p.2]')).toBe(false);
    expect(out).toContain('[p.1]');
    expect(out).toContain('[p.2]');
  });
});

/**
 * 한 대괄호에 여러 쪽을 적은 인용 (2026-10-30 실문서 비교에서 확인, 2026-11 수정).
 *
 * 프롬프트는 "단일 페이지 하나를 골라 `[p.N]`" 을 요구하지만 로컬 모델은 지키지 않는다 —
 * 실측에서 gemma4:e2b 는 문서당 23회, gemma3 는 11회 `[p.2, p.27]` 을 냈고 `[p.47, 48, 57]` ·
 * `[p.17-23]` 도 나왔다. 종전 파서는
 *   - `[p.2, p.27]`   → doc 그룹이 "p.2," 를 **문서명**으로 삼켜 교차 문서 인용(닫힌 문서)으로 렌더
 *   - `[p.47, 48, 57]`· `[p.17-23]` → 매칭 실패로 평문 강등(클릭 불가)
 * 이었다. 둘 다 근거는 맞게 적혔는데 화면에서만 사라지는 조용한 손실이다.
 */
describe('expandMultiPageCitations — 한 대괄호의 여러 쪽을 단일 토큰들로 푼다', () => {
  it('쉼표로 나열한 `[p.2, p.27]`', () => {
    expect(expandMultiPageCitations('결론이다[p.2, p.27].')).toBe('결론이다[p.2][p.27].');
  });

  it('둘째부터 `p.` 를 생략한 `[p.47, 48, 57]`', () => {
    expect(expandMultiPageCitations('[p.47, 48, 57]')).toBe('[p.47][p.48][p.57]');
  });

  it('범위는 양 끝 쪽으로 푼다 — 사이 쪽을 전부 버튼으로 만들면 긴 범위에서 버튼이 줄을 덮는다', () => {
    expect(expandMultiPageCitations('[p.17-23]')).toBe('[p.17][p.23]');
    expect(expandMultiPageCitations('[p.17~23]')).toBe('[p.17][p.23]');
    expect(expandMultiPageCitations('[p.17–23]')).toBe('[p.17][p.23]');
    expect(expandMultiPageCitations('[p.17-p.23]')).toBe('[p.17][p.23]');
    expect(expandMultiPageCitations('[p.3, p.17-23]')).toBe('[p.3][p.17][p.23]');
  });

  it('세미콜론·공백 변형', () => {
    expect(expandMultiPageCitations('[p.2; p.27]')).toBe('[p.2][p.27]');
    expect(expandMultiPageCitations('[ p. 2 ,p. 27 ]')).toBe('[p.2][p.27]');
    expect(expandMultiPageCitations('[P.2, P.27]')).toBe('[p.2][p.27]');
  });

  it('같은 쪽이 겹치면 한 번만 남긴다', () => {
    expect(expandMultiPageCitations('[p.5, p.5]')).toBe('[p.5]');
    expect(expandMultiPageCitations('[p.5-5]')).toBe('[p.5]');
  });

  it('교차 문서 인용은 문서명을 각 토큰에 실어 준다 (떼면 활성 문서 인용으로 둔갑한다)', () => {
    expect(expandMultiPageCitations('[Beta.pdf p.2, p.27]')).toBe('[Beta.pdf p.2][Beta.pdf p.27]');
    expect(expandMultiPageCitations('[Beta.pdf p.2, 27]')).toBe('[Beta.pdf p.2][Beta.pdf p.27]');
    expect(expandMultiPageCitations('[Beta.pdf p.17-23]')).toBe('[Beta.pdf p.17][Beta.pdf p.23]');
  });

  it('한 대괄호에 문서 둘을 적은 꼴은 풀지 않는다 — 파일명 하나와 구별할 수 없다', () => {
    // 초판은 `[Alpha.pdf p.3][Beta.pdf p.7]` 로 풀었다. 그런데 `[수학의정석 p.12, 15.pdf p.7]` —
    // 이름에 쪽 표기와 쉼표가 든 **파일 하나**의 정상 라벨 — 도 똑같은 모양이라 함께 두 동강 났다.
    // 풀지 않으면 종전 그대로(문서명이 이상한 인용 하나)일 뿐이지만, 틀리게 풀면 그 파일의 인용이
    // 전부 깨지므로 안 푸는 쪽을 택한다.
    const s = '[Alpha.pdf p.3, Beta.pdf p.7]';
    expect(expandMultiPageCitations(s)).toBe(s);
  });

  it('단일 인용은 한 글자도 건드리지 않는다', () => {
    for (const s of [
      '[p.5]', '[p. 5]', '[P.5]', '[Beta.pdf p.5]', '[Section 0 소개.pdf p.49]',
      '[p.5|인용문, 쉼표가 든 문장]',
      // 이름이 쪽 표기처럼 생긴 파일(스캔한 교재 "p.1-30.pdf")의 정상 교차 문서 라벨.
      '[p.1-30.pdf p.5]',
      // 문서명에 쉼표가 있는 정상 라벨 — 조각으로 쪼개 보면 인용 모양이 아니므로 그대로 둔다.
      '[Report, final.pdf p.5]',
    ]) {
      expect(expandMultiPageCitations(s), s).toBe(s);
    }
  });

  it('인용이 아닌 대괄호는 건드리지 않는다', () => {
    for (const s of [
      '[1, 2, 3]', '[a, b]', '배열 arr[0, 1]', '[2-4 페이지]', '[참고, 주의]',
      '[링크 텍스트, p.5 참고](https://example.com)',
      '[p.2, 그 밖의 설명]', '[x-1, y-2]',
    ]) {
      expect(expandMultiPageCitations(s), s).toBe(s);
    }
  });

  it('멱등이다 — 저장 직전과 렌더 직전에 두 번 걸려도 결과가 같다', () => {
    const once = expandMultiPageCitations('A[p.2, p.27] B[Beta.pdf p.3-5] C[p.47, 48, 57]');
    expect(expandMultiPageCitations(once)).toBe(once);
  });

  it('푼 결과는 전부 CITATION_REGEX 의 단일 토큰으로 다시 읽힌다 (생산↔소비 왕복)', () => {
    const out = expandMultiPageCitations('[p.2, p.27] [Beta.pdf p.3, 9] [p.17-23]');
    const re = new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags);
    const hits = Array.from(out.matchAll(re)).map((m) => `${m.groups?.doc ?? ''}:${m.groups?.page}`);
    expect(hits).toEqual([':2', ':27', 'Beta.pdf:3', 'Beta.pdf:9', ':17', ':23']);
  });
});

describe('여러 쪽 인용이 인용 프리미티브 전부에서 같은 뜻으로 읽힌다', () => {
  const cites = (text: string) => parseCitations(text)
    .filter((s) => s.type === 'citation')
    .map((s) => ({ page: s.page, docName: s.docName }));

  it('parseCitations: `[p.2, p.27]` 은 문서명 "p.2," 의 27쪽이 아니라 2쪽과 27쪽이다', () => {
    expect(cites('결론이다[p.2, p.27].')).toEqual([
      { page: 2, docName: undefined },
      { page: 27, docName: undefined },
    ]);
  });

  it('parseCitations: `[p.47, 48, 57]` 과 `[p.17-23]` 도 클릭 가능한 인용이 된다', () => {
    expect(cites('A[p.47, 48, 57]').map((c) => c.page)).toEqual([47, 48, 57]);
    expect(cites('B[p.17-23]').map((c) => c.page)).toEqual([17, 23]);
  });

  it('parseCitations: 인용 사이의 본문은 그대로 남는다', () => {
    const segs = parseCitations('앞[p.2, p.27]뒤');
    expect(segs.filter((s) => s.type === 'text').map((s) => s.content)).toEqual(['앞', '뒤']);
  });

  it('parseCitations: 교차 문서의 여러 쪽은 같은 문서명을 단다', () => {
    expect(cites('[Beta.pdf p.2, p.27]')).toEqual([
      { page: 2, docName: 'Beta.pdf' },
      { page: 27, docName: 'Beta.pdf' },
    ]);
  });

  it('stripCitations: 여러 쪽 인용도 통째로 지운다', () => {
    expect(stripCitations('본문 [p.47, 48, 57] 끝')).toBe('본문  끝');
    expect(stripCitations('본문 [p.2, p.27] 끝')).toBe('본문  끝');
  });

  // QA29 가 닫은 "조용한 오답" 이 여러 쪽 표기로 되살아나지 않는지. 종전에는 `[p.2, p.27]` 이
  // 문서명 달린 인용으로 보여 strip 을 통과했고, 그 뒤에 풀면 **출처 없는 맨 인용**이 컬렉션
  // 답변에 남아 활성 문서의 정상 버튼이 된다.
  it('stripBareCitations: 출처 없는 여러 쪽 인용도 맨 인용으로 보고 지운다', () => {
    expect(stripBareCitations('근거다[p.2, p.27].')).toBe('근거다.');
    expect(stripBareCitations('근거다[p.47, 48].')).toBe('근거다.');
    expect(stripBareCitations('근거다[Beta.pdf p.2, p.27].')).toBe('근거다[Beta.pdf p.2][Beta.pdf p.27].');
  });

  it('use-qa 의 실제 호출 순서(strip → normalize)로도 맨 인용이 새지 않는다', () => {
    const out = normalizeCitationPlacement(stripBareCitations('근거다[p.2, p.27]. 다른 근거[Beta.pdf p.7, 9].'));
    expect(cites(out)).toEqual([
      { page: 7, docName: 'Beta.pdf' },
      { page: 9, docName: 'Beta.pdf' },
    ]);
  });

  it('qualifyBareCitations: 여러 쪽 인용의 각 쪽에 출처를 붙인다', () => {
    expect(qualifyBareCitations('결론[p.2, p.27]', 'Beta.pdf')).toBe('결론[Beta.pdf p.2][Beta.pdf p.27]');
    // 이미 다른 문서를 가리키는 인용은 덮지 않는다(QA27 의 규칙이 여러 쪽에도 그대로).
    expect(qualifyBareCitations('결론[Alpha.pdf p.2, p.27]', 'Beta.pdf')).toBe('결론[Alpha.pdf p.2][Alpha.pdf p.27]');
  });

  it('normalizeCitationPlacement: 저장본에는 단일 토큰들로 남는다', () => {
    expect(normalizeCitationPlacement('문장이다[p.2, p.27]. 다음[p.17-23].')).toBe('문장이다[p.2][p.27]. 다음[p.17][p.23].');
  });

  it('normalizeCitationPlacement: 괄호로 감싼 여러 쪽 인용도 괄호를 벗긴다', () => {
    expect(normalizeCitationPlacement('문장 ([p.2, p.27]).')).toBe('문장 [p.2][p.27].');
  });

  it('normalizeCitationPlacement: 독립 줄의 여러 쪽 인용도 앞 문장에 붙인다', () => {
    expect(normalizeCitationPlacement('결론이다.\n- [p.2, p.27]')).toBe('결론이다[p.2][p.27].');
  });
});

describe('여러 쪽 인용 — ReDoS 회귀 가드', () => {
  const fast = (fn: () => void) => {
    const t0 = Date.now();
    fn();
    expect(Date.now() - t0).toBeLessThan(2000);
  };

  it('닫히지 않은 여는 괄호 다수', () => {
    fast(() => expandMultiPageCitations('[p.1, '.repeat(40000)));
  });

  it('쉼표·숫자만 끝없이 이어지는 한 줄', () => {
    fast(() => expandMultiPageCitations('[p.1' + ', 2'.repeat(60000) + ']'));
    fast(() => expandMultiPageCitations('[p.1' + ', 2'.repeat(60000)));
  });

  it('문서명 접두 유사 + 다량 공백', () => {
    fast(() => expandMultiPageCitations('[Annex' + ' '.repeat(100000) + 'p.1, 2]'));
    fast(() => expandMultiPageCitations(('[' + 'a '.repeat(90) + 'p.1, ').repeat(3000)));
  });
});

/**
 * 독립 리뷰(2026-11-30)가 위 수정에서 찾은 결함들. 전부 "여러 쪽 인용을 푼다" 가 **풀면 안 되는
 * 것까지 풀거나, 푸는 길에 새 비용을 들인** 자리다.
 */
describe('여러 쪽 인용 — 리뷰가 찾은 결함', () => {
  const within = (ms: number, fn: () => void) => {
    const t0 = Date.now();
    fn();
    expect(Date.now() - t0).toBeLessThan(ms);
  };

  // 인용만 든 줄이 n 개 이어지면 전부 같은 앞줄에 붙는다. 붙일 때마다 그 줄을 처음부터 다시 훑고(끝
  // 구두점 찾기) 통째로 다시 만들어 O(n²) 이었다 — 실측 2만 줄(254KB)에 2.5초, 4만 줄이면 10초.
  // 단일 토큰 꼴은 종전부터 그랬고, 여러 쪽 꼴(`- [p.1, 2]`)은 풀린 뒤 이 길로 들어오게 되면서
  // 종전(60ms 미만)보다 느려졌다(재검토 2026-11-30). 줄마다 붙일 인용을 모아 한 번만 조립한다.
  describe('독립 줄 인용 옮기기(normalizeCitationPlacement)의 시간', () => {
    const LINES = 40000;
    it.each([
      ['여러 쪽', '- [p.1, 2]\n'],
      ['단일 토큰', '- [p.1][p.2]\n'],
    ])('%s 꼴의 인용 줄이 4만 개 이어져도 곧 끝난다', (_name, line) => {
      let out = '';
      within(1500, () => { out = normalizeCitationPlacement('본문이다.\n' + line.repeat(LINES)); });
      expect(out.length).toBe('본문이다.\n'.length + LINES * '[p.1][p.2]'.length);
      expect(out.startsWith('본문이다[p.1][p.2][p.1][p.2]')).toBe(true);
      expect(out.endsWith('[p.1][p.2].\n')).toBe(true);
    });

    it('위에 붙일 줄이 없을 때도 같다 (첫 줄부터 인용 줄)', () => {
      let out = '';
      within(1500, () => { out = normalizeCitationPlacement('- [p.1, 2]\n'.repeat(LINES)); });
      expect(out).toBe('[p.1][p.2]'.repeat(LINES) + '\n');
    });

    it('동작은 그대로다 — 붙는 자리(끝 구두점 앞)와 순서', () => {
      expect(normalizeCitationPlacement('가.\n[p.1]\n- [p.2]\n나\n* [p.3]\n[p.4].\n\n다!  \n[p.5]'))
        .toBe('가[p.1][p.2].\n나[p.3][p.4]\n\n다[p.5]!  ');
      expect(normalizeCitationPlacement('[p.1]\n[p.2]\n가.\n[p.3]')).toBe('[p.1][p.2]\n가[p.3].');
      expect(normalizeCitationPlacement('\n\n[p.1]\n\n[p.2]\n가')).toBe('\n\n[p.1][p.2]\n\n가');
    });
  });

  // 괄호 해제 정규식을 "토큰 하나" 에서 "토큰 여럿(+)" 으로 넓히면서 지수 백트래킹이 생겼다:
  // quote 꼬리 `\s*\|\s*[^\]]*?\s*\]\s*` 는 공백을 나누는 길이 여럿이라, 닫는 괄호가 없으면 토큰
  // 수에 대해 4배씩 늘었다(14개 4.25초). 모델 출력 한 줄로 UI 가 멎는다.
  describe('괄호 해제(normalizeCitationPlacement)의 시간', () => {
    it('닫는 괄호 없이 quote 인용이 줄지어도 즉시 끝난다 (지수 백트래킹)', () => {
      within(300, () => normalizeCitationPlacement('(' + '[p.1| a ]'.repeat(14)));
      within(300, () => normalizeCitationPlacement('결론 (' + '[p.1| 인용문] '.repeat(26) + '참조'));
    });

    it('큰 입력에서도 선형이다 — 수천 개가 이어져도, 꼬리 안에 여는 괄호가 숨어 있어도', () => {
      within(1500, () => normalizeCitationPlacement('(' + '[p.1| a ]'.repeat(20000)));
      // quote 꼬리 속의 `(` 가 저마다 새 시작점이 되어 뒤쪽 전부를 다시 훑는 꼴(이차).
      within(1500, () => normalizeCitationPlacement('(' + '[p.1|([p.2]'.repeat(18000)));
      within(1500, () => normalizeCitationPlacement(('[p.1|' + '([p.1|'.repeat(29) + ']').repeat(1000)));
      // 닫히지 않은 파이프 인용이 괄호마다 달린 꼴(꼬리 무제한이면 이차). 크기는 두 구현이 확실히
      // 갈리도록 잡았다 — 실측: 선형 91ms / 꼬리 상한을 뗀 이차 구현은 3만 개에서 이미 1.7초(12만 개면 ~27초).
      within(1500, () => normalizeCitationPlacement('([p.1|'.repeat(120000)));
    });

    it('동작은 그대로다 — 한 개든 여러 개든 괄호만 벗긴다', () => {
      expect(normalizeCitationPlacement('문장 ([p.5]).')).toBe('문장 [p.5].');
      expect(normalizeCitationPlacement('문장 ( [p.5|인용문] ).')).toBe('문장 [p.5|인용문].');
      expect(normalizeCitationPlacement('문장 ([p.2][p.27]).')).toBe('문장 [p.2][p.27].');
      expect(normalizeCitationPlacement('문장 ([p.2] [p.27] ).')).toBe('문장 [p.2] [p.27].');
      // 괄호 안에 다른 글이 섞였으면 인용만 든 괄호가 아니다.
      expect(normalizeCitationPlacement('문장 (참고 [p.5]).')).toBe('문장 (참고 [p.5]).');
      expect(normalizeCitationPlacement('문장 ([p.5] 참고).')).toBe('문장 ([p.5] 참고).');
      expect(normalizeCitationPlacement('함수 f([p.5]')).toBe('함수 f([p.5]');
      // 괄호 밖에 이어 붙은 인용은 묶음에 넣지 않는다.
      expect(normalizeCitationPlacement('([p.1])[p.2]')).toBe('[p.1][p.2]');
    });
  });

  // 조각마다 문서명을 새로 읽으면 `[A p.3, B p.7]` 을 두 문서의 인용으로 풀 수 있지만, 같은 모양이
  // **쉼표 뒤에 글이 더 있는 파일명 하나**이기도 하다. 그런 파일은 자기 인용이 전부 깨진다.
  describe('파일명 안의 쪽 표기를 인용으로 읽지 않는다', () => {
    it.each([
      '[수학의정석 p.12, 15.pdf p.7]',
      '[기출 p.3, p.4.pdf p.7]',
      '[Smith p.12, 2020.pdf p.7]',
      '[scan p.1; p.2.pdf p.7]',
      '[p.3, notes.pdf p.5]',
    ])('%s 는 문서 하나의 인용으로 남는다', (label) => {
      expect(expandMultiPageCitations(label)).toBe(label);
      const cites = parseCitations(label).filter((s) => s.type === 'citation');
      expect(cites).toHaveLength(1);
      expect(cites[0]!.docName).toBe(label.slice(1, label.lastIndexOf(' p.')));
    });

    it('앱이 붙인 문서명 라벨은 저장 정규화를 거쳐도 그대로다 (생산 → 저장 → 소비 왕복)', () => {
      const qualified = qualifyBareCitations('결론[p.7]', '수학의정석 p.12, 15.pdf');
      expect(qualified).toBe('결론[수학의정석 p.12, 15.pdf p.7]');
      expect(normalizeCitationPlacement(qualified)).toBe(qualified);
    });

    it('문서명은 첫 조각만 가질 수 있다 — 뒤 조각의 쪽은 그 문서의 쪽이다', () => {
      expect(expandMultiPageCitations('[Beta.pdf p.2, p.27]')).toBe('[Beta.pdf p.2][Beta.pdf p.27]');
      expect(expandMultiPageCitations('[Beta.pdf p.2, 27; 31]')).toBe('[Beta.pdf p.2][Beta.pdf p.27][Beta.pdf p.31]');
    });
  });

  describe('쪽 표기가 아닌 것을 문서명·범위로 읽지 않는다', () => {
    it('`[p.3 - p.5 - p.9]` — 앞의 "p.3 -" 을 문서명으로 삼지 않는다', () => {
      // 종전: 1회차 `[p.3 - p.5][p.3 - p.9]`, 2회차 `[p.3][p.5][p.3][p.9]` — 멱등이 아니어서
      // 컬렉션 답변의 맨 인용 제거(stripBareCitations) 뒤에 맨 인용 넷이 되살아났다.
      const s = '[p.3 - p.5 - p.9]';
      expect(expandMultiPageCitations(s)).toBe(s);
      const out = normalizeCitationPlacement(stripBareCitations(`근거${s}.`));
      expect(parseCitations(out).filter((c) => c.type === 'citation' && !c.docName)).toEqual([]);
    });

    it('거꾸로 가는 범위는 범위가 아니다 (`3-1` 은 절 번호이기 쉽다)', () => {
      expect(expandMultiPageCitations('[p.3-1]')).toBe('[p.3-1]');
      expect(expandMultiPageCitations('m[p.3-1]')).toBe('m[p.3-1]');
      expect(expandMultiPageCitations('[p.2, p.23-17]')).toBe('[p.2, p.23-17]');
      // 정방향·같은 쪽은 그대로 푼다.
      expect(expandMultiPageCitations('[p.17-23]')).toBe('[p.17][p.23]');
      expect(expandMultiPageCitations('[p.5-5]')).toBe('[p.5]');
    });

    it('마크다운 링크의 글자는 풀지 않는다 — 풀면 링크가 깨진다', () => {
      for (const s of [
        '참고: [매뉴얼 p.3-5](https://example.com/manual)',
        '[p.2, p.27](http://example.com)',
        '[부록 p.2, 3](#appendix)',
        '[부록 p.2, 3](/docs/a.md)',
      ]) {
        expect(expandMultiPageCitations(s), s).toBe(s);
        expect(normalizeCitationPlacement(s), s).toBe(s);
      }
      // 뒤따르는 괄호가 주소가 아니면 평소처럼 푼다.
      expect(expandMultiPageCitations('결론이다[p.2, p.27](단, 예외 있음)')).toBe('결론이다[p.2][p.27](단, 예외 있음)');
    });

    // 재검토 2026-11-30: 위 판정이 주소의 **머리말 목록**(http·mailto·www·#·/)이라 목록에 없는 주소
    // (상대 경로·파일명·꺾쇠 주소·빈 주소)와 그림(`![…](…)`)에서는 링크의 글자를 풀었다. 목록 대신
    // 마크다운 문법 그대로 본다 — 대괄호 바로 뒤의 괄호가 "공백 없는 주소 하나(+ 따옴표 제목)" 면 링크다.
    it('주소가 어떤 꼴이든 링크의 글자는 풀지 않는다 (상대 경로·파일명·그림·제목 달린 링크)', () => {
      for (const s of [
        '[p.3-5](file.pdf)',
        '[부록 p.2, 3](docs/a.md)',
        '![p.3-5](img.png)',
        '[p.3-5](<부록 a.pdf>)',
        '[p.2, 3](a.md "부록 제목")',
        "[p.2, 3](a.md '부록 제목')",
        '[p.3-5]()',
      ]) {
        expect(expandMultiPageCitations(s), s).toBe(s);
        expect(normalizeCitationPlacement(s), s).toBe(s);
      }
      // 괄호 안이 글이면(공백이 있고 제목 꼴이 아니다) 링크가 아니다 — 평소처럼 푼다.
      expect(expandMultiPageCitations('[p.2, p.27](그림 2 참조)')).toBe('[p.2][p.27](그림 2 참조)');
      // 대괄호와 괄호 사이가 떨어져 있어도 링크가 아니다.
      expect(expandMultiPageCitations('[p.2, p.27] (file.pdf)')).toBe('[p.2][p.27] (file.pdf)');
    });

    // 재검토 2026-11-30: `[p.2 and p.5-7]` 을 `[p.2 and p.5][p.2 and p.7]` 로 풀었다 — 앞의 "p.2 and" 를
    // 문서명으로 본 것이다. 2쪽은 문서명 속으로 사라지고 화면에는 닫힌 문서의 인용 둘이 뜬다. 이 수정이
    // 없애려던 바로 그 증상(`[p.2, p.27]` → 문서 "p.2," 의 27쪽)의 다른 모양이다.
    it('문서명 자리에 쪽 표기가 들어 있으면 문서명이 아니다', () => {
      for (const s of ['[표 p.2 참고 p.5-7]', '[P.2 또는 p.5; p.9]', '[pp.2 참고 p.5-7]']) {
        expect(expandMultiPageCitations(s), s).toBe(s);
      }
      // QA36: `및` · `and` 는 나열 구분자로 읽는다 — 문서명이 아니라 쪽들이다(종전에는 풀지 않고 그대로 뒀다).
      expect(expandMultiPageCitations('[p.2 and p.5-7]')).toBe('[p.2][p.5][p.7]');
      expect(expandMultiPageCitations('[p.2 및 p.5, 7]')).toBe('[p.2][p.5][p.7]');
      // 낱말 속의 `p.` 는 쪽 표기가 아니다 — 이런 이름의 문서는 그대로 푼다.
      expect(expandMultiPageCitations('[Chap.2 notes p.3, 5]')).toBe('[Chap.2 notes p.3][Chap.2 notes p.5]');
      expect(expandMultiPageCitations('[Chap.2 p.3, 5]')).toBe('[Chap.2 p.3][Chap.2 p.5]');
    });

    // QA36(변이 탐침): 문서명과 쪽 표기 사이의 공백 요구를 지워도 통과했다. 지우면 낱말 끝의 `p.N` 을 쪽 표기로 읽어
    // `[Chap.5, 6]` 이 문서 "Cha" 의 5 · 6쪽, `[Step.1-3]` 이 문서 "Ste" 의 인용 둘이 된다.
    it('낱말 끝의 `p.N`(Chap.5 · Step.1 · Group.2)은 쪽 표기가 아니다 — 문서명과는 공백으로 떨어져 있어야 한다', () => {
      for (const s of ['자세한 내용은 [Chap.5, 6] 참고', 'see [Step.1-3]', '[Group.2, 3]', '[Chap.5 및 6]']) {
        expect(expandMultiPageCitations(s), s).toBe(s);
        expect(parseCitations(s).filter((c) => c.type === 'citation'), s).toEqual([]);
      }
    });

    it('문서명 자리가 범위 구분자로 끝나면 문서명이 아니다 (범위 표기의 일부다)', () => {
      for (const s of ['[3 - p.5, 7]', '[보고서 - p.3, 5]', '[12 ~ p.15, 20]', '[A \u2013 p.3-5]']) {
        expect(expandMultiPageCitations(s), s).toBe(s);
      }
    });

    /** mulberry32 — 32비트 안에서만 돈다(종전 LCG 는 곱이 2^53 을 넘어 하위 비트가 뭉개졌다). */
    const makeRand = (seed0: number) => {
      let seed = seed0;
      return (): number => {
        seed = (seed + 0x6D2B79F5) | 0;
        let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
      };
    };

    // 종전 퍼즈는 조각을 아무렇게나 이어 붙여 2,000개 중 12개만 실제로 풀렸다(재검토 2026-11-30) —
    // "두 번째는 아무것도 안 바꾼다" 가 거의 전부 "첫 번째도 안 바꿨다" 로 통과하고 있었다. 인용의
    // 문법대로 만들고(문서명 · 쪽 · 범위 · 나열) 일부만 흠집을 내, 풀리는 것이 다수가 되게 한다.
    it('멱등이다 — 문법대로 만든 3,000가지 대괄호에서 풀린 결과는 다시 풀리지 않고, 전부 단일 인용으로 읽힌다', () => {
      const rand = makeRand(20261130);
      const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
      const docs = ['', '', '', 'Beta.pdf ', '2024 사업계획서.pdf ', 'Chap.2 notes ', 'p.3 - ', 'p.2 and ', 'see ', '보고서 p.1, 최종.pdf '];
      const ranges = ['-', ' - ', '\u2013', '~', ' ~ '];
      const seps = [', ', ',', '; ', ' ,  '];
      const noise = ['', '', '', '', '', '', '', '', '', '', '', '', ' a', '.pdf', ' p.', '-', ' 3'];
      const piece = (withP: boolean): string => {
        const head = withP ? pick(['p.', 'p. ', 'P.']) : '';
        const start = 1 + Math.floor(rand() * 300);
        if (rand() >= 0.3) return `${head}${start}`;
        // 범위는 대개 정방향이고, 가끔 거꾸로다(거꾸로 가는 범위는 풀지 않는다).
        const end = rand() < 0.85 ? start + Math.floor(rand() * 40) : Math.max(1, start - 1 - Math.floor(rand() * 40));
        return `${head}${start}${pick(ranges)}${rand() < 0.3 ? 'p.' : ''}${end}`;
      };
      let expanded = 0;
      for (let i = 0; i < 3000; i++) {
        const doc = pick(docs);
        let inner = doc + piece(true);
        for (let k = Math.floor(rand() * 4); k > 0; k--) {
          // 문서명을 되풀이한 조각은 `p.` 를 꼭 단다(그 모양만 받는다).
          const repeatDoc = rand() < 0.15;
          inner += pick(seps) + (repeatDoc ? doc : '') + piece(repeatDoc || rand() < 0.5) + pick(noise);
        }
        const s = `x[${inner}]y`;
        const once = expandMultiPageCitations(s);
        expect(expandMultiPageCitations(once), s).toBe(once);
        if (once === s) continue;
        expanded += 1;
        // 풀린 결과는 단일 인용 토큰의 연속이다 — 토큰을 지우면 앞뒤 글자만 남는다.
        expect(once.replace(new RegExp(CITATION_REGEX.source, CITATION_REGEX.flags), ''), `${s} → ${once}`).toBe('xy');
        // 문서명 속으로 쪽이 사라지지 않는다.
        for (const seg of parseCitations(once)) {
          if (seg.type === 'citation') expect(/(?:^|\s)p\.\s*\d/i.test(seg.docName ?? ''), `${s} → ${once}`).toBe(false);
        }
      }
      // 문서명 열 중 셋은 일부러 풀리지 않는 것이고 쪽 하나짜리·흠집 난 것도 섞여 있어, 셋 중 하나쯤 풀린다.
      expect(expanded, '풀리는 입력이 충분해야 퍼즈가 공허하지 않다(종전 2,000개 중 12개)').toBeGreaterThan(900);
    });
  });

  // 컬렉션 답변은 출처를 `[문서명 p.N]` 으로 단다. 그 모양으로 여러 쪽을 적으면 문서명을 되풀이하기
  // 쉬운데(`[Beta.pdf p.2, Beta.pdf p.27]`), 뒤 조각의 문서명을 받지 않아 풀지 못했다 — 종전 그대로
  // 문서 "Beta.pdf p.2, Beta.pdf" 의 27쪽으로 읽혀 닫힌 문서의 인용 하나가 됐다(재검토 2026-11-30).
  // **첫 조각과 같은 문서명**만 받는다. 다른 문서명을 받으면 쉼표가 든 파일명의 라벨이 두 동강 난다.
  describe('같은 문서명을 되풀이한 여러 쪽 인용', () => {
    it('조각마다 같은 문서명이 붙어 있으면 그 문서의 쪽들로 푼다', () => {
      expect(expandMultiPageCitations('[Beta.pdf p.2, Beta.pdf p.27]')).toBe('[Beta.pdf p.2][Beta.pdf p.27]');
      expect(expandMultiPageCitations('[2024 사업계획서.pdf p.2; 2024 사업계획서.pdf p.27-29, 31]'))
        .toBe('[2024 사업계획서.pdf p.2][2024 사업계획서.pdf p.27][2024 사업계획서.pdf p.29][2024 사업계획서.pdf p.31]');
      const cites = parseCitations('근거[Beta.pdf p.2, Beta.pdf p.27].').filter((s) => s.type === 'citation');
      expect(cites.map((c) => [c.docName, c.page])).toEqual([['Beta.pdf', 2], ['Beta.pdf', 27]]);
    });

    it('다른 문서명·쪽 표기 없는 되풀이는 풀지 않는다', () => {
      for (const s of [
        '[Alpha.pdf p.3, Beta.pdf p.7]',
        '[Beta.pdf p.2, Beta.pdf 27]',
        '[Beta.pdf p.2, Beta.pdf]',
        '[Beta.pdf p.2, Beta.pdfx p.27]',
        '[기출 p.3, 기출 p.4.pdf p.7]',
      ]) {
        expect(expandMultiPageCitations(s), s).toBe(s);
      }
    });
  });
});

/**
 * QA36: 쉼표 · 세미콜론 밖의 나열(`및` · `and` · `&` · `/` · 전각 `、` `，`)과 `pp.` 를 몰랐다. 대괄호에 공백이 있으면
 * CITATION_REGEX 의 문서명 그룹이 앞 쪽 표기를 삼켜 "문서 'p.2 및' 의 5쪽" 이 됐고(닫힌 문서라 버튼이 비활성, 2쪽은 소실),
 * 공백이 없으면(`[p.2、p.27]` · `[pp.3-5]`) 평문으로 남았다.
 */
describe('여러 쪽 인용 — 쉼표 · 세미콜론 밖의 나열과 pp. (QA36)', () => {
  const cites = (text: string) => parseCitations(text)
    .filter((s) => s.type === 'citation')
    .map((s) => ({ page: s.page, docName: s.docName }));

  it.each([
    ['[p.2 및 p.5]', '[p.2][p.5]'],
    ['[p.2 and p.5]', '[p.2][p.5]'],
    ['[p.2 AND 5]', '[p.2][p.5]'],
    ['[p.2 & p.5]', '[p.2][p.5]'],
    ['[p.3 & 5]', '[p.3][p.5]'],
    ['[p.2&p.5]', '[p.2][p.5]'],
    ['[p.2 / p.5]', '[p.2][p.5]'],
    ['[p.2/5]', '[p.2][p.5]'],
    ['[p.2、 p.27]', '[p.2][p.27]'],
    ['[p.2、p.27]', '[p.2][p.27]'],
    ['[p.2， p.27]', '[p.2][p.27]'],
    ['[p.2，p.27]', '[p.2][p.27]'],
    ['[pp.3-5]', '[p.3][p.5]'],
    ['[pp. 3, 5]', '[p.3][p.5]'],
    ['[PP.3 and 9]', '[p.3][p.9]'],
    ['[p.2, 5 및 9]', '[p.2][p.5][p.9]'],
    ['[Beta.pdf p.2 및 5]', '[Beta.pdf p.2][Beta.pdf p.5]'],
    ['[Beta.pdf pp.3-5]', '[Beta.pdf p.3][Beta.pdf p.5]'],
  ])('%s → %s', (input, expected) => {
    expect(expandMultiPageCitations(`근거${input}.`)).toBe(`근거${expected}.`);
  });

  it('모든 인용 프리미티브가 같은 뜻으로 읽는다', () => {
    expect(cites('근거[p.2 및 p.5].')).toEqual([{ page: 2, docName: undefined }, { page: 5, docName: undefined }]);
    expect(cites('근거[Beta.pdf p.2 & 5].')).toEqual([{ page: 2, docName: 'Beta.pdf' }, { page: 5, docName: 'Beta.pdf' }]);
    expect(stripCitations('근거[p.2 / p.5].')).toBe('근거.');
    // 컬렉션 답변의 맨 인용 제거(QA29) — "문서 'p.2 및'" 로 보여 살아남으면 안 된다.
    expect(stripBareCitations('근거[p.2 및 p.5].')).toBe('근거.');
    expect(qualifyBareCitations('근거[p.2、p.27].', 'Beta.pdf')).toBe('근거[Beta.pdf p.2][Beta.pdf p.27].');
    expect(normalizeCitationPlacement('근거다.\n- [pp.3-5]')).toBe('근거다[p.3][p.5].');
  });

  it('문서명 속의 같은 글자는 나열이 아니다 — 첫 쪽 표기 앞은 건드리지 않는다', () => {
    expect(expandMultiPageCitations('[R&D 2023&2024.pdf p.3, 5]')).toBe('[R&D 2023&2024.pdf p.3][R&D 2023&2024.pdf p.5]');
    expect(expandMultiPageCitations('[2024/03 보고서.pdf p.3 / 5]')).toBe('[2024/03 보고서.pdf p.3][2024/03 보고서.pdf p.5]');
    expect(expandMultiPageCitations('[第1、2章.pdf p.3， 5]')).toBe('[第1、2章.pdf p.3][第1、2章.pdf p.5]');
    expect(expandMultiPageCitations('[Pride and Prejudice.pdf p.3 and 5]')).toBe('[Pride and Prejudice.pdf p.3][Pride and Prejudice.pdf p.5]');
    // 쪽 표기 뒤라도 문서명이 이어지는 꼴(파일명 하나)은 종전처럼 풀지 않는다.
    expect(expandMultiPageCitations('[기출 p.3 & p.4.pdf p.7]')).toBe('[기출 p.3 & p.4.pdf p.7]');
  });

  it('인용이 아닌 대괄호 · 단일 인용 · 낱말 속 pp. 는 그대로다', () => {
    for (const s of ['[R&D.pdf p.5]', '[1 & 2]', '[a/b]', '[x and y]', '[3/4 박자]', '[app.3, 5]', '[pp.5]', '[Q1&Q2 p.5]', '[p.2 or p.5]']) {
      expect(expandMultiPageCitations(s), s).toBe(s);
    }
  });

  it('멱등이다', () => {
    const once = expandMultiPageCitations('A[p.2 및 p.5] B[Beta.pdf pp.3-5] C[p.2、p.27] D[R&D 2023&2024.pdf p.3 & 5]');
    expect(expandMultiPageCitations(once)).toBe(once);
    expect(normalizeCitationPlacement(normalizeCitationPlacement(once))).toBe(normalizeCitationPlacement(once));
  });

  it('입력에 비례하는 시간에 끝난다', () => {
    const fast = (input: string) => {
      const t0 = Date.now();
      expandMultiPageCitations(input);
      parseCitations(input);
      expect(Date.now() - t0, input.slice(0, 30)).toBeLessThan(2000);
    };
    fast('[p.1 및 '.repeat(15000));
    fast('[p.1' + ' and 2'.repeat(20000) + ']');
    fast(('[p.1' + ' & 2'.repeat(45) + ']').repeat(500));
    fast(('[pp.1、' + ' '.repeat(190) + ']').repeat(500));
    fast('[p.1' + ' '.repeat(100000) + '/ 2]');
  });
});

describe('formatUnitLabel — 표시 라벨만 포맷별로 갈린다', () => {
  // 브리프 원안은 `useAppStore.setState({ uiLanguage: 'ko' })` 였으나 실제 store 형태는
  // `settings.uiLanguage` 다(AppState 최상위에는 그런 필드가 없다) — 이 저장소의 다른 모든
  // i18n 테스트(i18n.test.ts 등)와 같은 형태로 맞춘다. 기대값 자체는 브리프와 동일하다.
  const setUiLanguage = (lang: 'ko' | 'en'): void => {
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: lang } }));
  };

  beforeEach(() => { setUiLanguage('ko'); });

  it('기본(page)은 종전과 같다', () => {
    expect(formatUnitLabel(3, 'page')).toBe('p.3');
    expect(formatUnitLabel(3)).toBe('p.3');
  });

  it('슬라이드와 장은 한국어 라벨이다', () => {
    expect(formatUnitLabel(3, 'slide')).toBe('슬라이드 3');
    expect(formatUnitLabel(3, 'chapter')).toBe('3장');
  });

  it('영어 UI 에서는 영어 라벨이다', () => {
    setUiLanguage('en');
    expect(formatUnitLabel(3, 'slide')).toBe('Slide 3');
    expect(formatUnitLabel(3, 'chapter')).toBe('Ch. 3');
    expect(formatUnitLabel(3, 'page')).toBe('p.3');
  });

  it('페이지가 없으면 빈 문자열이다 (기존 동작 유지)', () => {
    expect(formatUnitLabel(undefined, 'slide')).toBe('');
  });
});

describe('formatUnitCount', () => {
  beforeEach(() => useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' } })));

  it('단위 종류별 개수 문구 — long', () => {
    expect(formatUnitCount(12, 'page')).toBe('12페이지');
    expect(formatUnitCount(12, 'slide')).toBe('슬라이드 12장');
    expect(formatUnitCount(3, 'chapter')).toBe('3개 장');
  });

  it('short 는 헤더·탭의 괄호 표기 — page 는 종전 "(2p)" 그대로', () => {
    expect(formatUnitCount(2, 'page', 'short')).toBe('2p');
    expect(formatUnitCount(12, 'slide', 'short')).toBe('12슬라이드');
  });

  it('unitKind 생략 = page (PDF·옛 세션)', () => {
    expect(formatUnitCount(5)).toBe('5페이지');
  });

  it('영어', () => {
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'en' } }));
    expect(formatUnitCount(12, 'slide')).toBe('12 slides');
    expect(formatUnitCount(2, 'page', 'short')).toBe('2p');
  });
});

// QA35: 단위 이름·구간 — 범위 UI 문구와 저장되는 범위 요약 표식이 쓴다.
describe('formatUnitName / formatUnitRange', () => {
  beforeEach(() => useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' } })));

  it('단위 종류별 이름', () => {
    expect(formatUnitName('page')).toBe('페이지');
    expect(formatUnitName('slide')).toBe('슬라이드');
    expect(formatUnitName('chapter')).toBe('장');
    expect(formatUnitName()).toBe('페이지');
  });

  it('단위 종류별 구간 — ko/en 모두 인용 토큰으로 파싱되지 않는다', () => {
    expect(formatUnitRange(2, 4, 'page')).toBe('2-4 페이지');
    expect(formatUnitRange(2, 4, 'slide')).toBe('슬라이드 2-4');
    expect(formatUnitRange(2, 4, 'chapter')).toBe('2-4장');
    for (const lang of ['ko', 'en'] as const) {
      useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: lang } }));
      for (const k of ['page', 'slide', 'chapter'] as const) {
        const s = `[${formatUnitRange(2, 4, k)}]`;
        expect(parseCitations(s).some((seg) => seg.type === 'citation'), `${lang}/${k}: ${s}`).toBe(false);
      }
    }
    expect(formatUnitRange(2, 4, 'slide')).toBe('slides 2-4');
  });
});

/**
 * 닫는 대괄호 자리에 닫는 소괄호가 온 인용 — `…구현한다[p.34).`
 *
 * 실측(2026-11-30, gemma4:e2b · thinking 끔 · 실문서의 통합 요약): 문장 끝 인용이 이 꼴로 미끄러지고,
 * 한 번 미끄러지면 그 뒤 줄들이 같은 꼴을 따라 한다(한 요약에 3~7개). CITATION_REGEX 는 `]` 로 닫힌 것만
 * 알기 때문에 그대로 두면 평문 `[p.34).` 가 화면에 남고 버튼이 되지 않는다.
 * 모든 인용 프리미티브가 첫 줄에서 expandMultiPageCitations 를 거치므로 거기서 바로잡는다.
 */
describe('소괄호로 잘못 닫힌 인용을 바로잡는다', () => {
  it('문장 끝의 `[p.34).`', () => {
    expect(expandMultiPageCitations('OS 간 파일 공유를 구현한다[p.34).')).toBe('OS 간 파일 공유를 구현한다[p.34].');
  });

  it('여러 쪽 · 범위도 — 바로잡은 뒤 단일 토큰들로 풀린다', () => {
    expect(expandMultiPageCitations('규칙을 생성한다[p.19, p.20).')).toBe('규칙을 생성한다[p.19][p.20].');
    expect(expandMultiPageCitations('제공된다[p.87-89).')).toBe('제공된다[p.87][p.89].');
    expect(expandMultiPageCitations('[p.7, p.9, p.10, 11)')).toBe('[p.7][p.9][p.10][p.11]');
  });

  it('앞에 짝이 맞는 소괄호가 있어도 바로잡는다 — 실물이 이 꼴이다', () => {
    expect(expandMultiPageCitations('NFS(Linux)와 CIFS(Windows)를 사용한다[p.34).')).toBe('NFS(Linux)와 CIFS(Windows)를 사용한다[p.34].');
  });

  it('앞 **줄**에서 연 소괄호는 상관없다 — 판정은 같은 줄 안에서만', () => {
    expect(expandMultiPageCitations('(메모\n구현한다[p.34).')).toBe('(메모\n구현한다[p.34].');
  });

  it('대문자 `P.` 도', () => {
    expect(expandMultiPageCitations('구현한다[P.34).')).toBe('구현한다[P.34].');
  });

  it('인용 프리미티브 전부가 바로잡힌 인용으로 읽는다', () => {
    const cites = parseCitations('구현한다[p.34). 그리고 설정한다[p.42).').filter((s) => s.type === 'citation');
    expect(cites.map((c) => (c as { page: number }).page)).toEqual([34, 42]);
    expect(stripCitations('구현한다[p.34).')).toBe('구현한다.');
  });

  describe('인용이 아닐 수 있는 모양은 건드리지 않는다', () => {
    it.each([
      // 닫는 소괄호가 **앞에서 연 소괄호의 짝**일 수 있다 — `]` 가 빠진 것인지 알 수 없다
      '(자세한 내용은 [p.34)',
      '설정한다(예: 포트 [p.5) 참조',
      // 쪽 표기뿐이 아니다
      '[Beta.pdf p.3)',
      '[see p.3)',
      '[p.3 참고)',
      // 쪽 표기가 없다
      '[1, 2)',
      '[a, b)',
      // 줄을 넘는다
      '[p.3\n)',
      // 소괄호 뒤에 대괄호가 이미 있다 — 고치면 `[p.34]]` 로 대괄호가 하나 남는다
      '구현한다[p.34)].',
    ])('%s', (text) => {
      expect(expandMultiPageCitations(text)).toBe(text);
    });

    it('제대로 닫힌 인용 뒤의 소괄호는 그대로', () => {
      expect(expandMultiPageCitations('(근거: [p.34])')).toBe('(근거: [p.34])');
      expect(expandMultiPageCitations('f(x)[p.3]')).toBe('f(x)[p.3]');
    });
  });

  it('멱등 — 한 번 더 돌려도 같다', () => {
    const once = expandMultiPageCitations('가[p.34). 나[p.2, p.27).');
    expect(expandMultiPageCitations(once)).toBe(once);
  });

  it('대괄호가 없는 글은 그대로 (빠른 길)', () => {
    expect(expandMultiPageCitations('함수 f(x) 의 값 p.3)')).toBe('함수 f(x) 의 값 p.3)');
  });

  describe('시간', () => {
    const fast = (fn: () => void) => {
      const t0 = Date.now();
      fn();
      expect(Date.now() - t0).toBeLessThan(2000);
    };

    it('한 줄에 깨진 인용 다수', () => {
      fast(() => expandMultiPageCitations('가[p.1). '.repeat(40000)));
    });

    it('여는 소괄호 다수 + 깨진 인용 다수 — 줄 머리까지 매번 되짚지 않는다', () => {
      fast(() => expandMultiPageCitations(('(' + '가[p.1). ').repeat(40000)));
    });

    it('닫히지 않는 후보 다수', () => {
      fast(() => expandMultiPageCitations('[p.1, '.repeat(60000)));
      fast(() => expandMultiPageCitations('[p.' + ' '.repeat(100000) + '1)'));
    });
  });
});
