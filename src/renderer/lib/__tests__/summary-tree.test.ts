import { describe, it, expect } from 'vitest';
import { parseSummaryToTree } from '../summary-tree';

describe('parseSummaryToTree — 요약 마인드맵 파서', () => {
  it('heading 계층을 트리로 구성(레벨 기반 중첩)', () => {
    const md = '# 문서\n\n본문\n\n## 개요\n\n내용\n\n### 배경\n\n### 목표\n\n## 결론\n';
    const t = parseSummaryToTree(md);
    expect(t).toHaveLength(1);
    expect(t[0]?.title).toBe('문서');
    expect(t[0]?.children.map((c) => c.title)).toEqual(['개요', '결론']);
    expect(t[0]?.children[0]?.children.map((c) => c.title)).toEqual(['배경', '목표']);
  });

  it('heading 이 없으면 빈 배열(호출측이 빈 상태 렌더)', () => {
    expect(parseSummaryToTree('제목 없는 평문 요약입니다.\n\n두 번째 문단.')).toEqual([]);
    expect(parseSummaryToTree('')).toEqual([]);
  });

  it('섹션 내 첫 [p.N] 인용을 page 로 추출(heading 라인 + 본문)', () => {
    const md = '# 개요\n\n핵심 근거는 [p.3] 에 있다. 이후 [p.7] 도 참조.\n\n## 방법 [p.12]\n\n세부.';
    const t = parseSummaryToTree(md);
    expect(t[0]?.page).toBe(3);            // 섹션 첫 인용
    expect(t[0]?.children[0]?.page).toBe(12); // heading 라인 자체의 인용
  });

  // 2026-11: 섹션의 첫 인용이 여러 쪽 표기(`[p.2, p.27]`)면 CITATION_REGEX 가 `p.2,` 를 문서명으로
  // 읽어 배지가 "문서 `p.2,` 의 27쪽"(닫힌 문서)이 됐고, `[p.47, 48]` 은 아예 인용으로 안 보였다.
  // 이 수정 이전에 저장된 요약은 여전히 그 모양이므로 파서가 직접 풀어 읽어야 한다.
  it('섹션의 첫 인용이 여러 쪽 표기여도 첫 쪽을 읽는다', () => {
    const md = '# 개요\n\n핵심 근거[p.2, p.27].\n\n## 방법 [p.47, 48]\n\n세부.';
    const t = parseSummaryToTree(md);
    expect(t[0]).toMatchObject({ page: 2, docName: null });
    expect(t[0]?.children[0]).toMatchObject({ page: 47, docName: null, title: '방법' });
  });

  it('인용 없는 섹션은 page=null', () => {
    const t = parseSummaryToTree('# 결론\n\n인용 없는 마무리.');
    expect(t[0]?.page).toBeNull();
  });

  it('제목에서 인용 토큰·짝 강조 마커를 제거', () => {
    const t = parseSummaryToTree('# **중요** 개요 [p.1]\n\n본문');
    expect(t[0]?.title).toBe('중요 개요');
  });

  it('QA15(A-LOW): 단일 _/~ 는 보존(snake_case·범위 훼손 방지), 짝만 제거', () => {
    expect(parseSummaryToTree('# my_doc.pdf 분석')[0]?.title).toBe('my_doc.pdf 분석');
    expect(parseSummaryToTree('# 기간 2020~2024 요약')[0]?.title).toBe('기간 2020~2024 요약');
    expect(parseSummaryToTree('# __굵게__ 와 ~~취소~~')[0]?.title).toBe('굵게 와 취소');
  });

  it('QA15: 교차 문서 인용의 docName 추출(단일 문서는 null)', () => {
    const t = parseSummaryToTree('# 요약\n\n근거 [Beta.pdf p.5] 참조.\n\n## 로컬\n\n[p.2] 만.');
    expect(t[0]?.docName).toBe('Beta.pdf');
    expect(t[0]?.page).toBe(5);
    expect(t[0]?.children[0]?.docName).toBeNull();
    expect(t[0]?.children[0]?.page).toBe(2);
  });

  it('QA15(A/B-MED): 미닫힌 코드펜스가 이후 heading 을 삼키지 않음(펜스 무시 재수집)', () => {
    const md = '# 앞\n\n```\ncode\n\n## 뒤1\n\n## 뒤2';  // 닫는 펜스 없음
    const t = parseSummaryToTree(md);
    expect(t).toHaveLength(1);
    expect(t[0]?.children.map((c) => c.title)).toEqual(['뒤1', '뒤2']); // 삼켜지지 않음
  });

  it('코드펜스 안의 # 은 heading 으로 오인하지 않음', () => {
    const md = '# 진짜제목\n\n```\n# 이건 주석\n## 코드 안 heading\n```\n\n## 진짜하위';
    const t = parseSummaryToTree(md);
    expect(t).toHaveLength(1);
    expect(t[0]?.children.map((c) => c.title)).toEqual(['진짜하위']);
  });

  it('레벨 점프(#→###)도 가장 가까운 상위에 부착', () => {
    const t = parseSummaryToTree('# A\n\n### C\n');
    expect(t).toHaveLength(1);
    expect(t[0]?.children[0]?.title).toBe('C');
    expect(t[0]?.children[0]?.level).toBe(3);
  });

  it('닫는 # 시퀀스(## 제목 ##)도 제목만 캡처', () => {
    const t = parseSummaryToTree('## 제목 ##\n');
    expect(t[0]?.title).toBe('제목');
    expect(t[0]?.level).toBe(2);
  });

  it('여러 최상위 heading 은 각각 root', () => {
    const t = parseSummaryToTree('# 첫째\n\n## a\n\n# 둘째\n\n## b');
    expect(t.map((n) => n.title)).toEqual(['첫째', '둘째']);
    expect(t[1]?.children.map((c) => c.title)).toEqual(['b']);
  });
  // QA18(A-LOW): CommonMark 은 선행 공백 3칸까지 heading 으로 인정한다. 불허하면 텍스트뷰엔
  // 제목으로 렌더되는 줄이 마인드맵에서만 노드로 누락되고, 그 본문이 앞 노드 섹션에 흡수돼
  // 페이지 배지까지 어긋난다(4칸 이상은 들여쓴 코드블록이므로 계속 제외).
  it('선행 공백 1~3칸 heading 도 노드로 인식(4칸 이상은 코드블록이라 제외)', () => {
    const t = parseSummaryToTree('# 문서\n\n ## 한칸\n\n   ### 세칸\n\n    #### 네칸\n');
    expect(t).toHaveLength(1);
    expect(t[0]?.children.map((c) => c.title)).toEqual(['한칸']);
    expect(t[0]?.children[0]?.children.map((c) => c.title)).toEqual(['세칸']);
    // 4칸 들여쓰기는 heading 이 아니다 → 어떤 노드로도 등장하지 않음
    expect(JSON.stringify(t)).not.toContain('네칸');
  });

  // QA18(A-LOW): `*` 제거에 flanking 규칙 미적용 시 `## 2 * 3 * 4 계산` 의 곱셈 기호가 통째로
  // 사라져(`2 3 4 계산`) 마인드맵 제목이 텍스트뷰와 달라졌다.
  it('공백으로 둘러싼 * 는 강조가 아니므로 보존(곱셈 기호)', () => {
    expect(parseSummaryToTree('## 2 * 3 * 4 계산\n')[0]?.title).toBe('2 * 3 * 4 계산');
  });

  it('정상 *강조* 는 계속 제거', () => {
    expect(parseSummaryToTree('## *핵심* 요약\n')[0]?.title).toBe('핵심 요약');
    expect(parseSummaryToTree('## **굵게** 와 *기울임*\n')[0]?.title).toBe('굵게 와 기울임');
  });
});

