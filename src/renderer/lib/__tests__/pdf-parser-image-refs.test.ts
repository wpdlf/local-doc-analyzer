import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// 실제 pdfjs 의 연산자 번호(pdfjs-dist 6.3 `OPS`) — 그림 위치 계산(save · restore · transform · 폼)도 이 번호를 본다.
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
  OPS: {
    save: 10, restore: 11, transform: 12,
    paintFormXObjectBegin: 74, paintFormXObjectEnd: 75,
    beginGroup: 76, endGroup: 77, beginAnnotation: 80, endAnnotation: 81,
    paintImageXObject: 85,
  },
}));

import * as pdfjsLib from 'pdfjs-dist';
import { MAX_EXAMINED_IMAGES } from '../pdf-parser';

/**
 * QA36 — PDF 그림을 **어느 저장소에서** 찾고, 같은 그림의 반복 참조를 **어떻게 세는가**.
 *
 * 진짜 pdfjs(6.3, legacy node 빌드)로 잰 사실(scratchpad qa36/A/pdf-global-image.mjs):
 *  - 같은 그림 XObject 를 두 쪽 이상이 쓰면 pdfjs 는 셋째 쪽부터 그 그림을 `g_d0_img_p3_1` 같은 **`g_` id** 로
 *    보내고, 픽셀은 쪽 저장소(`page.objs`)가 아니라 **문서 공용 저장소(`page.commonObjs`)** 에 둔다. pdfjs 자신은
 *    `id.startsWith("g_") ? commonObjs : objs` 로 고른다(canvas getObject).
 *  - `page.objs.get(g_…, cb)` 는 **콜백을 영영 부르지 않는다** — 추출기의 1초 시간 초과가 참조마다 직렬로 쌓였다.
 *
 * 그래서 여기 흉내는 그 계약을 그대로 따른다: 쪽 저장소는 쪽 id 만, 공용 저장소는 `g_` id 만 안다. 모르는 id 는
 * 콜백을 부르지 않는다(진짜와 같다).
 */

interface FakeImg { kind: string; width: number; height: number }
interface FakePage {
  /** 연산자 목록 — [fn, args] 쌍 */
  ops: [number, unknown[]][];
  /** 쪽 저장소에 있는 그림(id → 그림) */
  local?: Record<string, FakeImg>;
  text?: string;
  view?: number[];
}

const PAINT = 85;
const paint = (id: string): [number, unknown[]] => [PAINT, [id, 100, 100]];

let fetches: { store: 'objs' | 'commonObjs'; id: string }[];
let drawn: string[];

function installFakeCanvas(): () => void {
  class FakeImageData {
    constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
  }
  class FakeOffscreenCanvas {
    private last = '';
    constructor(public width: number, public height: number) {}
    getContext() {
      return {
        fillStyle: '',
        fillRect: () => {},
        putImageData: () => {},
        drawImage: (src: { kind?: string }) => { this.last = src.kind ?? '?'; drawn.push(this.last); },
      };
    }
    // 그린 그림마다 다른 바이트 — 문서 내 중복 제거(바이트 시그니처)가 그림을 구분하게 한다.
    async convertToBlob() {
      const bytes = new TextEncoder().encode(`jpeg:${this.last}`);
      return { async arrayBuffer() { return bytes.buffer; } };
    }
  }
  const g = globalThis as unknown as Record<string, unknown>;
  const orig = { OffscreenCanvas: g.OffscreenCanvas, ImageData: g.ImageData };
  g.OffscreenCanvas = FakeOffscreenCanvas;
  g.ImageData = FakeImageData;
  return () => { g.OffscreenCanvas = orig.OffscreenCanvas; g.ImageData = orig.ImageData; };
}

const bitmapOf = (img: FakeImg) => ({ data: null, width: img.width, height: img.height, bitmap: { kind: img.kind } });

