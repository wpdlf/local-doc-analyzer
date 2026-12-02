// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { openZip } from '../zip';
import { createHwpxExtractor } from '../hwpx';
import { createImageFitter } from '../image-fit';
import type { ZipIndex } from '../types';

const NS = 'xmlns:hs="urn:hs" xmlns:hp="urn:hp" xmlns:hc="urn:hc" xmlns:hh="urn:hh"';
const PKG = 'application/hwpml-package+xml';

function zipOf(files: Record<string, string | Uint8Array>): ZipIndex {
  const e: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) e[k] = typeof v === 'string' ? strToU8(v) : v;
  const u8 = zipSync(e);
  return openZip(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer);
}

/** 섹션 XML 배열 → 최소 HWPX 패키지. spine 에 header 와 스크립트를 섞어 실물처럼 만든다. */
export function hwpx(sections: string[], opts: { header?: string; extra?: Record<string, string | Uint8Array>; manifestItems?: string } = {}) {
  const items = sections.map((_, i) => `<opf:item id="section${i}" href="Contents/section${i}.xml" media-type="application/xml"/>`).join('');
  const spine = sections.map((_, i) => `<opf:itemref idref="section${i}"/>`).join('');
  const files: Record<string, string | Uint8Array> = {
    mimetype: 'application/hwp+zip',
    'META-INF/container.xml': `<container><rootfiles><rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/><rootfile full-path="Contents/content.hpf" media-type="${PKG}"/></rootfiles></container>`,
    'Contents/content.hpf': `<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${items}<opf:item id="script" href="Scripts/headerScripts" media-type="application/x-javascript"/>${opts.manifestItems ?? ''}</opf:manifest><opf:spine><opf:itemref idref="header"/>${spine}<opf:itemref idref="script"/></opf:spine></opf:package>`,
    'Contents/header.xml': opts.header ?? `<hh:head ${NS}/>`,
    'Preview/PrvText.txt': '잘린 미리보기',
    ...opts.extra,
  };
  sections.forEach((s, i) => { files[`Contents/section${i}.xml`] = s; });
  return zipOf(files);
}

export const sec = (paras: string) => `<hs:sec ${NS}>${paras}</hs:sec>`;

const P_DEFAULTS = { paraPrIDRef: '0', styleIDRef: '0', pageBreak: '0', columnBreak: '0' } as const;

/**
 * 최상위 문단 조립기. 기본 속성에 `override` 를 **병합**한다 — 같은 이름은 override 값이
 * 이기고, 결과 태그에 그 이름은 정확히 한 번만 나온다.
 *
 * fix-round2(리뷰 지적): 이전 판은 override 를 문자열로 받아 기본값과 나란히 이어붙였는데,
 * 그러면 `paraPrIDRef="5"` 를 넘겨도 결과 태그에 `paraPrIDRef` 가 **두 번**(override 값 +
 * 기본값) 남는다. 이는 XML well-formedness 위반(중복 속성)이라 표준을 따르는 파서(Chromium
 * DOMParser 등)라면 parsererror → DOC_CORRUPT 가 나야 하는 입력이다. 이전 수정은 순서를
 * 뒤집어 "먼저 나오는 쪽이 이긴다"는 happy-dom(20.10.6 · 21.0.4)의 관용(중복을 parsererror 없이 받고
 * 첫 값만 남김)에 기대는 우회였다 — happy-dom 이 나중 값을 채택하도록 바뀌면 오버라이드가
 * 거꾸로 뒤집혀 "글상자 안 문단은 제목이 되지 않는다" 같은 테스트가 **우연히** 통과하는
 * 거짓 양성이 된다. 애초에 중복 자체를 만들지 않는 쪽(객체 병합)으로 고친다.
 */
export const p = (inner: string, override: Record<string, string> = {}): string => {
  const attrs = { ...P_DEFAULTS, ...override };
  const attrStr = Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ');
  return `<hp:p ${attrStr}>${inner}</hp:p>`;
};
export const run = (inner: string) => `<hp:run charPrIDRef="0">${inner}</hp:run>`;
export const t = (text: string) => `<hp:t>${text}</hp:t>`;

const x = createHwpxExtractor();
const extract = (zip: ZipIndex) => x.extract(zip, { extractImages: false });