// QA28(B2-Low): 펜스 문자 종류·길이를 보지 않고 토글하면 ``` 블록 안의 `~~~` 줄에서 닫힌 것으로
// 오판 → EOF 가 inFence 로 끝나 dangling 폴백이 코드 안의 `#` 을 전부 노드로 승격시켰다.
describe('QA28(B2-Low): 코드펜스 닫힘 규칙(같은 문자·같은 길이 이상)', () => {
  it('``` 블록 안의 ~~~ 줄은 펜스를 닫지 않는다 — 코드 안 # fake 는 노드가 아니다', () => {
    const md = '# 진짜\n\n```\n~~~\n# fake\n```\n\n## 진짜하위';
    const t = parseSummaryToTree(md);
    expect(t).toHaveLength(1);
    expect(t[0]?.title).toBe('진짜');
    expect(t[0]?.children.map((c) => c.title)).toEqual(['진짜하위']);
    expect(JSON.stringify(t)).not.toContain('fake');
  });

  it('4-backtick 펜스는 ``` 줄로 닫히지 않고 4개 이상 backtick 으로만 닫힌다', () => {
    const md = '# 진짜\n\n````\n```\n# fake\n```\n# fake2\n````\n\n## 진짜하위';
    const t = parseSummaryToTree(md);
    expect(t).toHaveLength(1);
    expect(t[0]?.children.map((c) => c.title)).toEqual(['진짜하위']);
    expect(JSON.stringify(t)).not.toContain('fake');
  });

  it('~~~ 블록은 ~~~ 로 닫힌다', () => {
    const md = '# 진짜\n\n~~~\n# fake\n~~~\n\n## 진짜하위';
    const t = parseSummaryToTree(md);
    expect(t).toHaveLength(1);
    expect(t[0]?.children.map((c) => c.title)).toEqual(['진짜하위']);
    expect(JSON.stringify(t)).not.toContain('fake');
  });
});

