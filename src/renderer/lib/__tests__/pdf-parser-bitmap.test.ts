import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
  OPS: { paintImageXObject: 85 },
}));

import * as pdfjsLib from 'pdfjs-dist';

/**
 * pdfjs 가 그림을 돌려주는 실제 꼴.
 *
 * 실측 2026-12-01 (pdfjs-dist 6.3.289 · Electron 44, 실제 앱에서 `page.objs.get` 의 결과를 찍어 봄):
 *   { data: null, width, height, bitmap, interpolate, dataLen, ref }
 * `bitmap` 은 JPEG 면 VideoFrame, 무손실(RGB · 투명 · 회색조)이면 ImageBitmap 이었다 — 시험한 네 가지 전부
 * `data` 는 null 이다. 추출기는 `data` 만 받고 있어서 PDF 의 그림을 한 장도 뽑지 못했고, 이 파일의 형제
 * 테스트들은 옛 꼴(`{ width, height, data }`)을 흉내 내고 있어 계속 초록이었다.
 *
 * 진짜 pdfjs 가 이 꼴을 돌려준다는 사실 자체는 e2e/pdf-images.spec.ts 가 지킨다(여기서는 흉내다).
 */

type Call = [op: string, ...args: unknown[]];

/** 캔버스 생성과 호출을 순서대로 적는다. 캔버스마다 따로가 아니라 한 줄로 — 순서(채우기 → 그리기)를 본다. */
function installFakeCanvas(calls: Call[]): () => void {
  let seq = 0;
  class FakeImageData {
    constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
  }
  class FakeOffscreenCanvas {
    constructor(public width: number, public height: number) { calls.push(['canvas', width, height]); }
    getContext() {
      const size = { w: this.width, h: this.height };
      const ctx = {
        fillStyle: '',
        fillRect: (...a: unknown[]) => { calls.push(['fillRect', ctx.fillStyle, ...a]); },
        putImageData: (...a: unknown[]) => { calls.push(['putImageData', ...a]); },
        drawImage: (...a: unknown[]) => { calls.push(['drawImage', ...a, size.w, size.h]); },
      };
      return ctx;
    }
    async convertToBlob() {
      const n = seq++;
      return { async arrayBuffer() { return new Uint8Array([n, 1, 2, 3, 4, 5, 6, 7]).buffer; } };
    }
  }
  const g = globalThis as unknown as Record<string, unknown>;
  const orig = { OffscreenCanvas: g.OffscreenCanvas, ImageData: g.ImageData };
  g.OffscreenCanvas = FakeOffscreenCanvas;
  g.ImageData = FakeImageData;
  return () => { g.OffscreenCanvas = orig.OffscreenCanvas; g.ImageData = orig.ImageData; };
}

async function parseWithImages(objects: unknown[]) {
  let i = 0;
  const mockPage = {
    getTextContent: vi.fn().mockResolvedValue({
      items: [{ str: '운영체제는 프로세스를 관리하며 CPU 스케줄링을 수행한다. 페이지 교체 알고리즘에는 LRU, FIFO 등이 있다.' }],
    }),
    getOperatorList: vi.fn().mockResolvedValue({
      fnArray: new Array(objects.length).fill(85),
      argsArray: objects.map((_, n) => [`img_p0_${n + 1}`]),
    }),
    objs: { get: vi.fn((_id: string, cb: (obj: unknown) => void) => cb(objects[i++])) },
    commonObjs: { get: vi.fn() },
    cleanup: vi.fn(),
  };
  const mockPdf = { numPages: 1, getPage: vi.fn().mockResolvedValue(mockPage), destroy: vi.fn().mockResolvedValue(undefined) };
  (pdfjsLib.getDocument as ReturnType<typeof vi.fn>).mockReturnValue({ promise: Promise.resolve(mockPdf) });
  const { parsePdf } = await import('../pdf-parser');
  return parsePdf(new ArrayBuffer(10), 'figures.pdf', '/figures.pdf');
}

/** pdfjs 6.3 이 실제로 돌려준 꼴. */
const bitmapImage = (bitmap: object, width = 640, height = 440) =>
  ({ data: null, width, height, bitmap, interpolate: false, dataLen: 0, ref: '12R' });