async function parse(pages: FakePage[], common: Record<string, FakeImg> = {}) {
  const pageObjs = pages.map((p, i) => ({
    view: p.view,
    getTextContent: vi.fn().mockResolvedValue({
      items: [{ str: p.text ?? `Page ${i + 1} has enough real text so the document is not treated as a scan at all.` }],
    }),
    getOperatorList: vi.fn().mockResolvedValue({
      fnArray: p.ops.map(([fn]) => fn),
      argsArray: p.ops.map(([, args]) => args),
    }),
    objs: {
      get: vi.fn((id: string, cb: (obj: unknown) => void) => {
        fetches.push({ store: 'objs', id });
        const img = p.local?.[id];
        if (img) queueMicrotask(() => cb(bitmapOf(img)));
        // 모르는 id 는 콜백을 부르지 않는다 — 진짜 pdfjs 의 PDFObjects 와 같다.
      }),
    },
    commonObjs: {
      get: vi.fn((id: string, cb: (obj: unknown) => void) => {
        fetches.push({ store: 'commonObjs', id });
        const img = common[id];
        if (img) queueMicrotask(() => cb(bitmapOf(img)));
      }),
    },
    cleanup: vi.fn(),
  }));
  const mockPdf = { numPages: pages.length, getPage: vi.fn((n: number) => Promise.resolve(pageObjs[n - 1])) };
  (pdfjsLib.getDocument as ReturnType<typeof vi.fn>).mockReturnValue({
    promise: Promise.resolve(mockPdf),
    destroy: vi.fn(() => Promise.resolve()),
  });
  const { parsePdf } = await import('../pdf-parser');
  return parsePdf(new ArrayBuffer(10), 'deck.pdf', '/deck.pdf');
}

let restoreCanvas: () => void;
beforeEach(() => { fetches = []; drawn = []; restoreCanvas = installFakeCanvas(); });
afterEach(() => { restoreCanvas(); });

describe('QA36 — 여러 쪽이 함께 쓰는 그림(g_ id)', () => {
  it('g_ 로 시작하는 그림은 공용 저장소(commonObjs)에서 찾는다 — 쪽 저장소를 기다리지 않는다', async () => {
    const t0 = Date.now();
    const doc = await parse(
      [{ ops: [paint('g_d0_img_p3_1')] }],
      { g_d0_img_p3_1: { kind: 'logo', width: 96, height: 96 } },
    );
    expect(doc.images.map((i) => i.width)).toEqual([96]);
    expect(fetches).toEqual([{ store: 'commonObjs', id: 'g_d0_img_p3_1' }]);
    // 종전: objs.get 이 콜백을 부르지 않아 1초 시간 초과 뒤 그림 없이 끝났다.
    expect(Date.now() - t0).toBeLessThan(900);
  });

  it('쪽 id(img_…)는 여전히 쪽 저장소(objs)에서 찾는다', async () => {
    const doc = await parse([{ ops: [paint('img_p0_1')], local: { img_p0_1: { kind: 'fig', width: 80, height: 60 } } }]);
    expect(doc.images.map((i) => [i.width, i.height])).toEqual([[80, 60]]);
    expect(fetches).toEqual([{ store: 'objs', id: 'img_p0_1' }]);
  });

  it('한 쪽에서 같은 그림을 20번 그려도 한 번만 가져온다', async () => {
    const ops = Array.from({ length: 20 }, () => paint('g_icon'));
    await parse([{ ops }], { g_icon: { kind: 'icon', width: 32, height: 32 } });
    expect(fetches).toEqual([{ store: 'commonObjs', id: 'g_icon' }]);
  });

  it('반복 참조는 검사 예산을 쓰지 않는다 — 모든 쪽의 같은 로고 뒤에 있는 뒤쪽 고유 그림도 뽑힌다', async () => {
    // 30쪽 × (공유 로고 20번 + 고유 도표 1장). 종전에는 로고 참조 하나하나가 검사 수(400)를 먹어
    // 20쪽 근처에서 예산이 바닥났고, 뒤쪽 고유 도표는 조용히 빠졌다(표식도 없었다).
    const N = 30;
    const pages: FakePage[] = Array.from({ length: N }, (_, i) => ({
      ops: [...Array.from({ length: 20 }, () => paint('g_logo')), paint(`img_p${i}_fig`)],
      local: { [`img_p${i}_fig`]: { kind: `fig-${i}`, width: 120, height: 90 } },
    }));
    const doc = await parse(pages, { g_logo: { kind: 'logo', width: 96, height: 96 } });
    // 배치 안의 쪽들은 동시에 끝나 담기는 순서가 쪽 순서와 다를 수 있다(종전과 같다) — 쪽 번호 집합으로 본다.
    const figs = doc.images.filter((im) => im.width === 120).map((im) => im.pageIndex).sort((a, b) => a - b);
    expect(figs).toEqual(Array.from({ length: N }, (_, i) => i));
    expect(doc.images.filter((im) => im.width === 96)).toHaveLength(1);
    expect(fetches.filter((f) => f.id === 'g_logo')).toHaveLength(1);
    expect(doc.imageBudgetExceeded).toBeUndefined();
  });
});