// fix-round2 회귀 가드: p() 가 다시 문자열 접합(중복 속성)으로 퇴행하면 여기서 잡는다 —
// 프로덕션 파서(happy-dom)의 중복-허용 관용에 기대지 않고, 조립기가 만드는 문자열 자체를 본다.
describe('p() 조립기 — 속성은 병합되고 중복되지 않는다', () => {
  it('override 가 있어도 각 속성명이 정확히 한 번만 나온다', () => {
    const xml = p('', { pageBreak: '1', paraPrIDRef: '5' });
    expect((xml.match(/pageBreak="/g) ?? []).length).toBe(1);
    expect((xml.match(/paraPrIDRef="/g) ?? []).length).toBe(1);
    expect(xml).toContain('pageBreak="1"');
    expect(xml).toContain('paraPrIDRef="5"');
  });

  it('override 가 없으면 기본값 그대로, 역시 중복이 없다', () => {
    const xml = p('');
    expect((xml.match(/pageBreak="/g) ?? []).length).toBe(1);
    expect(xml).toContain('pageBreak="0"');
  });
});

describe('hwpx — 판별·섹션', () => {
  it('mimetype 으로 판별한다', () => {
    expect(x.sniff(hwpx([sec(p(run(t('a'))))]))).toBe(true);
    expect(x.sniff(zipOf({ mimetype: 'application/epub+zip' }))).toBe(false);
  });

  it('spine 의 header·스크립트는 본문이 아니다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('본문'))))]));
    expect(doc.units).toEqual(['본문']);
    expect(doc.unitKind).toBe('page');
  });

  it('두 번째 섹션은 새 쪽에서 시작한다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('일')))), sec(p(run(t('이'))))]));
    expect(doc.units).toEqual(['일', '이']);
  });

  it('Preview/PrvText.txt 를 쓰지 않는다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('진짜 본문'))))]));
    expect(doc.units.join('')).not.toContain('잘린 미리보기');
  });
});

describe('hwpx — 문단 텍스트', () => {
  it('hp:p/@pageBreak="1" 만 쪽나눔 — 표의 pageBreak="CELL" 은 아니다', async () => {
    const tbl = `<hp:tbl rowCnt="1" colCnt="1" pageBreak="CELL"><hp:tr><hp:tc><hp:subList>${p(run(t('셀')))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`;
    const doc = await extract(hwpx([sec(p(run(t('앞'))) + p(run(tbl)) + p(run(t('뒤')), { pageBreak: '1' }))]));
    expect(doc.units).toHaveLength(2);
    expect(doc.units[1]).toBe('뒤');
  });

  it('hp:t 의 혼합 내용: lineBreak·tab·특수 공백, markpen 무시, 공백만 있는 런을 지우지 않는다', async () => {
    const body = run(`<hp:t>가<hp:lineBreak/>나<hp:markpenBegin/>다<hp:markpenEnd/><hp:tab/>라<hp:nbSpace/>마<hp:hyphen/>바</hp:t>`) + run(t(' ')) + run(t('사'));
    const doc = await extract(hwpx([sec(p(body))]));
    expect(doc.units[0]).toBe('가\n나다\t라 마-바 사');
  });

  it('shapeComment·머리말·꼬리말·쪽 번호는 본문이 아니다', async () => {
    const noise = run(`<hp:ctrl><hp:footer><hp:subList>${p(run('<hp:ctrl><hp:autoNum numType="PAGE"/></hp:ctrl>' + t('- 꼬리 -')))}</hp:subList></hp:footer></hp:ctrl>`)
      + run(`<hp:rect><hp:shapeComment>사각형입니다.</hp:shapeComment></hp:rect>`)
      + run(`<hp:pic><hp:shapeComment>그림입니다. 원본 그림의 이름: secret.png</hp:shapeComment><hc:img binaryItemIDRef="image1"/></hp:pic>`);
    const doc = await extract(hwpx([sec(p(run(t('본문')) + noise))]));
    expect(doc.units[0]).toBe('본문');
  });

  // 비공허 증명: 위 테스트의 shapeComment 는 원문처럼 hp:t 없는 평문이라, SKIPPED 에서
  // 'shapeComment' 를 지워도(뮤테이션) 이 자리는 안 걸린다(tText 는 hp:t 요소에서만 모으므로).
  // hp:rect(따로 처리하지 않는 컨테이너) 안 shapeComment 에 실제 hp:t 를 넣어 서브트리 스킵
  // 자체가 지켜지는지 직접 본다.
  it('shapeComment 안에 실제 hp:t 가 있어도 서브트리째 건너뛴다', async () => {
    const leak = run(`<hp:rect><hp:shapeComment><hp:t>사각형 설명 유출</hp:t></hp:shapeComment></hp:rect>`);
    const doc = await extract(hwpx([sec(p(run(t('본문')) + leak))]));
    expect(doc.units[0]).toBe('본문');
  });

  it('표가 런 사이에 끼면 앞 텍스트·표·뒤 텍스트가 순서대로 블록이 된다', async () => {
    const tbl = `<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p(run(t('셀')))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`;
    const doc = await extract(hwpx([sec(p(run(t('앞') + tbl + t('뒤'))))]));
    expect(doc.units[0]!.indexOf('앞')).toBeLessThan(doc.units[0]!.indexOf('셀'));
    expect(doc.units[0]!.indexOf('셀')).toBeLessThan(doc.units[0]!.indexOf('뒤'));
  });

  it('글상자(drawText) 텍스트를 잃지 않고 호스트 문단 뒤에 둔다', async () => {
    const box = run(`<hp:rect><hp:drawText><hp:subList>${p(run(t('상자 제목')))}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await extract(hwpx([sec(p(run(t('호스트')) + box) + p(run(t('다음'))))]));
    expect(doc.units[0]).toBe('호스트\n\n상자 제목\n\n다음');
  });
});

/** 실물 OWPML 형태의 수식 개체 — 스크립트 앞에 크기·위치·shapeComment("수식입니다.")가 온다. */
const eq = (script: string) => `<hp:equation id="1" version="Equation Version 60" baseLine="85" textColor="#000000" baseUnit="1000" lineMode="CHAR" font="HYhwpEQ"><hp:sz width="1000" height="1000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>수식입니다.</hp:shapeComment><hp:script>${script}</hp:script></hp:equation>`;

describe('hwpx — 수식(hp:equation)', () => {
  it('수식 스크립트를 본문 흐름 안에 [수식: …] 으로 남긴다 — shapeComment 는 새지 않는다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('넓이는 ')) + run(eq('{a} over {b}')) + run(t(' 이다'))))]));
    expect(doc.units[0]).toBe('넓이는 [수식: {a} over {b}] 이다');
  });

  it('앞뒤 글자에 공백이 없으면 수식 양옆에 한 칸씩 띄운다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('값은')) + run(eq('x^2')) + run(t('이다'))))]));
    expect(doc.units[0]).toBe('값은 [수식: x^2] 이다');
  });

  it('스크립트의 줄바꿈·연속 공백은 한 칸으로 접는다', async () => {
    const doc = await extract(hwpx([sec(p(run(eq('matrix{1 &amp; 2 #\n   3 &amp; 4}'))))]));
    expect(doc.units[0]).toBe('[수식: matrix{1 & 2 # 3 & 4}]');
  });

  it('빈 스크립트는 아무것도 남기지 않는다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('본문')) + run(eq('   '))))]));
    expect(doc.units[0]).toBe('본문');
  });

  it('수식만 있는 문단도 본문이 된다 — DOC_NO_TEXT 가 아니다', async () => {
    const doc = await extract(hwpx([sec(p(run(eq('E = mc^2'))))]));
    expect(doc.units[0]).toBe('[수식: E = mc^2]');
  });

  it('표 셀 안의 수식도 남는다', async () => {
    const tbl = `<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p(run(eq('sqrt {2}')))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`;
    const doc = await extract(hwpx([sec(p(run(tbl)))]));
    expect(doc.units[0]).toContain('[수식: sqrt {2}]');
  });

  it('글상자 안의 수식도 남는다', async () => {
    const box = run(`<hp:rect><hp:drawText><hp:subList>${p(run(eq('alpha + beta')))}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await extract(hwpx([sec(p(run(t('호스트')) + box))]));
    expect(doc.units[0]).toBe('호스트\n\n[수식: alpha + beta]');
  });

  it('중첩 상한을 넘은 평문 폴백에서도 수식을 잃지 않는다', async () => {
    let cellContent = p(run(eq('깊은수식')));
    for (let i = 0; i < 18; i++) {
      cellContent = p(run(`<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${cellContent}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`));
    }
    const doc = await extract(hwpx([sec(cellContent)]));
    const all = doc.units.join('\n');
    expect(all).toContain('[수식: 깊은수식]');
    expect(all).not.toContain('수식입니다.');
  });
});

// QA36(Low): 글자 겹침(hp:compose)의 글자는 composeText 속성에, 덧말(hp:dutmal)의 본말은 hp:mainText 에 있어
// hp:t 만 모으는 읽기에서 통째로 빠졌다(.hwp 의 tcps · tdut 와 같은 결함).
describe('hwpx — 글자 겹침 · 덧말 (QA36)', () => {
  const compose = (text: string) => `<hp:compose circleType="SHAPE_CIRCLE" charSz="-3" composeType="SPREAD" charPrCnt="10" composeText="${text}"><hp:charPr prIDRef="4294967295"/><hp:charPr prIDRef="4294967295"/></hp:compose>`;
  const dutmal = (main: string, sub: string) => `<hp:dutmal posType="TOP" szRatio="0" option="4" styleIDRef="0" align="CENTER"><hp:mainText>${main}</hp:mainText><hp:subText>${sub}</hp:subText></hp:dutmal>`;

  it('글자 겹침의 composeText 를 그 자리에 남긴다 — 공백은 지운다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('제')) + run(compose('○ 1')) + run(t('조'))))]));
    expect(doc.units[0]).toBe('제○1조');
  });

  it('덧말은 본말을 그 자리에 남기고 덧말(작은 글자)은 싣지 않는다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('이 ')) + run(dutmal('漢字', '한자')) + run(t(' 표기'))))]));
    expect(doc.units[0]).toBe('이 漢字 표기');
  });

  it('깊이 상한을 넘은 평문 폴백에서도 잃지 않는다 — 셀 안 표(plainText) · 글상자 안 글상자(plainTextWithPics)', async () => {
    const inner = p(run(t('깊은 ')) + run(dutmal('본말', '작은글자')) + run(compose('3')));
    let cellContent = inner;
    for (let i = 0; i < 18; i++) {
      cellContent = p(run(`<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${cellContent}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`));
    }
    let boxContent = inner;
    for (let i = 0; i < 18; i++) boxContent = p(run(`<hp:rect><hp:drawText><hp:subList>${boxContent}</hp:subList></hp:drawText></hp:rect>`));
    for (const doc of [cellContent, boxContent]) {
      const all = (await extract(hwpx([sec(doc)]))).units.join('\n');
      expect(all).toContain('본말');
      expect(all).toContain('3');
      expect(all).not.toContain('작은글자');
    }
  });
});

describe('hwpx — 제목·실패 계약', () => {
  const header = `<hh:head ${NS}><hh:paraPr id="5"><hh:heading type="OUTLINE" level="0"/></hh:paraPr></hh:head>`;

  it('paraPrIDRef 가 개요 paraPr 를 가리키면 제목', async () => {
    const doc = await extract(hwpx([sec(p(run(t('1. 개요')), { paraPrIDRef: '5' }) + p(run(t('본문'))))], { header }));
    expect(doc.headings).toEqual([{ level: 1, title: '1. 개요', unitIndex: 0 }]);
  });

  it('글상자 안 문단은 제목이 되지 않는다', async () => {
    const box = run(`<hp:rect><hp:drawText><hp:subList>${p(run(t('상자')), { paraPrIDRef: '5' })}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await extract(hwpx([sec(p(run(t('호스트')) + box))], { header }));
    expect(doc.headings).toEqual([]);
  });

  it('manifest 에 encryption-data 가 있으면 DOC_ENCRYPTED', async () => {
    const enc = '<odf:manifest xmlns:odf="urn:odf"><odf:file-entry><odf:encryption-data/></odf:file-entry></odf:manifest>';
    await expect(extract(hwpx([sec(p(run(t('a'))))], { extra: { 'META-INF/manifest.xml': enc } }))).rejects.toMatchObject({ code: 'DOC_ENCRYPTED' });
  });

  it('섹션이 XML 이 아니면 DOC_CORRUPT — 빈 문서로 돌려주지 않는다', async () => {
    await expect(extract(hwpx(['\u0000binary']))).rejects.toMatchObject({ code: 'DOC_CORRUPT' });
  });

  it('본문이 전부 비면 DOC_NO_TEXT', async () => {
    await expect(extract(hwpx([sec(p(run(t(''))))]))).rejects.toMatchObject({ code: 'DOC_NO_TEXT' });
  });

  it('spine 에서 섹션을 못 찾으면 Contents/sectionN.xml 을 번호순으로', async () => {
    const zip = zipOf({
      mimetype: 'application/hwp+zip',
      'META-INF/container.xml': `<container><rootfiles><rootfile full-path="Contents/content.hpf" media-type="${PKG}"/></rootfiles></container>`,
      'Contents/content.hpf': '<opf:package xmlns:opf="urn:opf"><opf:manifest/><opf:spine/></opf:package>',
      'Contents/section10.xml': sec(p(run(t('열')))),
      'Contents/section2.xml': sec(p(run(t('둘')))),
    });
    expect((await extract(zip)).units).toEqual(['둘', '열']);
  });
});

describe('hwpx 표 (실물: 가려진 칸은 XML 에 없다)', () => {
  const tc = (row: number, col: number, text: string, rowSpan = 1, colSpan = 1) =>
    `<hp:tc><hp:subList>${p(run(t(text)))}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/><hp:cellSz width="1" height="1"/></hp:tc>`;
  const tbl = (rows: number, cols: number, trs: string[]) => `<hp:tbl rowCnt="${rows}" colCnt="${cols}" pageBreak="CELL">${trs.map((r) => `<hp:tr>${r}</hp:tr>`).join('')}</hp:tbl>`;

  it('세로 병합으로 가려진 칸이 없어도 열이 밀리지 않는다 — 분류 텍스트는 아래 행에 복사', async () => {
    const table = tbl(2, 3, [tc(0, 0, '분류', 2) + tc(0, 1, '항목') + tc(0, 2, '값'), tc(1, 1, '달성률') + tc(1, 2, '100%')]);
    const doc = await extract(hwpx([sec(p(run(table)))]));
    expect(doc.units[0]).toBe('| 분류 | 항목 | 값 |\n| --- | --- | --- |\n| 분류 | 달성률 | 100% |');
  });

  it('가로 병합은 첫 칸에만 텍스트', async () => {
    const table = tbl(2, 2, [tc(0, 0, '머리', 1, 2), tc(1, 0, 'a') + tc(1, 1, 'b')]);
    const doc = await extract(hwpx([sec(p(run(table)))]));
    expect(doc.units[0]).toBe('| 머리 |  |\n| --- | --- |\n| a | b |');
  });

  it('셀 안의 표는 평탄화한다(행 "; ", 칸 " / ")', async () => {
    const inner = tbl(2, 2, [tc(0, 0, 'i1') + tc(0, 1, 'i2'), tc(1, 0, 'i3') + tc(1, 1, 'i4')]);
    const outer = tbl(1, 1, [`<hp:tc><hp:subList>${p(run(t('밖') + inner))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`]);
    const doc = await extract(hwpx([sec(p(run(outer)))]));
    expect(doc.units[0]).toContain('밖');
    expect(doc.units[0]).toContain('i1 / i2; i3 / i4');
  });

  // QA35(Important): 열 상한(256)이 행에도 걸려 257행째부터 조용히 잘렸다.
  it('256 행을 넘는 표도 모든 행이 본문에 남는다', async () => {
    const trs = Array.from({ length: 300 }, (_, r) => tc(r, 0, `행${r}`) + tc(r, 1, `값${r}`));
    const doc = await extract(hwpx([sec(p(run(tbl(300, 2, trs))))]));
    const text = doc.units.join('\n');
    expect(text).toContain('| 행299 | 값299 |');
    expect(text.split('\n').filter((l) => l.startsWith('| 행')).length).toBe(300);
  });

  // R18: 선언값(rowCnt/colCnt)은 셀이 실제로 차지하는 범위를 넘지 못한다 — 빈 쓰레기 행·열을 만들지 않는다.
  it('rowCnt/colCnt 가 병리 값이어도 셀이 차지하는 크기로 만든다', async () => {
    const doc = await extract(hwpx([sec(p(run(tbl(100000, 1e9, [tc(0, 0, 'a') + tc(0, 1, 'b'), tc(1, 0, 'c') + tc(1, 1, 'd')]))))]));
    expect(doc.units[0]).toBe('| a | b |\n| --- | --- |\n| c | d |');
  });

  it('병리적 rowSpan 은 선언값 안에서만 믿는다 — 빈 행을 만들지 않는다', async () => {
    const doc = await extract(hwpx([sec(p(run(tbl(2, 1, [tc(0, 0, 'a', 1e6), '']))))]));
    expect(doc.units[0]).toBe('| a |\n| --- |\n| a |');
  });

  it('셀 좌표가 병리 값이면 열은 256 으로 자르고 넘친 셀은 평문 행으로 남긴다', async () => {
    const doc = await extract(hwpx([sec(p(run(tbl(1, 1e9, [tc(0, 0, 'a') + tc(0, 5000, '먼 칸')]))))]));
    const lines = doc.units[0]!.split('\n');
    expect(lines[0]!.split('|').length - 2).toBe(256);
    expect(lines[2]!.startsWith('| 먼 칸 |')).toBe(true);
  });

  it('선언값보다 셀이 많으면(손상) 셀을 버리지 않는다', async () => {
    const doc = await extract(hwpx([sec(p(run(tbl(1, 1, [tc(0, 0, 'a'), tc(1, 0, 'b')]))))]));
    expect(doc.units[0]).toBe('| a |\n| --- |\n| b |');
  });

  // QA36(Important): 셀 (0,0)·(780,255) 둘뿐인 표가 781×256 격자가 되어 1.5KB HWPX 가 6,030만 자였다.
  it('셀이 덮는 칸에 비해 지나치게 넓은 성긴 표는 격자로 부풀리지 않는다 — 두 셀 내용은 남는다', async () => {
    const sparse = tbl(781, 256, [tc(0, 0, '처음'), tc(780, 255, '끝')]);
    const doc = await extract(hwpx([sec(p(run(Array.from({ length: 30 }, () => sparse).join(''))))]));
    const all = doc.units.join('\n');
    expect(all.length).toBeLessThan(500_000);
    expect(all.match(/처음/g)).toHaveLength(30);
    expect(all.match(/끝/g)).toHaveLength(30);
  });

  it('문서 전체 격자 칸 예산 — 큰 병합 셀 표가 많으면 표마다 상한 안이어도 DOC_TOO_LARGE', async () => {
    const big = tbl(781, 256, [tc(0, 0, '칸', 781, 256)]); // 표 하나 = 칸 ~20만
    await expect(extract(hwpx([sec(p(run(Array.from({ length: 6 }, () => big).join(''))))]))).rejects.toMatchObject({ code: 'DOC_TOO_LARGE' });
    await expect(extract(hwpx([sec(p(run(big + big)))]))).resolves.toBeDefined();
  });

  // fix-round1(리뷰 지적): MAX_NEST_DEPTH(16) 를 넘는 중첩은 구조를 포기하더라도 텍스트는
  // 잃지 않아야 한다(docx.ts containerText 의 plainText 폴백과 같은 규칙). 이전 코드는 ''
  // 를 돌려줘 마커가 통째로 사라졌다.
  it('MAX_NEST_DEPTH 를 넘는 중첩도 마커 텍스트를 잃지 않는다 — 평문 폴백', async () => {
    const marker = '깊은마커';
    let cellContent = p(run(t(marker)));
    for (let i = 0; i < 18; i++) {
      const nested = tbl(1, 1, [`<hp:tc><hp:subList>${cellContent}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`]);
      cellContent = p(run(nested));
    }
    const doc = await extract(hwpx([sec(cellContent)]));
    expect(doc.units.join('\n')).toContain(marker);
  });
});

describe('hwpx 그림', () => {
  function bmp(w: number, h: number): Uint8Array {
    const b = new Uint8Array(54); b[0] = 0x42; b[1] = 0x4d;
    const v = new DataView(b.buffer); v.setUint32(14, 40, true); v.setInt32(18, w, true); v.setInt32(22, h, true);
    return b;
  }
  const codec = { async reencode() { return { bytes: new Uint8Array([1, 2]), mimeType: 'image/jpeg' as const }; } };
  const xi = createHwpxExtractor({ fitImage: createImageFitter(codec) });
  const pic = (ref: string) => `<hp:pic><hp:shapeComment>그림입니다.</hp:shapeComment><hc:img binaryItemIDRef="${ref}"/></hp:pic>`;
  const items = '<opf:item id="image1" href="BinData/image1.bmp" media-type="image/bmp"/><opf:item id="image2" href="BinData/image2.png" media-type="image/png"/>';

  it('섹션의 hp:pic 을 그 문단의 단위에 매핑한다 — 셀 안 그림 포함, BMP 는 재인코딩', async () => {
    const cellPic = `<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p(run(pic('image1')))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`;
    const doc = await xi.extract(hwpx(
      [sec(p(run(t('첫 쪽'))) + p(run(t('둘째 쪽') + cellPic), { pageBreak: '1' }))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({ unitIndex: 1, mimeType: 'image/jpeg', width: 200, height: 100 });
  });

  it('header.xml 의 글머리표 그림은 본문 그림이 아니다', async () => {
    const header = `<hh:head ${NS}><hh:bullet useImage="1">${'<hc:img binaryItemIDRef="image2"/>'}</hh:bullet></hh:head>`;
    const doc = await xi.extract(hwpx([sec(p(run(t('본문'))))], { header, manifestItems: items, extra: { 'BinData/image2.png': bmp(200, 100) } }), { extractImages: true });
    expect(doc.images).toEqual([]);
  });

  it('extractImages=false 면 그림을 모으지 않는다', async () => {
    const doc = await xi.extract(hwpx([sec(p(run(t('a') + pic('image1'))))], { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } }), { extractImages: false });
    expect(doc.images).toEqual([]);
  });

  // fix-round1(리뷰 지적): 글상자(drawText) 안 그림이 containerText 에서 조용히 버려졌다 —
  // 실물 표의 28% 가 글상자 안이었다. 아래 3건이 재현·가드한다.
  it('글상자 안에 그림이 직접 있으면 그 상자 블록의 단위에 붙는다', async () => {
    const box = run(`<hp:rect><hp:drawText><hp:subList>${p(run(t('상자 텍스트') + pic('image1')))}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await xi.extract(hwpx(
      [sec(p(run(t('첫 쪽'))) + p(run(t('둘째 쪽') + box), { pageBreak: '1' }))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({ unitIndex: 1, mimeType: 'image/jpeg', width: 200, height: 100 });
  });

  it('글상자 안 표 안의 그림도 잃지 않는다', async () => {
    const cellPic = `<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p(run(pic('image1')))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`;
    const box = run(`<hp:rect><hp:drawText><hp:subList>${p(run(cellPic))}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await xi.extract(hwpx(
      [sec(p(run(t('호스트')) + box))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({ mimeType: 'image/jpeg', width: 200, height: 100 });
  });

  // F6f: 본문 최상위에 그림만 있는 문단(텍스트 조각 0개)은 블록을 만들지 않는다 — 그림은 직전
  // 블록의 단위에 붙어야 한다(0번 블록으로 떨어지면 둘째 쪽 그림이 첫 쪽 것이 된다).
  it('그림만 있는 최상위 문단의 그림은 직전 블록의 단위에 붙는다', async () => {
    const doc = await xi.extract(hwpx(
      [sec(p(run(t('첫 쪽'))) + p(run(t('둘째 쪽')), { pageBreak: '1' }) + p(run(pic('image1'))))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.units).toHaveLength(2);
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({ unitIndex: 1, width: 200, height: 100 });
  });

  it('텍스트 없이 그림만 있는 글상자도 그림을 잃지 않는다 — 호스트 문단의 마지막 블록에 붙인다', async () => {
    const box = run(`<hp:rect><hp:drawText><hp:subList>${p(run(pic('image1')))}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await xi.extract(hwpx(
      [sec(p(run(t('첫 쪽'))) + p(run(t('둘째 쪽') + box), { pageBreak: '1' }))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({ unitIndex: 1, mimeType: 'image/jpeg', width: 200, height: 100 });
  });
});

// QA35: 배선 뮤테이션이 살아남던 자리들(H03·H09·H11·H14·H18·H39·H41·H43·H46·H48·H49) + container.xml
// 폴백. 각 테스트는 해당 배선을 지우거나 바꾸면 실패한다.
describe('hwpx — 배선 가드 (QA35)', () => {
  function bmp(w: number, h: number): Uint8Array {
    const b = new Uint8Array(54); b[0] = 0x42; b[1] = 0x4d;
    const v = new DataView(b.buffer); v.setUint32(14, 40, true); v.setInt32(18, w, true); v.setInt32(22, h, true);
    return b;
  }
  const codec = { async reencode() { return { bytes: new Uint8Array([1, 2]), mimeType: 'image/jpeg' as const }; } };
  const xi = createHwpxExtractor({ fitImage: createImageFitter(codec) });
  const pic = (ref: string) => `<hp:pic><hc:img binaryItemIDRef="${ref}"/></hp:pic>`;
  const items = '<opf:item id="image1" href="BinData/image1.bmp" media-type="image/bmp"/>';
  const header = `<hh:head ${NS}><hh:paraPr id="5"><hh:heading type="OUTLINE" level="0"/></hh:paraPr><hh:paraPr id="6"><hh:heading type="OUTLINE" level="1"/></hh:paraPr></hh:head>`;
  const tbl1 = (text: string) => `<hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p(run(t(text)))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl>`;

  it('H43: 제목의 unitIndex 는 블록 인덱스가 아니라 그 블록의 단위다', async () => {
    // 1쪽에 문단 둘 → 2쪽 제목의 블록 인덱스는 2, 단위는 1.
    const doc = await extract(hwpx([sec(
      p(run(t('일-가'))) + p(run(t('일-나')))
      + p(run(t('둘째 장')), { pageBreak: '1', paraPrIDRef: '5' }) + p(run(t('둘-본문')))
      + p(run(t('셋')), { pageBreak: '1' }),
    )], { header }));
    expect(doc.units).toHaveLength(3);
    expect(doc.headings).toEqual([{ level: 1, title: '둘째 장', unitIndex: 1 }]);
  });

  it('제목 수준을 개요 수준대로 싣는다(normalize 가 최상위 수준만 챕터로 쓴다)', async () => {
    const doc = await extract(hwpx([sec(p(run(t('장')), { paraPrIDRef: '5' }) + p(run(t('절')), { paraPrIDRef: '6' }))], { header }));
    expect(doc.headings.map((h) => [h.level, h.title])).toEqual([[1, '장'], [2, '절']]);
  });

  it('H11: 줄바꿈이 든 제목은 첫 줄만 제목이다', async () => {
    const doc = await extract(hwpx([sec(p(run('<hp:t>제목 줄<hp:lineBreak/>부제 줄</hp:t>'), { paraPrIDRef: '5' }))], { header }));
    expect(doc.headings.map((h) => h.title)).toEqual(['제목 줄']);
  });

  it('H48/H49: 문단 루프가 이벤트 루프에 양보하고 진행률을 알린다 — 밖에서 건 취소를 관측한다', async () => {
    const paras = Array.from({ length: 450 }, (_, i) => p(run(t(`문단${i}`)))).join('');
    const zip = hwpx([sec(paras)]);
    const progress: number[][] = [];
    const ac = new AbortController();
    const pending = x.extract(zip, { extractImages: false, signal: ac.signal, onProgress: (c, total) => progress.push([c, total]) });
    // 추출이 동기로 끝까지 돌면(양보 없음) 이 타이머보다 먼저 끝나 취소를 못 본다.
    setTimeout(() => ac.abort(), 0);
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(progress.length).toBeGreaterThan(0);
  });

  it('H48: 진행률 콜백에서 취소하면 ABORTED', async () => {
    const paras = Array.from({ length: 250 }, (_, i) => p(run(t(`문단${i}`)))).join('');
    const ac = new AbortController();
    await expect(x.extract(hwpx([sec(paras)]), { extractImages: false, signal: ac.signal, onProgress: () => ac.abort() }))
      .rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('H03: hiddenComment(숨은 설명) 텍스트는 본문에 나오지 않는다', async () => {
    const hidden = run(`<hp:hiddenComment><hp:subList>${p(run(t('숨은 메모')))}</hp:subList></hp:hiddenComment>`);
    const doc = await extract(hwpx([sec(p(run(t('본문')) + hidden))]));
    expect(doc.units.join('')).not.toContain('숨은 메모');
    expect(doc.units[0]).toBe('본문');
  });

  it('H09: 텍스트 없는 문단의 pageBreak="1" 도 새 단위를 시작한다', async () => {
    const doc = await extract(hwpx([sec(p(run(t('앞'))) + p('', { pageBreak: '1' }) + p(run(t('뒤'))))]));
    expect(doc.units).toEqual(['앞', '뒤']);
  });

  it('H14: 분량으로 쪼개진 문단에서 표 뒤 그림은 표가 놓인 단위에 붙는다', async () => {
    // 앞 텍스트가 한 쪽 분량을 채워, 같은 문단의 표 블록이 다음 단위로 넘어간다.
    const long = '가'.repeat(1790);
    const doc = await xi.extract(hwpx(
      [sec(p(run(t(long) + tbl1('표 셀') + pic('image1'))))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.units).toHaveLength(2);
    expect(doc.units[1]).toContain('표 셀');
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]!.unitIndex).toBe(1);
  });

  it('H18: 글상자 안 글상자의 그림도 모은다', async () => {
    const inner = `<hp:rect><hp:drawText><hp:subList>${p(run(t('안쪽') + pic('image1')))}</hp:subList></hp:drawText></hp:rect>`;
    const outer = run(`<hp:rect><hp:drawText><hp:subList>${p(run(t('바깥')) + run(inner))}</hp:subList></hp:drawText></hp:rect>`);
    const doc = await xi.extract(hwpx(
      [sec(p(run(t('호스트')) + outer))],
      { manifestItems: items, extra: { 'BinData/image1.bmp': bmp(200, 100) } },
    ), { extractImages: true });
    expect(doc.units[0]).toContain('안쪽');
    expect(doc.images).toHaveLength(1);
  });

  it('H41: 섹션 파트의 루트가 sec 가 아니면 DOC_CORRUPT', async () => {
    await expect(extract(hwpx([`<hs:other ${NS}>${p(run(t('a')))}</hs:other>`]))).rejects.toMatchObject({ code: 'DOC_CORRUPT' });
  });

  describe('container.xml 이 없거나 깨졌을 때 (H39·H46)', () => {
    // manifest 경로(photo.bmp)를 참조 id(image1)와 다르게 둔다 — 같으면 BinData 이름 폴백이
    // OPF 폴백의 부재를 가린다.
    const opfDoc = `<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="image1" href="BinData/photo.bmp" media-type="image/bmp"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`;
    const body = sec(p(run(t('장 제목')), { paraPrIDRef: '5' }) + p(run(t('본문') + pic('image1'))));
    const base = {
      mimetype: 'application/hwp+zip',
      'Contents/header.xml': header,
      'Contents/section0.xml': body,
      'BinData/photo.bmp': bmp(200, 100),
    };

    for (const [label, container] of [['없음', undefined], ['깨짐', '<container><rootfiles'], ['rootfile 없음', '<container/>']] as const) {
      it(`container.xml ${label}: 본문·개요 제목을 읽고, 관례 경로의 OPF 로 그림도 푼다`, async () => {
        const files: Record<string, string | Uint8Array> = { ...base, 'Contents/content.hpf': opfDoc };
        if (container !== undefined) files['META-INF/container.xml'] = container;
        const doc = await xi.extract(zipOf(files), { extractImages: true });
        expect(doc.units[0]).toContain('본문');
        expect(doc.headings).toEqual([{ level: 1, title: '장 제목', unitIndex: 0 }]);
        expect(doc.images).toHaveLength(1);
      });
    }

    it('OPF 도 없으면 BinData/<참조>.* 를 이름으로 찾아 그림을 잃지 않는다', async () => {
      const files: Record<string, string | Uint8Array> = { ...base, 'BinData/image1.bmp': bmp(200, 100) };
      delete files['BinData/photo.bmp'];
      const doc = await xi.extract(zipOf(files), { extractImages: true });
      expect(doc.units[0]).toContain('본문');
      expect(doc.headings.map((h) => h.title)).toEqual(['장 제목']);
      expect(doc.images).toHaveLength(1);
    });

    it('manifest 에 항목이 빠진 그림도 BinData 이름으로 찾는다', async () => {
      const doc = await xi.extract(hwpx([sec(p(run(t('본문') + pic('image9'))))], { extra: { 'BinData/image9.png': bmp(200, 100) } }), { extractImages: true });
      expect(doc.images).toHaveLength(1);
    });
  });
});