// 2026-12: 로컬 소형 모델(gemma4:e2b · gemma3 · exaone3.5 · llama3.2)의 단일 패스 요약은 `##` 헤딩을 쓰지 않는다 —
// 구획은 굵은 글씨만 있는 줄(`**핵심 개념**`)로, 그 아래 주제는 굵은 라벨로 시작하는 목록 항목으로 적는다.
// 종전 파서는 ATX 헤딩만 읽어 짧은 문서의 마인드맵이 늘 "제목이 없어…" 안내였다(실앱 확인).
// 헤딩이 **하나도 없을 때만** 그 굵은 구조를 대신 읽는다. 헤딩이 있는 요약의 트리는 종전과 같다.
describe('헤딩이 없는 요약 — 굵은 소제목 구조로 대신 그린다', () => {
  const titles = (nodes: ReturnType<typeof parseSummaryToTree>): string[] => nodes.map((n) => n.title);
  const md = (...lines: string[]): string => lines.join('\n');

  it('굵은 글씨만 있는 줄이 최상위 노드가 된다', () => {
    const t = parseSummaryToTree(md(
      '**핵심 개념**', '', '- 게이트웨이: 요청을 받아 넘긴다[p.1].', '',
      '**주요 내용**', '', '- 분당 120개까지 받는다[p.2].',
    ));
    expect(titles(t)).toEqual(['핵심 개념', '주요 내용']);
    expect(t.map((n) => n.page)).toEqual([1, 2]);
    expect(t.every((n) => n.children.length === 0)).toBe(true);
  });

  it('굵은 라벨로 시작하는 목록 항목은 그 구획의 하위 노드다 — 라벨뿐이든 본문이 붙든', () => {
    const t = parseSummaryToTree(md(
      '**주요 내용**', '',
      '- **게이트웨이 역할**: 요청을 받아 서비스로 넘긴다[p.1].',
      '- **속도 제한 (Rate Limiting)**:',
      '    - 분당 120개까지 받는다[p.2].',
      '    - 넘으면 429 로 답한다[p.2].',
      '- **재시도**:',
      '    - 최대 2회[p.3].',
    ));
    expect(titles(t)).toEqual(['주요 내용']);
    expect(titles(t[0]!.children)).toEqual(['게이트웨이 역할', '속도 제한 (Rate Limiting)', '재시도']);
    expect(t[0]!.children.map((c) => c.page)).toEqual([1, 2, 3]);
  });

  it('들여쓴 목록의 굵은 라벨은 한 단계 더 아래에 붙는다 — 들여쓰기가 2칸이든 4칸이든', () => {
    for (const pad of ['  ', '    ', '\t']) {
      const t = parseSummaryToTree(md(
        '**주요 내용**',
        '- **운영**:',
        `${pad}- **로그**: 요청마다 한 줄[p.3].`,
        `${pad}- **경보**: 오류 5% 초과 시[p.3].`,
        '- **배포**: 한 대에 먼저[p.4].',
      ));
      const main = t[0]!;
      expect(titles(main.children), JSON.stringify(pad)).toEqual(['운영', '배포']);
      expect(titles(main.children[0]!.children), JSON.stringify(pad)).toEqual(['로그', '경보']);
    }
  });

  it('탭 들여쓰기는 4칸으로 센다 — 공백 2칸 항목 아래의 탭 항목은 그 하위다', () => {
    const t = parseSummaryToTree(md('**주요 내용**', '  - **운영**:', '\t- **로그**: 요청마다 한 줄[p.3].'));
    expect(titles(t[0]!.children)).toEqual(['운영']);
    expect(titles(t[0]!.children[0]!.children)).toEqual(['로그']);
  });

  it('번호 목록의 굵은 라벨도 같은 규칙이다', () => {
    const t = parseSummaryToTree(md(
      '1. **핵심 개념**:', '    - 게이트웨이[p.1].', '2. **주요 내용**: 세 서비스로 나뉜다[p.2].', '3) **핵심 포인트**', '    - 한 곳에서 인증한다[p.3].',
    ));
    expect(titles(t)).toEqual(['핵심 개념', '주요 내용', '핵심 포인트']);
    expect(t.map((n) => n.page)).toEqual([1, 2, 3]);
  });

  it('구획 줄 없이 목록 라벨만 있으면 그 라벨들이 최상위다', () => {
    const t = parseSummaryToTree(md(
      '- **핵심 개념**', '  - **게이트웨이**: 요청을 받는다[p.1].', '- **주요 내용**', '  - 분당 120개[p.2].',
    ));
    expect(titles(t)).toEqual(['핵심 개념', '주요 내용']);
    expect(titles(t[0]!.children)).toEqual(['게이트웨이']);
  });

  it('제목 끝의 쌍점은 굵은 글씨 안에 있든 밖에 있든 뗀다', () => {
    const t = parseSummaryToTree(md('**핵심 개념:**', '', '- **용어:** 뜻[p.1].', '', '**주요 내용**:', '', '- **주제** : 내용[p.2].'));
    expect(titles(t)).toEqual(['핵심 개념', '주요 내용']);
    expect(titles(t[0]!.children)).toEqual(['용어']);
    expect(titles(t[1]!.children)).toEqual(['주제']);
  });

  it('제목에 딸린 인용과 강조 표시는 지우고, 그 인용은 쪽으로 읽는다', () => {
    const t = parseSummaryToTree(md('**주요 내용** [p.7]', '', '- **`rate_limit` 설정**[p.8]: 값은 120 이다.'));
    expect(t[0]).toMatchObject({ title: '주요 내용', page: 7 });
    expect(t[0]!.children[0]).toMatchObject({ title: 'rate_limit 설정', page: 8 });
  });

  it('구획의 쪽은 다음 노드 앞까지에서만 찾는다 — 헤딩과 같은 규칙', () => {
    const t = parseSummaryToTree(md('**주요 내용**', '', '- **주제**: 내용[p.5].'));
    expect(t[0]!.page).toBeNull();
    expect(t[0]!.children[0]!.page).toBe(5);
  });

  describe('노드가 아닌 것', () => {
    it.each([
      ['문장 안의 굵은 글씨', '이 문서는 **중요한** 내용을 다룬다[p.1].'],
      ['굵은 글씨로 시작하지만 문장이 이어지는 줄', '**참고** 이 값은 바뀔 수 있다[p.1].'],
      ['굵은 글씨로 시작하지 않는 목록 항목', '- 일반 항목이고 **강조**가 들어 있다[p.1].'],
      ['빈 굵은 글씨', '****'],
      ['쌍점뿐인 굵은 글씨', '**:**'],
      ['쌍점뿐인 굵은 라벨', '- **:** 내용[p.1].'],
      ['굵은 글씨 두 덩어리가 한 줄에', '**앞** 그리고 **뒤**'],
      ['들여쓴 코드 블록', '        **코드 안**'],
    ])('%s', (_name, line) => {
      expect(parseSummaryToTree(md('평문 문단.', '', line, '', '끝.'))).toEqual([]);
    });

    it('닫힌 코드펜스 안의 굵은 줄', () => {
      const t = parseSummaryToTree(md('**진짜**', '', '```', '**fake**', '- **fake2**: x', '```', '', '- **하위**: 내용[p.1].'));
      expect(titles(t)).toEqual(['진짜']);
      expect(titles(t[0]!.children)).toEqual(['하위']);
    });
  });

  it('미닫힌 코드펜스가 그 뒤의 구조를 삼키지 않는다', () => {
    const t = parseSummaryToTree(md('**앞**', '', '```', '코드', '', '**뒤**', '', '- **하위**: 내용[p.2].'));
    expect(titles(t)).toEqual(['앞', '뒤']);
  });

  // 표본에서 본 꼴(exaone3.5 · gemma3): 맨 위에 제목 헤딩 하나만 쓰고 그 아래는 굵은 구획이다. 헤딩만 읽으면 노드가 1개다.
  it('헤딩이 제목 하나뿐이면 그 아래에 굵은 구조를 붙인다', () => {
    const t = parseSummaryToTree(md(
      '## 문서 요약', '',
      '**핵심 개념**', '- **게이트웨이**: 요청을 받는다[p.1].', '',
      '**주요 내용**', '- **속도 제한**:', '    - 분당 120개[p.2].',
    ));
    expect(titles(t)).toEqual(['문서 요약']);
    expect(titles(t[0]!.children)).toEqual(['핵심 개념', '주요 내용']);
    expect(titles(t[0]!.children[0]!.children)).toEqual(['게이트웨이']);
    expect(t[0]!.children[1]!.children[0]).toMatchObject({ title: '속도 제한', page: 2 });
  });

  it('깊은 헤딩(####) 하나 아래에서도 굵은 구획은 그 헤딩의 하위다', () => {
    const t = parseSummaryToTree(md('#### 요약', '**구획**', '- **라벨**: 내용[p.1].'));
    expect(titles(t)).toEqual(['요약']);
    expect(titles(t[0]!.children)).toEqual(['구획']);
    expect(titles(t[0]!.children[0]!.children)).toEqual(['라벨']);
  });

  // 긴 문서의 요약은 "파트별 요약들 + `## 📋 통합 요약` + 통합 요약" 이다. 통합 요약에 헤딩이 없으면 헤딩은 앱이
  // 넣은 그 하나뿐인데, 그 앞의 파트별 요약까지 읽으면 노드가 수백 개가 된다(파트마다 같은 구획이 되풀이된다).
  it('제목 하나의 앞쪽은 읽지 않는다 — 긴 문서의 파트별 요약', () => {
    const t = parseSummaryToTree(md(
      '**파트 구획**', '- **파트 라벨**: 내용[p.1].', '', '---', '',
      '## 📋 통합 요약', '', '**핵심 개념**', '- **용어**: 뜻[p.9].',
    ));
    expect(titles(t)).toEqual(['📋 통합 요약']);
    expect(titles(t[0]!.children)).toEqual(['핵심 개념']);
    expect(JSON.stringify(t)).not.toContain('파트');
  });

  it('헤딩이 둘 이상이면 종전대로 헤딩만 읽는다', () => {
    const t = parseSummaryToTree(md('## 개요', '', '**굵은 줄**', '', '- **라벨**: 내용[p.1].', '', '## 결론', '', '- **라벨2**: 내용[p.2].'));
    expect(titles(t)).toEqual(['개요', '결론']);
    expect(t.every((n) => n.children.length === 0)).toBe(true);
  });

  it('구조가 전혀 없으면 여전히 빈 배열이다', () => {
    expect(parseSummaryToTree(md('평문 요약이다[p.1].', '', '- 항목 하나[p.2].', '- 항목 둘[p.3].'))).toEqual([]);
  });

  it('노드 id 는 등장 순서대로 겹치지 않는다', () => {
    const t = parseSummaryToTree(md('**가**', '- **나**: x', '**다**', '- **라**: y'));
    const ids = t.flatMap((n) => [n.id, ...n.children.map((c) => c.id)]);
    expect(new Set(ids).size).toBe(4);
  });

  it('깊은 중첩도 6단계를 넘기지 않는다', () => {
    const lines = ['**구획**'];
    for (let d = 0; d < 10; d++) lines.push(`${'  '.repeat(d)}- **깊이${d}**:`);
    const depthOf = (n: ReturnType<typeof parseSummaryToTree>[number]): number => 1 + Math.max(0, ...n.children.map(depthOf));
    const t = parseSummaryToTree(lines.join('\n'));
    expect(depthOf(t[0]!)).toBeLessThanOrEqual(6);
    expect(JSON.stringify(t)).toContain('깊이9');
  });

  it('입력에 비례하는 시간에 끝난다', () => {
    const big = Array.from({ length: 4000 }, (_, i) => (i % 5 === 0 ? `**구획 ${i}**` : `- **라벨 ${i}**: ${'가'.repeat(60)}[p.${(i % 90) + 1}].`)).join('\n');
    const t0 = performance.now();
    const t = parseSummaryToTree(big);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(t).toHaveLength(800);
  });
});