describe('QA36 — 검사 예산은 그림 참조마다 확인하고, 소진되면 표식을 세운다', () => {
  // 50px 미만 그림(채택되지 않음)만 55쪽 × 9장 = 495개. 채택 수는 0 이라 채택 예산은 차지 않는다.
  // 쪽당 9장이라 예산(400)이 배치(10쪽) 경계에 맞지 않는다 — 41~50쪽이 검사 수 360 에서 동시에 출발한다.
  const tinyPages = (): FakePage[] => Array.from({ length: 55 }, (_, i) => {
    const local: Record<string, FakeImg> = {};
    const ops: [number, unknown[]][] = [];
    for (let k = 0; k < 9; k++) {
      const id = `img_p${i}_${k}`;
      local[id] = { kind: `dot-${i}-${k}`, width: 20, height: 20 };
      ops.push(paint(id));
    }
    return { ops, local };
  });

  it(`서로 다른 그림을 정확히 ${MAX_EXAMINED_IMAGES}개까지만 가져온다(쪽 시작에서만 확인하면 같은 배치의 쪽들이 넘긴다)`, async () => {
    await parse(tinyPages());
    expect(fetches).toHaveLength(MAX_EXAMINED_IMAGES);
  });

  it('검사 예산이 소진돼 보지 못한 그림이 남으면 imageBudgetExceeded 를 세운다', async () => {
    const doc = await parse(tinyPages());
    expect(doc.imageBudgetExceeded).toBe(true);
  });

  it('채택 슬롯이 정확히 찬 뒤 다음 쪽부터 그림을 보지 않으면 그것도 표식이 선다', async () => {
    // 1~5쪽에 고유 그림 10장씩 = 정확히 50장(슬롯 꽉 참), 6~10쪽은 본문만, 11~15쪽에 고유 그림이 더 있다.
    // 종전: 11쪽부터는 쪽 시작 검사에서 조용히 [] 를 돌려 표식이 서지 않았다(뒤쪽 도표가 빠졌다는 안내 없음).
    const pages: FakePage[] = Array.from({ length: 15 }, (_, i) => {
      const local: Record<string, FakeImg> = {};
      const ops: [number, unknown[]][] = [];
      if (i >= 5 && i < 10) return { ops, local };
      for (let k = 0; k < 10; k++) {
        const id = `img_p${i}_${k}`;
        local[id] = { kind: `fig-${i}-${k}`, width: 100, height: 100 };
        ops.push(paint(id));
      }
      return { ops, local };
    });
    const doc = await parse(pages);
    expect(doc.images).toHaveLength(50);
    expect(doc.imageBudgetExceeded).toBe(true);
  });
});

// ─── QA36(High): 텍스트가 이미 추출된 쪽의 "쪽을 덮는 그림"(검색 가능한 스캔의 쪽 사진) ───

const OPS_CODES = {
  save: 10, restore: 11, transform: 12,
  paintFormXObjectBegin: 74, paintFormXObjectEnd: 75,
  beginGroup: 76, endGroup: 77, beginAnnotation: 80, endAnnotation: 81,
  paintImageXObject: 85,
};
const A4 = [0, 0, 595, 842];
type Op = [number, unknown[]];
const save: Op = [10, []];
const restore: Op = [11, []];
const cm = (...m: number[]): Op => [12, m];
const opList = (ops: Op[]) => ({ fnArray: ops.map(([fn]) => fn), argsArray: ops.map(([, a]) => a) });

