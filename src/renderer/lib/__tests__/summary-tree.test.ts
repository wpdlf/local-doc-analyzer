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