// 2026-12: gemma4:e2b 의 **영어** 요약은 굵은 글씨도 `##` 도 쓰지 않는다 — 구획은 `Key concepts:` 같은 맨 글씨 줄이고
// (긴 문서의 통합 요약에서는 쌍점도 없다), 주제는 `Active member: …` 처럼 쌍점으로 끊은 목록 항목이다.
// 헤딩과 굵은 구조만 읽던 파서에서는 마인드맵이 비기 일쑤였다(실앱 파이프라인 표본 12건: 7건이 노드 0 · 긴 문서 2건은
// 앱이 넣은 제목 하나 · 3건은 구획 이름이 빠진 라벨 7개).
// 꾸밈 없는 줄은 굵은 것이 없을 때만 읽는다 — 굵은 구획을 쓰는 요약의 트리는 종전과 같다.
describe('굵게도 헤딩으로도 꾸미지 않은 요약 — 꾸밈 없는 구획 이름과 라벨로 그린다', () => {
  const titles = (nodes: ReturnType<typeof parseSummaryToTree>): string[] => nodes.map((n) => n.title);
  const md = (...lines: string[]): string => lines.join('\n');

  it('쌍점으로 끝나고 바로 뒤에 목록이 오는 줄이 최상위 노드가 된다', () => {
    const t = parseSummaryToTree(md(
      'Key concepts:',
      '*   Active member: A member who borrowed a title in the last year[p.2].',
      '*   Digital loan: One checkout of an e-book[p.1].',
      '',
      'Key points:',
      '*   Loans grew by a fifth[p.1].',
      '*   Waiting times remain the main complaint[p.4].',
    ));
    expect(titles(t)).toEqual(['Key concepts', 'Key points']);
    expect(t.map((n) => n.page)).toEqual([null, 1]);
  });

  it('쌍점으로 끊은 목록 항목의 앞부분은 그 구획의 하위 노드다', () => {
    const t = parseSummaryToTree(md(
      'Key concepts:',
      '*   Active member: A member who borrowed a title in the last year[p.2].',
      '*   Digital loan: One checkout of an e-book[p.1].',
    ));
    expect(titles(t[0]!.children)).toEqual(['Active member', 'Digital loan']);
    expect(t[0]!.children.map((c) => c.page)).toEqual([2, 1]);
  });

  it('본문 없이 쌍점으로 끝난 항목은 그 아래 들여쓴 항목들의 상위다', () => {
    const t = parseSummaryToTree(md(
      'Main content:',
      '*   Key scopes:',
      '    *   `read`: Allows looking up shipments [p.1].',
      '    *   `write`: Allows creating shipments [p.1].',
      '*   Rate limits: 120 requests per minute [p.3].',
    ));
    const main = t[0]!;
    expect(titles(main.children)).toEqual(['Key scopes', 'Rate limits']);
    expect(titles(main.children[0]!.children)).toEqual(['read', 'write']);
    expect(main.children[1]!.page).toBe(3);
  });

  // 긴 문서의 통합 요약: 앱이 넣은 `## Integrated Summary` 하나 아래에 쌍점조차 없는 구획 이름이 온다.
  it('쌍점이 없어도 문장이 아닌 짧은 줄 바로 뒤에 목록이 오면 구획이다 — 제목 헤딩 하나 아래에 붙는다', () => {
    const t = parseSummaryToTree(md(
      'Key concepts:', '*   Part term: From a part summary[p.1].', '', '---', '',
      '## Integrated Summary', '',
      'Key concepts',
      '*   Network trend: Visits rose across the network[p.3].',
      '',
      'Main content',
      '*   Two branches extended their hours[p.5].',
      '*   One branch closed for repairs[p.9].',
    ));
    expect(titles(t)).toEqual(['Integrated Summary']);
    expect(titles(t[0]!.children)).toEqual(['Key concepts', 'Main content']);
    expect(titles(t[0]!.children[0]!.children)).toEqual(['Network trend']);
    expect(t[0]!.children[1]).toMatchObject({ page: 5, children: [] });
    expect(JSON.stringify(t)).not.toContain('Part term');
  });

  // 표본(영어 12건 중 1건): `Main content` 아래를 목록이 아니라 줄글로 썼다. 목록만 찾으면 요약의 몸통이 지도에서 빠진다.
  it('문단의 첫 줄인 짧은 이름 바로 아래에 긴 본문이 붙어 있으면 구획이다 — 목록 없이 줄글로 쓴 구획', () => {
    const t = parseSummaryToTree(md(
      'Key concepts',
      '*   Active member: A member who borrowed a title in the last year[p.2].',
      '',
      'Main content',
      '2026 was the first full year in which the library promoted its digital collection as a service[p.3]. Loans rose by a fifth.',
      '',
      'Usage by quarter shows that the number of active digital members grew from 6,200 to 8,400 by the end of the year[p.4].',
      '',
      'Key points',
      '*   Waiting times remain the main complaint[p.5].',
    ));
    expect(titles(t)).toEqual(['Key concepts', 'Main content', 'Key points']);
    expect(t[1]).toMatchObject({ page: 3, children: [] });
  });

  it('전각 쌍점도 같은 규칙이다 — 뒤에 공백이 없어도 된다', () => {
    const t = parseSummaryToTree(md('主な内容：', '- 貸出期間：14日から21日に延びる[p.5]。', '- 予算：18万2千ドル[p.5]。'));
    expect(titles(t)).toEqual(['主な内容']);
    expect(titles(t[0]!.children)).toEqual(['貸出期間', '予算']);
  });

  it('라벨에 딸린 인용과 강조 표시는 지우고, 그 인용은 쪽으로 읽는다', () => {
    const t = parseSummaryToTree(md('Main content [p.7]:', '*   `rate_limit` setting [p.8]: The value is 120.'));
    expect(t[0]).toMatchObject({ title: 'Main content', page: 7 });
    expect(t[0]!.children[0]).toMatchObject({ title: 'rate_limit setting', page: 8 });
  });

  describe('구획이 아닌 줄', () => {
    it.each([
      ['뒤에 목록이 아닌 문장이 오는 쌍점 줄', ['Formulas:', 'No formulas were present in the document.']],
      ['목록이 뒤따르지 않는 머리말', ['Here is the summary of the document:', '', 'Details follow in the text view.']],
      ['빈 줄을 사이에 두고 긴 문단이 오는 짧은 줄', ['Here is the summary of the document:', '', 'The library promoted its digital collection as a service in its own right during 2026[p.1].']],
      ['짧은 줄끼리 이어진 문단(줄바꿈한 줄글)', ['The library promoted its digital collection', 'as a service in its own right during 2026', 'and loans rose by a fifth[p.1].']],
      ['문단 첫 줄이 아닌 짧은 줄', ['The library promoted its digital collection as a service in its own right during 2026', 'and loans rose', 'by a fifth, which the report attributes to the new mobile application and the challenge[p.1].']],
      ['마침표로 끝나는 문장', ['The library grew in every quarter of 2026.', '*   Loans rose[p.1].']],
      ['물음표로 끝나는 문장', ['What changed in 2026?', '*   Loans rose[p.1].']],
      ['60자를 넘는 줄', ['Specific branch data examples that illustrate the collected information:', '*   Loans rose[p.1].']],
      ['표의 행', ['| Term | Meaning |', '*   Loans rose[p.1].']],
      ['인용문', ['> Note:', '*   Loans rose[p.1].']],
      ['4칸 이상 들여쓴 줄', ['    Notes:', '*   Loans rose[p.1].']],
      ['글자가 없는 줄', ['---', '*   Loans rose[p.1].']],
      ['인용만 있는 줄', ['[p.3]', '*   Loans rose[p.1].']],
      ['굵은 글씨가 섞인 줄', ['**Note** these values may change:', '*   Loans rose[p.1].']],
    ])('%s', (_name, lines) => {
      expect(parseSummaryToTree(md(...lines))).toEqual([]);
    });

    it('닫힌 코드펜스 안의 줄', () => {
      const t = parseSummaryToTree(md('Real section:', '*   Item[p.1].', '', '```', 'Fake section:', '*   Fake label: x', '```'));
      expect(titles(t)).toEqual(['Real section']);
      expect(t[0]!.children).toEqual([]);
    });

    // QA36: 앱이 요약 끝에 빈 줄 하나를 두고 붙이는 표식(use-summarize)은 줄마다 이어진다 — 첫 표식이 짧고 다음 표식이
    // 60자를 넘으면 "긴 문단의 머리" 로 읽혀 구획이 됐다. 대괄호로 시작해 대괄호로 끝나는 줄은 구획이 아니다.
    it.each([
      ['출력 한도 + 컨텍스트 초과(한)', ['[... 이하 생략 — AI 출력 한도에 도달해 요약이 여기서 잘렸습니다]', '[알림 — 입력이 모델이 한 번에 다룰 수 있는 분량을 넘어, 일부를 놓친 채 작성된 요약입니다. 앞부분 내용이나 인용이 빠졌을 수 있습니다]']],
      ['범위 + 컨텍스트 초과(한)', ['[알림 — 이 요약은 2-4 페이지만 대상으로 합니다]', '[알림 — 입력이 모델이 한 번에 다룰 수 있는 분량을 넘어, 일부를 놓친 채 작성된 요약입니다. 앞부분 내용이나 인용이 빠졌을 수 있습니다]']],
      ['범위 + 컨텍스트 초과(영)', ['[Note — this summary covers only pages 2-4]', '[Note — the input exceeded what the model can hold at once, so part of it was dropped while this summary was written. Earlier content or citations may be missing]']],
    ])('앱이 붙이는 표식: %s', (_name, markers) => {
      const t = parseSummaryToTree(md('Key concepts:', '*   Active member: A member who borrowed a title[p.2].', '', ...markers));
      expect(titles(t)).toEqual(['Key concepts']);
      expect(titles(t[0]!.children)).toEqual(['Active member']);
    });
  });

  describe('라벨이 아닌 항목', () => {
    it.each([
      ['쌍점 뒤가 공백이 아닌 것(시각)', '*   The branch opens at 10:30 on weekdays[p.1].'],
      ['쌍점 뒤가 공백이 아닌 것(주소)', '*   See https://example.org/help for details[p.2].'],
      ['쌍점이 없는 문장', '*   Loans rose by a fifth[p.1].'],
      ['쌍점이 인용 안에만 있는 것(문서명에 쌍점이 든 교차 문서 인용)', '*   Loans rose by a fifth [Lecture 4: Heat p.3] in the autumn.'],
      ['앞부분이 60자를 넘는 것', '*   Members who borrowed at least one digital title during the previous year: 8,400[p.2].'],
      ['앞부분에 글자가 없는 것', '*   : 8,400[p.2].'],
      ['앞부분에 굵은 글씨가 섞인 것', '*   The **median** wait: 19 days[p.4].'],
    ])('%s', (_name, item) => {
      const t = parseSummaryToTree(md('Main content:', item));
      expect(titles(t)).toEqual(['Main content']);
      expect(t[0]!.children).toEqual([]);
    });

    // QA36: 쌍점이 인라인 코드 안에 있으면 라벨의 끝이 아니다 — 종전에는 `` `timeout `` 처럼 백틱 하나가 남은 제목이 됐다.
    it('쌍점이 인라인 코드 안에만 있는 항목', () => {
      const t = parseSummaryToTree(md(
        'Main content:',
        '*   `timeout: 30s` is the default for every call[p.1].',
        '*   `retries: 2` applies to idempotent calls[p.2].',
      ));
      expect(titles(t)).toEqual(['Main content']);
      expect(t[0]!.children).toEqual([]);
    });

    it('인라인 코드 뒤의 쌍점은 라벨의 끝이다', () => {
      const t = parseSummaryToTree(md('Main content:', '*   `timeout: 30s`: The default for every call[p.1].', '*   `retries`: Two for idempotent calls[p.2].'));
      expect(titles(t[0]!.children)).toEqual(['timeout: 30s', 'retries']);
    });

    // QA36: 묻고 답하기 꼴(`Q: …` · `A: …`)의 글자 하나는 주제가 아니다. 한글 · 한자 한 글자 용어(`열` · `일`)는 주제다.
    it('라틴 글자 하나뿐인 앞부분(Q · A)', () => {
      const t = parseSummaryToTree(md('FAQ:', '*   Q: How long can I borrow an e-book?', '*   A: For 21 days[p.5].'));
      expect(titles(t)).toEqual(['FAQ']);
      expect(t[0]!.children).toEqual([]);
    });

    it('한 글자 용어는 라벨이다 — 라틴 글자 하나만 뺀다', () => {
      const t = parseSummaryToTree(md('용어:', '- 열: 온도 차이로 이동하는 에너지[p.1].', '- 일: 힘이 물체를 옮긴 양[p.2].'));
      expect(titles(t[0]!.children)).toEqual(['열', '일']);
    });

    // QA36: `*   ` 목록 안에 4칸 들여 쓴 코드 펜스는 펜스다 — 종전에는 펜스로 보지 않아 YAML 의 `- name: Checkout` 이 라벨이 됐다.
    it('목록 안에 들여 쓴 코드 펜스 속의 항목', () => {
      const t = parseSummaryToTree(md(
        'Main content:',
        '*   Workflow setup:',
        '    ```yaml',
        '    - name: Checkout',
        '      uses: actions/checkout@v4',
        '    - name: Build',
        '      run: npm ci',
        '    ```',
        '*   Rate limits: 120 requests per minute [p.3].',
      ));
      expect(titles(t[0]!.children)).toEqual(['Workflow setup', 'Rate limits']);
      expect(t[0]!.children[0]!.children).toEqual([]);
    });

    // 평문 항목들 사이에 쌍점이 든 문장이 하나 끼어 있으면 그것은 주제가 아니라 문장이다(표본: "Growth was attributed to three factors: …").
    it('형제 항목의 절반이 안 되면 본문이 딸린 라벨은 읽지 않는다', () => {
      const t = parseSummaryToTree(md(
        'Main content:',
        '*   Loans rose by a fifth[p.1].',
        '*   Growth had three causes: the app, the challenge and the budget[p.1].',
        '*   Audiobook loans grew too[p.1].',
      ));
      expect(titles(t)).toEqual(['Main content']);
      expect(t[0]!.children).toEqual([]);
    });

    it('형제 항목의 절반 이상이면 읽는다', () => {
      const t = parseSummaryToTree(md(
        'Examples:',
        '*   App usage: 61 percent of loans came through the app[p.2].',
        '*   Loans peaked in August[p.3].',
      ));
      expect(titles(t[0]!.children)).toEqual(['App usage']);
    });

    it('절반은 목록마다 따로 센다 — 구획이 바뀌면 새 목록이다', () => {
      const t = parseSummaryToTree(md(
        'Key concepts:',
        '*   Active member: A member who borrowed a title[p.2].',
        '',
        'Main content:',
        '*   Loans rose by a fifth[p.1].',
        '*   Audiobook loans grew too[p.1].',
        '*   Waiting times fell[p.4].',
      ));
      expect(titles(t[0]!.children)).toEqual(['Active member']);
    });

    it('본문 없이 쌍점으로 끝난 항목은 형제가 모두 문장이어도 읽는다 — 아래 항목들의 상위다', () => {
      const t = parseSummaryToTree(md(
        'Main content:',
        '*   Heat capacity depends on the process[p.3].',
        '*   Work is the area under the curve[p.2].',
        '*   Four special processes are defined:',
        '    *   Isochoric: The volume is constant[p.4].',
        '    *   Isobaric: The pressure is constant[p.4].',
      ));
      expect(titles(t[0]!.children)).toEqual(['Four special processes are defined']);
      expect(titles(t[0]!.children[0]!.children)).toEqual(['Isochoric', 'Isobaric']);
    });
  });

  describe('굵은 구조가 있으면 물러난다', () => {
    it('굵은 구획이 있는 요약에서는 꾸밈 없는 구획 이름도 라벨도 읽지 않는다 — 종전 트리 그대로', () => {
      const t = parseSummaryToTree(md(
        '**핵심 개념**',
        '- 내부 에너지: 분자들의 총 에너지[p.1].',
        '- 열: 온도 차이로 이동하는 에너지[p.1].',
        '',
        '참고:',
        '- 값은 바뀔 수 있다[p.2].',
      ));
      expect(titles(t)).toEqual(['핵심 개념']);
      expect(t[0]).toMatchObject({ page: 1, children: [] });
    });

    // 표본(gemma4:e2b · 영어 · 기술 문서 3/3): 구획 이름은 맨 글씨인데 그 아래 번호 목록의 라벨만 굵다.
    // 굵은 구획이 없으니 구획 이름은 읽고, 굵은 라벨이 있으니 굵지 않은 `이름: 본문` 은 본문으로 둔다.
    it('굵은 라벨만 있는 요약에서는 꾸밈 없는 구획 이름을 읽어 그 라벨들의 상위로 삼는다', () => {
      const t = parseSummaryToTree(md(
        'Key concepts:',
        '*   API key: Needed for every call [p.1].',
        '',
        'Main content:',
        '1.  **Overview**: JSON over HTTPS [p.1].',
        '2.  **Rate limits**: 120 requests per minute [p.3].',
      ));
      expect(titles(t)).toEqual(['Key concepts', 'Main content']);
      expect(t[0]).toMatchObject({ page: 1, children: [] });
      expect(titles(t[1]!.children)).toEqual(['Overview', 'Rate limits']);
    });

    // QA36: 굵은 라벨 요약의 머리말 줄이 유일한 루트가 됐다(v1.13.1 은 라벨들이 루트였다). 대화체 제거를 통과하는 머리말들이다.
    it.each([
      '다음은 문서의 핵심 내용입니다:',
      '다음은 주요 내용입니다:',
      '이 문서의 주요 내용은 다음과 같습니다:',
      'Here is a summary of the key points from the document:',
      'Here are the key points:',
    ])('굵은 라벨 목록 바로 위의 첫 줄은 머리말이다 — 구획으로 읽지 않는다: %s', (preamble) => {
      const t = parseSummaryToTree(md(preamble, '', '- **속도 제한**: 분당 120개[p.2].', '- **인증**: 키가 필요하다[p.1].'));
      expect(titles(t)).toEqual(['속도 제한', '인증']);
      expect(t.map((n) => n.page)).toEqual([2, 1]);
    });

    it('요약 끝에 앱의 표식이 붙어도 머리말이다 — 표식은 구획을 세지 않는다', () => {
      const t = parseSummaryToTree(md(
        '다음은 문서의 핵심 내용입니다:', '', '- **속도 제한**: 분당 120개[p.2].', '- **인증**: 키가 필요하다[p.1].', '',
        '[알림 — 이 요약은 2-4 페이지만 대상으로 합니다]',
        '[알림 — 입력이 모델이 한 번에 다룰 수 있는 분량을 넘어, 일부를 놓친 채 작성된 요약입니다. 앞부분 내용이나 인용이 빠졌을 수 있습니다]',
      ));
      expect(titles(t)).toEqual(['속도 제한', '인증']);
    });

    it('제목 헤딩 하나 아래의 머리말도 같다 — 첫 줄은 헤딩 뒤에서 센다', () => {
      const t = parseSummaryToTree(md('## 문서 요약', '', 'Here are the key points:', '1.  **Overview**: JSON over HTTPS [p.1].', '2.  **Rate limits**: 120 requests per minute [p.3].'));
      expect(titles(t)).toEqual(['문서 요약']);
      expect(titles(t[0]!.children)).toEqual(['Overview', 'Rate limits']);
    });

    it('꾸밈 없는 구획이 둘 이상이면 첫 줄도 구획이다 — 굵은 라벨이 첫 구획 아래에 있어도', () => {
      const t = parseSummaryToTree(md(
        'Key concepts:', '1.  **API key**: Needed for every call [p.1].', '',
        'Main content:', '1.  **Overview**: JSON over HTTPS [p.1].',
      ));
      expect(titles(t)).toEqual(['Key concepts', 'Main content']);
      expect(titles(t[0]!.children)).toEqual(['API key']);
    });

    it('첫 줄이 아닌 꾸밈 없는 구획은 머리말이 아니다', () => {
      const t = parseSummaryToTree(md('The API is versioned by date.', '', 'Key points:', '- **Rate limits**: 120 requests per minute [p.3].'));
      expect(titles(t)).toEqual(['Key points']);
      expect(titles(t[0]!.children)).toEqual(['Rate limits']);
    });

    it('라벨이 꾸밈 없으면 첫 줄도 구획이다 — 영어 꾸밈 없는 요약의 트리는 그대로', () => {
      const t = parseSummaryToTree(md('Key concepts:', '*   Active member: A member who borrowed a title[p.2].'));
      expect(titles(t)).toEqual(['Key concepts']);
      expect(titles(t[0]!.children)).toEqual(['Active member']);
    });

    // 긴 문서: 파트별 요약은 굵게 쓰고 통합 요약만 맨 글씨로 쓴 경우. 읽지 않는 앞쪽의 꾸밈이 뒤쪽을 막으면 안 된다.
    it('제목 하나 앞쪽(파트별 요약)의 굵은 글씨는 뒤쪽 판정에 끼지 않는다', () => {
      const t = parseSummaryToTree(md(
        '**Part section**', '- **Part label**: From a part summary[p.1].', '', '---', '',
        '## Integrated Summary', '',
        'Key concepts',
        '*   Network trend: Visits rose across the network[p.3].',
      ));
      expect(titles(t)).toEqual(['Integrated Summary']);
      expect(titles(t[0]!.children)).toEqual(['Key concepts']);
      expect(titles(t[0]!.children[0]!.children)).toEqual(['Network trend']);
    });

    it('헤딩이 둘 이상이면 종전대로 헤딩만 읽는다', () => {
      const t = parseSummaryToTree(md('## Overview', '', 'Key concepts:', '*   Term: Meaning[p.1].', '', '## Conclusion', '', 'Key points:', '*   Point[p.2].'));
      expect(titles(t)).toEqual(['Overview', 'Conclusion']);
      expect(t.every((n) => n.children.length === 0)).toBe(true);
    });
  });

  it('미닫힌 코드펜스가 그 뒤의 구조를 삼키지 않는다', () => {
    const t = parseSummaryToTree(md('Before:', '*   Item[p.1].', '', '```', 'code', '', 'After:', '*   Label: text[p.2].'));
    expect(titles(t)).toEqual(['Before', 'After']);
    expect(titles(t[1]!.children)).toEqual(['Label']);
  });

  // QA36: 긴 공백이 든 줄 하나가 이차 시간이었다 — 꼬리 다듬기(`/[\s:：]+$/`)가 공백 자리마다 공백을 끝까지 훑었다.
  // v1.13.2 부터 모든 비목록 줄이 길이 검사보다 먼저 그것을 거쳐 8만 칸에 3.8초, 마인드맵을 보는 중이면 150ms 마다 재파싱이다.
  it('입력에 비례하는 시간에 끝난다', () => {
    const big = Array.from({ length: 4000 }, (_, i) => (i % 5 === 0 ? `Section ${i}:` : `*   Label ${i}: ${'a'.repeat(60)}[p.${(i % 90) + 1}].`))
      .concat(`Key concepts${' '.repeat(80000)}end`)
      .join('\n');
    const t0 = performance.now();
    const t = parseSummaryToTree(big);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(t).toHaveLength(800);
    expect(t[0]!.children).toHaveLength(4);
  });
});

