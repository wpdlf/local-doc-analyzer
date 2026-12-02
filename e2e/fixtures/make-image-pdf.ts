import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';

/**
 * 그림이 들어 있는 합성 PDF 픽스처. 바이너리를 커밋하지 않고 그 자리에서 만든다.
 *
 * PDF 속 그림의 저장 방식은 크게 둘이다 — JPEG(DCT) 와 무손실(Flate). pdfjs 는 둘을 서로 다른 경로로 디코딩해
 * 서로 다른 객체(VideoFrame · ImageBitmap)로 돌려주므로, 추출기를 검증하려면 둘 다 넣어 봐야 한다.
 */

const SIZE = 96; // 추출기의 최소 크기(50px)보다 크게

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * 색 띠 네 개짜리 PNG. `transparent` 면 바탕을 투명하게 둔다(알파 채널 → PDF 에서는 SMask 가 붙는다).
 * `seed` 로 띠 색을 바꿔 문서마다 다른 그림을 만든다(추출기가 문서 안의 같은 그림을 한 장으로 접는다).
 */
export function makePng(opts: { transparent?: boolean; seed?: number } = {}): Buffer {
  const channels = opts.transparent ? 4 : 3;
  const seed = opts.seed ?? 0;
  const stride = SIZE * channels + 1;
  const raw = Buffer.alloc(stride * SIZE);
  for (let y = 0; y < SIZE; y++) {
    raw[y * stride] = 0; // 필터 없음
    for (let x = 0; x < SIZE; x++) {
      const band = Math.floor(x / (SIZE / 4));
      const inBar = y > 12 + band * 14 && y < SIZE - 8;
      const o = y * stride + 1 + x * channels;
      raw[o] = inBar ? (40 + band * 60 + seed * 37) % 256 : 255;
      raw[o + 1] = inBar ? (200 - band * 45 + seed * 11) % 256 : 255;
      raw[o + 2] = inBar ? (90 + band * 30 + seed * 53) % 256 : 255;
      if (opts.transparent) raw[o + 3] = inBar ? 255 : 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // 채널당 8비트
  ihdr[9] = opts.transparent ? 6 : 2; // RGBA : RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const BODY = 'This page has a paragraph of real text so that the document is not treated as a scan and no OCR is attempted. '
  + 'The figure below belongs to the page.';

/**
 * 본문 한 문단 + 그림 한 장(없으면 본문만)인 1쪽 PDF.
 *
 * `fullPage` — 그림이 쪽 전체를 덮고 본문이 그 위에 얹힌 **검색 가능한 스캔** 꼴(스캐너의 OCR 텍스트 층). 본문은
 * 공백 빼고 200자를 넘게 반복한다(pdf-parser 의 PAGE_COVER_MIN_TEXT_CHARS). QA36: 이 쪽 사진은 본문과 같은
 * 내용이라 Vision 대상이 아니다.
 */
export async function makeImagePdf(
  image: { png: Buffer } | { jpeg: Buffer } | null,
  opts: { fullPage?: boolean } = {},
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  if (image) {
    // 복사해서 넘긴다 — pdf-lib 의 JPEG 임베더는 `.buffer` 를 오프셋 없이 읽는데, 작은 Buffer 는 Node 의 공용 풀을
    // 나눠 쓰므로(byteOffset ≠ 0) 그대로 주면 남의 바이트를 읽고 "SOI not found" 로 끝난다.
    const embedded = 'png' in image
      ? await doc.embedPng(Uint8Array.from(image.png))
      : await doc.embedJpg(Uint8Array.from(image.jpeg));
    if (opts.fullPage) page.drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 });
    else page.drawImage(embedded, { x: 50, y: 480, width: 240, height: 240 });
  }
  page.drawText(opts.fullPage ? `${BODY} `.repeat(3) : BODY, { x: 50, y: 780, size: 12, font, maxWidth: 500, lineHeight: 16 });
  return Buffer.from(await doc.save());
}