describe('PDF 이미지 추출 — pdfjs 가 bitmap 으로 돌려주는 그림', () => {
  let calls: Call[];
  let restore: () => void;
  beforeEach(() => { calls = []; restore = installFakeCanvas(calls); });
  afterEach(() => { restore(); });

  it('data 없이 bitmap 만 있는 그림을 뽑는다', async () => {
    const bitmap = { kind: 'VideoFrame' };
    const doc = await parseWithImages([bitmapImage(bitmap)]);
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({ pageIndex: 0, width: 640, height: 440, mimeType: 'image/jpeg' });
    expect(doc.images[0]!.base64.length).toBeGreaterThan(0);
  });

  it('bitmap 을 그대로 캔버스에 그린다 — 원본 크기 그대로', async () => {
    const bitmap = { kind: 'ImageBitmap' };
    await parseWithImages([bitmapImage(bitmap)]);
    const draws = calls.filter((c) => c[0] === 'drawImage');
    expect(draws).toHaveLength(1);
    // drawImage(bitmap, 0, 0, 640, 440) — 뒤의 두 값은 그 캔버스의 크기
    expect(draws[0]).toEqual(['drawImage', bitmap, 0, 0, 640, 440, 640, 440]);
    // 픽셀 배열 경로(중간 캔버스에 putImageData)는 타지 않는다 — 캔버스는 결과용 하나뿐이다
    expect(calls.some((c) => c[0] === 'putImageData')).toBe(false);
    expect(calls.filter((c) => c[0] === 'canvas')).toEqual([['canvas', 640, 440]]);
  });

  it('긴 변이 1024 를 넘으면 줄여서 그린다', async () => {
    const bitmap = { kind: 'ImageBitmap' };
    const doc = await parseWithImages([bitmapImage(bitmap, 1600, 800)]);
    expect(doc.images).toHaveLength(1);
    expect(calls.find((c) => c[0] === 'drawImage')).toEqual(['drawImage', bitmap, 0, 0, 1024, 512, 1024, 512]);
  });

  // JPEG 에는 투명도가 없어, 투명한 바탕은 검정으로 인코딩된다 — 바탕이 투명한 도식 · 로고가 검은 바탕 위의
  // 검은 글씨가 된다. 그리기 전에 흰 바탕을 깐다.
  it('그리기 전에 캔버스를 흰색으로 채운다', async () => {
    await parseWithImages([bitmapImage({ kind: 'ImageBitmap' })]);
    const fill = calls.findIndex((c) => c[0] === 'fillRect');
    const draw = calls.findIndex((c) => c[0] === 'drawImage');
    expect(calls[fill]).toEqual(['fillRect', '#ffffff', 0, 0, 640, 440]);
    expect(fill).toBeLessThan(draw);
  });

  it('픽셀 배열(data)로 오는 그림도 그대로 뽑는다 — 흰 바탕도 같다', async () => {
    const doc = await parseWithImages([{ width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(200) }]);
    expect(doc.images).toHaveLength(1);
    // 중간 캔버스(원본 크기)에 픽셀을 올리고, 결과 캔버스에 흰 바탕을 깐 뒤 그린다
    expect(calls.map((c) => c[0])).toEqual(['canvas', 'putImageData', 'canvas', 'fillRect', 'drawImage']);
  });

  it('한 쪽에 두 꼴이 섞여 있어도 둘 다 뽑는다', async () => {
    const doc = await parseWithImages([
      bitmapImage({ kind: 'VideoFrame' }),
      { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(200) },
    ]);
    expect(doc.images.map((img) => [img.width, img.height])).toEqual([[640, 440], [64, 64]]);
  });

  it.each([
    ['data 도 bitmap 도 없다', { data: null, width: 640, height: 440, bitmap: null }],
    ['bitmap 이 객체가 아니다', { data: null, width: 640, height: 440, bitmap: 'x' }],
    ['크기가 없다', { data: null, bitmap: { kind: 'ImageBitmap' } }],
    ['너무 작다(50px 미만)', bitmapImage({ kind: 'ImageBitmap' }, 49, 300)],
    ['너무 크다(300 DPI A4 스캔)', bitmapImage({ kind: 'ImageBitmap' }, 2480, 3508)],
    // 400만 픽셀을 막 넘는 크기 — 뒤따르는 16MB 검사(약 419만 픽셀)에는 걸리지 않는다
    ['너무 크다(400만 픽셀을 막 넘음)', bitmapImage({ kind: 'ImageBitmap' }, 2001, 2000)],
    ['픽셀 배열이 비어 있다', { width: 64, height: 64, data: new Uint8ClampedArray(0) }],
    ['객체가 아니다', null],
  ])('뽑지 않는다 — %s', async (_label, obj) => {
    const doc = await parseWithImages([obj]);
    expect(doc.images).toEqual([]);
    // 캔버스를 만들지도 않는다 — 버릴 그림에 메모리를 잡지 않는다
    expect(calls).toEqual([]);
  });

  it('딱 400만 픽셀인 그림은 뽑는다', async () => {
    const doc = await parseWithImages([bitmapImage({ kind: 'ImageBitmap' }, 2000, 2000)]);
    expect(doc.images).toHaveLength(1);
  });
});
