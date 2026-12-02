import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';

/**
 * **진짜 pdfjs**(pdfjs-dist legacy 빌드, Node)로 parsePdf 의 그림 추출을 돌린다.
 *
 * 이 프로젝트의 PDF 그림 추출은 유닛 테스트의 pdfjs 흉내가 옛 계약을 돌려줘 **초록인 채 통째로 죽어 있었던** 전례가
 * 있다(v1.13.0, pdf-parser-bitmap.test.ts 머리말). 흉내로는 "pdfjs 가 실제로 무엇을 돌려주는가" 를 지킬 수 없다 —
 * 여기서는 흉내 대신 진짜 pdfjs 가 연산자 목록 · 그림 id(`g_…` 공유 그림 포함) · 저장소를 만든다.
 *
 * Node 에는 OffscreenCanvas 가 없어 그림 인코딩(imageToBase64)만 최소 가짜로 둔다: 받은 픽셀의 앞부분으로 바이트를
 * 만들어, 서로 다른 그림은 다른 base64 가 되게 한다(문서 내 중복 제거가 실물처럼 동작하도록).
 */

const require = createRequire(import.meta.url);
const workerUrl = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

vi.mock('pdfjs-dist', async () => {
  const real = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // parsePdf 의 getDocument 옵션(cMapUrl 등)은 그대로 두고, Node 에서 그림을 픽셀 배열로 받도록만 덧붙인다.
  return {
    ...real,
    getDocument: (opts: Record<string, unknown>) =>
      real.getDocument({ ...opts, isOffscreenCanvasSupported: false, verbosity: 0, useSystemFonts: false }),
  };
});
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: workerUrl }));

function installPixelCanvas(): () => void {
  class FakeImageData {
    constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
  }
  class FakeOffscreenCanvas {
    private sig = '';
    constructor(public width: number, public height: number) {}
    getContext() {
      return {
        fillStyle: '',
        fillRect: () => {},
        putImageData: (img: FakeImageData) => { this.sig = Array.from(img.data.subarray(0, 96)).join(','); },
        drawImage: (src: FakeOffscreenCanvas) => { this.sig = src.sig; },
      };
    }
    async convertToBlob() {
      const bytes = new TextEncoder().encode(`${this.width}x${this.height}|${this.sig}`);
      return { async arrayBuffer() { return bytes.buffer; } };
    }
  }
  const g = globalThis as unknown as Record<string, unknown>;
  const orig = { OffscreenCanvas: g.OffscreenCanvas, ImageData: g.ImageData };
  g.OffscreenCanvas = FakeOffscreenCanvas;
  g.ImageData = FakeImageData;
  return () => { g.OffscreenCanvas = orig.OffscreenCanvas; g.ImageData = orig.ImageData; };
}

/** 단색 띠 PNG — seed 마다 다른 그림. */
function png(seed: number, size: number): Uint8Array {
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcT[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const stride = size * 3 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = y * stride + 1 + x * 3;
      raw[o] = (x * 3 + seed * 41) & 255; raw[o + 1] = (y * 5 + seed * 13) & 255; raw[o + 2] = (seed * 71) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Uint8Array.from(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

const BODY = 'This slide has enough real body text so that the document is not treated as a scan by the parser. ';

let restoreCanvas: () => void;
beforeAll(() => { restoreCanvas = installPixelCanvas(); });
afterAll(() => { restoreCanvas(); });

describe('진짜 pdfjs — 여러 쪽이 함께 쓰는 그림(QA36)', () => {
  it('모든 쪽의 공유 로고는 한 장으로, 뒤쪽 고유 도표는 전부, 시간 초과 없이 뽑는다', async () => {
    const N = 24;
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const logo = await doc.embedPng(png(1, 96));
    const icon = await doc.embedPng(png(2, 64));
    const figPages: number[] = [];
    for (let i = 0; i < N; i++) {
      const p = doc.addPage([595, 842]);
      p.drawText(BODY + BODY, { x: 40, y: 780, size: 10, font, maxWidth: 520 });
      p.drawImage(logo, { x: 40, y: 700, width: 60, height: 60 });
      if (i === 5) {
        // 공유 아이콘을 한 쪽에 20번 — 번호 글자를 사이에 넣어 pdfjs 의 반복 그림 최적화(paintImageXObjectRepeat)를 피한다.
        for (let k = 0; k < 20; k++) {
          p.drawImage(icon, { x: 40 + k * 26, y: 600, width: 20, height: 20 });
          p.drawText(String(k), { x: 40 + k * 26, y: 590, size: 6, font });
        }
      } else {
        p.drawImage(icon, { x: 300, y: 700, width: 20, height: 20 });
      }
      if (i >= 12) {
        p.drawImage(await doc.embedPng(png(10 + i, 120)), { x: 40, y: 300, width: 240, height: 240 });
        figPages.push(i);
      }
    }
    const bytes = await doc.save();
    const { parsePdf } = await import('../pdf-parser');
    const t0 = Date.now();
    const out = await parsePdf(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'deck.pdf', '/deck.pdf');
    const elapsed = Date.now() - t0;

    const figs = out.images.filter((im) => im.width === 120).map((im) => im.pageIndex).sort((a, b) => a - b);
    expect(figs).toEqual(figPages);
    expect(out.images.filter((im) => im.width === 96), '공유 로고는 한 장').toHaveLength(1);
    // 종전: 셋째 쪽부터 공유 그림 참조마다 1초 시간 초과(로고 22회 + 아이콘 22회, 아이콘 20번 그린 쪽은 그 한 쪽만 20초).
    expect(elapsed, `parsePdf ${elapsed}ms`).toBeLessThan(8000);
    expect(out.imageBudgetExceeded).toBeUndefined();
  }, 60_000);
});

describe('진짜 pdfjs — 텍스트가 있는 쪽의 쪽 전체 그림(QA36)', () => {
  it('검색 가능한 스캔 쪽(쪽 전체 사진 + 글자 층)의 사진은 빼고, 글자 없는 스캔 쪽 · 작은 도표는 남긴다', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const W = 595;
    const H = 842;
    // 1쪽: 검색 가능한 스캔 — 쪽 전체 사진 위에 본문 글자 층.
    const p1 = doc.addPage([W, H]);
    p1.drawImage(await doc.embedPng(png(31, 200)), { x: 0, y: 0, width: W, height: H });
    p1.drawText((BODY + BODY + BODY).trim(), { x: 40, y: 780, size: 10, font, maxWidth: 520, lineHeight: 12 });
    // 2쪽: 글자 층이 없는 스캔 — 사진이 그 쪽 내용의 유일한 통로다.
    const p2 = doc.addPage([W, H]);
    p2.drawImage(await doc.embedPng(png(32, 180)), { x: 0, y: 0, width: W, height: H });
    // 3쪽: 본문 + 여백 안의 도표.
    const p3 = doc.addPage([W, H]);
    p3.drawText((BODY + BODY + BODY).trim(), { x: 40, y: 780, size: 10, font, maxWidth: 520, lineHeight: 12 });
    p3.drawImage(await doc.embedPng(png(33, 160)), { x: 60, y: 300, width: 300, height: 220 });

    const bytes = await doc.save();
    const { parsePdf } = await import('../pdf-parser');
    const out = await parsePdf(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'scan.pdf', '/scan.pdf');
    expect(out.isOcr).toBeUndefined();
    expect(out.images.map((im) => [im.pageIndex, im.width]).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 180], [2, 160]]);
  }, 60_000);
});