// QA36: 꼬리를 정규식으로 다듬던 자리들이 긴 공백에서 이차(헤딩은 삼차) 시간이었다. 결과는 그대로여야 한다.
describe('긴 공백이 든 한 줄 — 입력에 비례하는 시간에, 종전과 같은 트리로', () => {
  const titles = (nodes: ReturnType<typeof parseSummaryToTree>): string[] => nodes.map((n) => n.title);

  it.each([
    ['꾸밈 없는 줄', `Key concepts${' '.repeat(80000)}end`, []],
    ['공백과 탭이 번갈아 든 줄', `x${' \t'.repeat(50000)})`, []],
    ['굵은 줄 안의 공백', `**Key${' '.repeat(80000)}concepts**`, ['Key concepts']],
    ['굵은 라벨 안의 공백', `- **Key${' '.repeat(80000)}concepts**: body`, ['Key concepts']],
    // 헤딩의 닫는 `#` 꼬리(`\s*#*\s*$`)는 공백 자리마다 두 번 되짚어 삼차였다 — 4천 칸에 9초.
    ['헤딩 제목 안의 공백', `# a${' '.repeat(4000)}b`, ['a b']],
    ['헤딩 끝의 긴 공백과 닫는 #', `# 제목${' '.repeat(80000)}##${' '.repeat(80000)}`, ['제목']],
  ])('%s', (_name, line, expected) => {
    const t0 = performance.now();
    const t = parseSummaryToTree(line);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(titles(t)).toEqual(expected);
  });

  // 헤딩 판정을 정규식에서 앞뒤로 걷는 코드로 옮겼다 — 종전 정규식을 기준 삼아 짧은 줄을 전부 대 본다.
  // 글자는 판정이 갈리는 종류 하나씩: 칸 공백(앞 들여쓰기는 이것만) · 탭(다른 공백) · `#` · 글자 · `\r`(공백이지만 `.` 이 받지 않는다).
  it('헤딩 판정은 종전 정규식과 같다 — 7자 이하의 모든 줄', () => {
    const OLD_ATX = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
    const alphabet = [' ', '\t', '#', 'a', '\r'];
    let lines = [''];
    const mismatches: string[] = [];
    for (let len = 0; len <= 7; len++) {
      for (const line of lines) {
        const m = OLD_ATX.exec(line);
        const expected = m ? [{ level: m[1]!.length, title: m[2]!.replace(/\s+/g, ' ').trim() }] : [];
        const actual = parseSummaryToTree(line).map((n) => ({ level: n.level, title: n.title }));
        if (JSON.stringify(actual) !== JSON.stringify(expected) && mismatches.length < 5) mismatches.push(JSON.stringify(line));
      }
      if (len < 7) lines = lines.flatMap((l) => alphabet.map((c) => l + c));
    }
    expect(mismatches).toEqual([]);
  });
});