describe('imageCoverageByOp — 그림이 쪽 면적에서 차지하는 비율(순수)', () => {
  it('쪽 크기로 늘린 그림은 1, 작은 도표는 그 면적 비율', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([
      save, cm(595, 0, 0, 842, 0, 0), paint('scan'), restore,
      save, cm(200, 0, 0, 150, 50, 50), paint('fig'), restore,
    ]), OPS_CODES, A4);
    expect(cov.get(2)).toBeCloseTo(1, 5);
    expect(cov.get(6)).toBeCloseTo((200 * 150) / (595 * 842), 5);
  });

  it('restore 뒤에는 변환이 되돌아간다 — 변환 없이 그린 그림은 1×1 단위 정사각형', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([save, cm(595, 0, 0, 842, 0, 0), restore, paint('x')]), OPS_CODES, A4);
    expect(cov.get(3)).toBeLessThan(0.001);
  });

  it('폼 XObject 의 행렬을 곱하고, 폼이 끝나면 되돌린다', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([
      [76, [{}]], [74, [[2, 0, 0, 2, 0, 0], [0, 0, 300, 421]]],
      cm(297.5, 0, 0, 421, 0, 0), paint('in-form'),
      [75, []], [77, [{}]],
      cm(297.5, 0, 0, 421, 0, 0), paint('after-form'),
    ]), OPS_CODES, A4);
    expect(cov.get(3)).toBeCloseTo(1, 5);
    expect(cov.get(7)).toBeCloseTo(0.25, 5);
  });

  it('90° 돌려 쪽을 채운 그림(가로로 스캔한 쪽)도 덮는다', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([save, cm(0, 842, -595, 0, 595, 0), paint('rot'), restore]), OPS_CODES, A4);
    expect(cov.get(2)).toBeCloseTo(1, 5);
  });

  it('쪽 밖으로 넘친 부분(재단 여백)은 세지 않는다 — 쪽 상자와 겹친 면적만', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([save, cm(700, 0, 0, 1000, -50, -50), paint('bleed'), restore]), OPS_CODES, A4);
    expect(cov.get(2)).toBeCloseTo(1, 5);
  });

  it('쪽 상자의 원점이 0 이 아니어도(CropBox) 그 상자 기준으로 잰다', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([save, cm(595, 0, 0, 842, 100, 100), paint('x'), restore]), OPS_CODES, [100, 100, 695, 942]);
    expect(cov.get(2)).toBeCloseTo(1, 5);
  });

  it('주석(annotation) 안의 그림은 판정하지 않는다(0) — 주석은 쪽 기준 좌표가 다르다', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    const cov = imageCoverageByOp(opList([
      [80, ['a1', [0, 0, 595, 842], [1, 0, 0, 1, 0, 0], [595, 0, 0, 842, 0, 0], false]], paint('stamp'), [81, []],
    ]), OPS_CODES, A4);
    expect(cov.get(1)).toBe(0);
  });

  it('쪽 상자를 모르면 0 — 판정할 수 없으면 빼지 않는다', async () => {
    const { imageCoverageByOp } = await import('../pdf-parser');
    expect(imageCoverageByOp(opList([cm(595, 0, 0, 842, 0, 0), paint('x')]), OPS_CODES, undefined).get(1)).toBe(0);
  });
});

describe('QA36 — 텍스트가 이미 추출된 쪽의 쪽 전체 그림은 Vision 대상에서 뺀다', () => {
  const LONG_TEXT = '검색 가능한 스캔 문서의 본문입니다. 스캐너가 붙인 글자 층이 쪽 사진 위에 깔려 있어 텍스트가 이미 추출됩니다. '.repeat(5);
  const scanPage = (text: string, k: number): FakePage => ({
    view: A4,
    text,
    ops: [save, cm(595, 0, 0, 842, 0, 0), paint(`img_p${k}_scan`), restore],
    local: { [`img_p${k}_scan`]: { kind: `scan-${k}`, width: 1240, height: 1754 } },
  });

  it('본문이 충분한 쪽의 쪽 전체 그림은 가져오지도 않는다', async () => {
    const doc = await parse([scanPage(LONG_TEXT, 0), scanPage(LONG_TEXT, 1)]);
    expect(doc.images).toEqual([]);
    expect(fetches).toEqual([]);
    expect(doc.imageBudgetExceeded).toBeUndefined();
  });

  it('같은 쪽의 작은 도표는 그대로 뽑는다', async () => {
    const page = scanPage(LONG_TEXT, 0);
    page.ops.push(save, cm(240, 0, 0, 180, 60, 60), paint('img_p0_fig'), restore);
    page.local!.img_p0_fig = { kind: 'fig', width: 480, height: 360 };
    const doc = await parse([page]);
    expect(doc.images.map((i) => [i.width, i.height])).toEqual([[480, 360]]);
  });

  it('텍스트 층이 없는 쪽(문서의 다른 쪽에는 본문이 있다)의 쪽 그림은 남긴다 — 그 쪽 내용의 유일한 통로다', async () => {
    const doc = await parse([scanPage(LONG_TEXT, 0), scanPage('', 1)]);
    expect(doc.images.map((i) => i.pageIndex)).toEqual([1]);
  });

  it('쪽 번호 · 머리말 도장 정도의 짧은 글자만 있는 스캔 쪽은 남긴다 — 그 글자가 쪽 내용이 아니다', async () => {
    const doc = await parse([scanPage(LONG_TEXT, 0), scanPage('CONFIDENTIAL  ACME-0001234  Page 2 of 30', 1)]);
    expect(doc.images.map((i) => i.pageIndex)).toEqual([1]);
  });
});
