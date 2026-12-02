import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  openZip, openZipAsync, resolveMaxUnzippedBytes, MAX_ZIP_ENTRIES, MAX_UNZIPPED_BYTES, MAX_INFLATE_ACTIVE_MS, ZIP_SLICE_MS,
} from '../zip';

function makeZip(files: Record<string, string>): ArrayBuffer {
  const input: Record<string, Uint8Array> = {};
  for (const [name, body] of Object.entries(files)) input[name] = strToU8(body);
  const out = zipSync(input);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

describe('openZip', () => {
  it('엔트리 이름과 텍스트를 읽는다', () => {
    const zip = openZip(makeZip({ 'a/b.xml': '<r>안녕</r>', 'c.txt': 'hi' }));
    expect(zip.names().sort()).toEqual(['a/b.xml', 'c.txt']);
    expect(zip.has('a/b.xml')).toBe(true);
    expect(zip.text('a/b.xml')).toBe('<r>안녕</r>');
  });

  it('없는 엔트리는 null 을 준다 (throw 하지 않는다)', () => {
    const zip = openZip(makeZip({ 'a.txt': 'x' }));
    expect(zip.text('없음.xml')).toBeNull();
    expect(zip.bytes('없음.xml')).toBeNull();
    expect(zip.has('없음.xml')).toBe(false);
  });

  it('zip 이 아니면 DOC_CORRUPT 로 거부한다', () => {
    const notZip = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
    expect(() => openZip(notZip)).toThrowError(
      expect.objectContaining({ code: 'DOC_CORRUPT' }),
    );
  });

  it('해제 총량 상한을 넘으면 풀기 전에 거부한다', () => {
    // 파일 크기 캡(MAX_PDF_SIZE_BYTES)은 zip 에서 실질 방어가 못 된다 — 작은 압축 아카이브가
    // 수백MB~수GB 로 풀릴 수 있어서다(zip bomb). fflate 의 filter 는 **해제 전에** 각 엔트리의
    // originalSize 를 알려주므로, 그 값을 누적해 상한 초과 시 실제 inflate 가 일어나기 전에
    // 거부한다 — 이 테스트는 정확히 그 분기(누적 originalSize > 상한)를 확인한다.
    //
    // 실 프로덕션 상한(MAX_UNZIPPED_BYTES=300MB)을 그대로 넘기려면 300MB 문자열을 실제로
    // 만들고 압축해야 해 커버리지 계측 하에서 5초 기본 타임아웃을 넘겼다(수 초~십수 초).
    // 상한을 테스트 전용으로 주입해(openZip 의 opts.maxUnzippedBytes) 몇 KB 짜리 아카이브로
    // 같은 분기를 밀리초 단위로 확인한다 — 실제 캡 값은 아래 "기본값" 테스트가 별도로 고정한다.
    const CAP = 4096;
    const big = 'A'.repeat(CAP + 1);
    expect(() => openZip(makeZip({ 'big.txt': big }), { maxUnzippedBytes: CAP })).toThrowError(
      expect.objectContaining({ code: 'DOC_TOO_LARGE' }),
    );
  });

  it('opts 없이 부르면 기본 상한은 MAX_UNZIPPED_BYTES 다 (drift 고정)', () => {
    // 위 테스트는 작은 캡을 주입해 빠르게 도는데, 그것만으로는 openZip 이 옵션 미지정 시
    // 실제로 MAX_UNZIPPED_BYTES 를 쓰는지 보증하지 못한다 — resolveMaxUnzippedBytes 의 `??`
    // 우변이 다른 상수로 바뀌어도 위 테스트는 여전히 통과한다. 이 순수 함수 assert 가
    // 기본값을 상수에 고정한다.
    expect(resolveMaxUnzippedBytes()).toBe(MAX_UNZIPPED_BYTES);
    expect(resolveMaxUnzippedBytes({ maxUnzippedBytes: 10 })).toBe(10);
  });

  it('상한 상수를 리터럴로 고정한다 (다른 테스트는 상수를 import 해 쓰므로 값이 바뀌어도 초록이다)', () => {
    expect(MAX_UNZIPPED_BYTES).toBe(300 * 1024 * 1024);
    expect(MAX_ZIP_ENTRIES).toBe(10_000);
  });

  it('filter 가 거부한 엔트리는 풀지 않는다 — 해제 총량에도 넣지 않는다', () => {
    // 이미지 분석이 꺼진 문서 열기에서 word/media/** 를 풀지 않으려는 용도다. 거부한 엔트리가
    // 총량에 들어가면 그림이 큰 DOCX 가 쓰지도 않을 그림 때문에 DOC_TOO_LARGE 로 거절된다.
    const CAP = 4096;
    const data = makeZip({ 'word/document.xml': '<d/>', 'word/media/big.bin': 'A'.repeat(CAP * 2) });
    const zip = openZip(data, { maxUnzippedBytes: CAP, filter: (n) => !n.startsWith('word/media/') });
    expect(zip.has('word/document.xml')).toBe(true);
    expect(zip.has('word/media/big.bin')).toBe(false);
    expect(zip.bytes('word/media/big.bin')).toBeNull();
    expect(zip.names()).toEqual(['word/document.xml']);
  });

  it('filter 를 통과한 엔트리에는 해제 총량 상한이 그대로 걸린다', () => {
    const CAP = 4096;
    const data = makeZip({ 'word/document.xml': 'A'.repeat(CAP * 2), 'word/media/x.bin': 'x' });
    expect(() =>
      openZip(data, { maxUnzippedBytes: CAP, filter: (n) => !n.startsWith('word/media/') }),
    ).toThrowError(expect.objectContaining({ code: 'DOC_TOO_LARGE' }));
  });

  it('엔트리 수 상한은 filter 와 무관하게 전체 엔트리에 걸린다 (거부된 엔트리도 목록 순회 비용이다)', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) files[`word/media/f${i}.bin`] = 'x';
    expect(() => openZip(makeZip(files), { filter: () => false })).toThrowError(
      expect.objectContaining({ code: 'DOC_TOO_LARGE' }),
    );
  });

  it('엔트리 수 상한을 넘으면 거부한다', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) files[`f${i}.txt`] = 'x';
    expect(() => openZip(makeZip(files))).toThrowError(
      expect.objectContaining({ code: 'DOC_TOO_LARGE' }),
    );
  });
});

// ─── QA36(High): 출력 0 인 deflate 블록 반복 — 문서 열기 경로(openZipAsync) ───

/** deflate 비트 스트림 작성기 — 값은 LSB 먼저, 허프만 부호는 MSB 먼저. */
class BitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private n = 0;
  bits(v: number, n: number): void {
    for (let i = 0; i < n; i++) {
      this.cur |= ((v >>> i) & 1) << this.n;
      if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; }
    }
  }
  code(c: number, len: number): void { for (let i = len - 1; i >= 0; i--) this.bits((c >>> i) & 1, 1); }
  align(): void { if (this.n > 0) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } }
  raw(b: Uint8Array): void { this.align(); for (const x of b) this.bytes.push(x); }
  finish(): Uint8Array { this.align(); return Uint8Array.from(this.bytes); }
}

function canonical(lengths: number[]): ({ c: number; l: number } | null)[] {
  const max = Math.max(...lengths);
  const blCount = new Array(max + 1).fill(0);
  for (const l of lengths) if (l) blCount[l]++;
  const next = new Array(max + 2).fill(0);
  let code = 0;
  for (let b = 1; b <= max; b++) { code = (code + blCount[b - 1]) << 1; next[b] = code; }
  return lengths.map((l) => (l ? { c: next[l]++, l } : null));
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * 출력 0 바이트인 동적 허프만 블록 하나(QA36 재현과 같은 꼴, scratchpad qa36/A/deflate-bomb.mjs). 리터럴 · 거리 부호의
 * 최대 길이를 15 로 둬 fflate 의 hMap 이 블록마다 2^15 칸 표를 두 번 만든다 — 블록당 ~29바이트에 ~0.2ms.
 */
function emptyDynamicBlock(w: BitWriter): void {
  w.bits(0, 1); // 마지막 블록 아님
  w.bits(2, 2); // 동적
  const lit = new Array(257).fill(0);
  for (let s = 0; s <= 13; s++) lit[s] = s + 2;
  lit[14] = 15;
  lit[256] = 1;
  const dist = [...Array.from({ length: 15 }, (_, s) => s + 1), 15];
  w.bits(0, 5); // HLIT = 257
  w.bits(dist.length - 1, 5);
  w.bits(19 - 4, 4);
  const clLen = new Array(19).fill(0);
  [...Array.from({ length: 16 }, (_, i) => i), 18].forEach((s, i) => { clLen[s] = i < 15 ? 4 : 5; });
  for (const s of CL_ORDER) w.bits(clLen[s], 3);
  const cl = canonical(clLen);
  const emit = (sym: number) => w.code(cl[sym]!.c, cl[sym]!.l);
  for (let s = 0; s <= 14; s++) emit(lit[s]);
  emit(18); w.bits(138 - 11, 7);
  emit(18); w.bits(103 - 11, 7);
  emit(lit[256]);
  for (const d of dist) emit(d);
  const litCodes = canonical(lit);
  w.code(litCodes[256]!.c, litCodes[256]!.l); // 데이터 없이 블록 끝
}

/** 빈 동적 블록 `blocks` 개 + 마지막 stored 블록(내용 `tail`) — 유효한 raw deflate. */
function bombDeflate(blocks: number, tail: Uint8Array): Uint8Array {
  const w = new BitWriter();
  for (let i = 0; i < blocks; i++) emptyDynamicBlock(w);
  w.bits(1, 1); // 마지막 블록
  w.bits(0, 2); // stored
  w.align();
  w.raw(new Uint8Array([tail.length & 255, tail.length >> 8, ~tail.length & 255, (~tail.length >> 8) & 255]));
  w.raw(tail);
  return w.finish();
}

/** 이미 압축된 데이터를 그대로 담는 최소 zip 작성기(central directory + EOCD). CRC 는 읽는 쪽이 보지 않아 0. */
function rawZip(entries: { name: string; method: 0 | 8; data: Uint8Array; originalSize: number }[]): ArrayBuffer {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x800, true);
    lv.setUint16(8, e.method, true); lv.setUint32(18, e.data.length, true); lv.setUint32(22, e.originalSize, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x800, true);
    cv.setUint16(10, e.method, true); cv.setUint32(20, e.data.length, true); cv.setUint32(24, e.originalSize, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
    cd.set(name, 46);
    parts.push(local, e.data);
    central.push(cd);
    offset += local.length + e.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out.buffer;
}

const DOC_XML = new TextEncoder().encode('<w:document><w:body>본문</w:body></w:document>');

/** QA36 재현: word/document.xml 이 빈 블록 `blocks` 개 뒤에 진짜 내용을 갖는 DOCX 꼴 zip. */
function bombZip(blocks: number): ArrayBuffer {
  return rawZip([
    { name: '[Content_Types].xml', method: 0, data: new TextEncoder().encode('<Types/>'), originalSize: 8 },
    { name: 'word/document.xml', method: 8, data: bombDeflate(blocks, DOC_XML), originalSize: DOC_XML.length },
  ]);
}

/** 압축이 거의 안 되는 바이트 — deflate 해도 입력 크기 그대로라 쓰기 조각이 여럿이 된다. */
function noise(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed;
  // Math.imul — 그냥 곱하면 2^53 을 넘어 아래 비트가 깎이고 수열이 짧은 주기로 무너진다(압축이 잘 되는 "잡음").
  for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}

describe('openZipAsync — 문서 열기 경로', () => {
  it('엔트리 이름과 텍스트를 읽는다 (stored · deflate 둘 다)', async () => {
    const stored = zipSync({ 'a/b.xml': strToU8('<r>안녕</r>') }, { level: 0 });
    const zipped = makeZip({ 'c.txt': 'hi '.repeat(1000) });
    const zip = await openZipAsync(stored.slice().buffer);
    expect(zip.names()).toEqual(['a/b.xml']);
    expect(zip.text('a/b.xml')).toBe('<r>안녕</r>');
    const z2 = await openZipAsync(zipped);
    expect(z2.text('c.txt')).toBe('hi '.repeat(1000));
    expect(z2.text('없음.xml')).toBeNull();
    expect(z2.bytes('없음.xml')).toBeNull();
    expect(z2.has('없음.xml')).toBe(false);
  });

  it('zip 이 아니면 DOC_CORRUPT', async () => {
    await expect(openZipAsync(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)).rejects.toMatchObject({ code: 'DOC_CORRUPT' });
    const bogus = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await expect(openZipAsync(bogus.buffer)).rejects.toMatchObject({ code: 'DOC_CORRUPT' });
  });

  it('깨진 deflate 데이터는 DOC_CORRUPT', async () => {
    const data = rawZip([{ name: 'word/document.xml', method: 8, data: new Uint8Array([0xff, 0xff, 0xff, 0xff]), originalSize: 10 }]);
    await expect(openZipAsync(data)).rejects.toMatchObject({ code: 'DOC_CORRUPT' });
  });

  it('선언한 크기보다 많이 풀리는 엔트리는 DOC_CORRUPT — 총량 상한을 선언값으로 우회하지 못한다', async () => {
    const data = rawZip([{ name: 'x.xml', method: 8, data: bombDeflate(0, DOC_XML), originalSize: 4 }]);
    await expect(openZipAsync(data)).rejects.toMatchObject({ code: 'DOC_CORRUPT' });
  });

  it('해제 총량 상한 · filter · 엔트리 수 상한은 openZip 과 같다', async () => {
    const CAP = 4096;
    await expect(openZipAsync(makeZip({ 'big.txt': 'A'.repeat(CAP + 1) }), { maxUnzippedBytes: CAP }))
      .rejects.toMatchObject({ code: 'DOC_TOO_LARGE' });
    const data = makeZip({ 'word/document.xml': '<d/>', 'word/media/big.bin': 'A'.repeat(CAP * 2) });
    const zip = await openZipAsync(data, { maxUnzippedBytes: CAP, filter: (n) => !n.startsWith('word/media/') });
    expect(zip.names()).toEqual(['word/document.xml']);
    expect(zip.bytes('word/media/big.bin')).toBeNull();
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) files[`f${i}.txt`] = 'x';
    await expect(openZipAsync(makeZip(files), { filter: () => false })).rejects.toMatchObject({ code: 'DOC_TOO_LARGE' });
  });

  it('출력 0 인 동적 블록 2만 개(≈580KB)를 1.5초 안에 풀고 뒤의 내용을 돌려준다', async () => {
    // 종전(fflate unzipSync): 같은 입력이 ~3.8초 동기 정지였다(1MB 는 9.1초) — 블록마다 2^15 칸 표를 두 번 만든다.
    // 문서 열기 경로는 이제 브라우저 내장 압축 해제(zlib)를 쓴다 — 블록당 표 비용이 부호 수에 비례해(최대 1444칸)
    // 같은 입력이 수십 ms 다.
    const data = bombZip(20_000);
    const t0 = performance.now();
    const zip = await openZipAsync(data);
    const ms = performance.now() - t0;
    expect(zip.text('word/document.xml')).toBe(new TextDecoder().decode(DOC_XML));
    expect(ms, `openZipAsync ${Math.round(ms)}ms`).toBeLessThan(1500);
  });

  it('해제 도중 취소하면 ABORTED 로 끝난다 — 남은 조각을 풀지 않는다', async () => {
    const big = noise(256 * 1024);
    const zipped = zipSync({ 'word/document.xml': big });
    const ac = new AbortController();
    let t = 0;
    const p = openZipAsync(zipped.slice().buffer, { signal: ac.signal, testing: { now: () => (t += 50), sliceMs: 40 } });
    setTimeout(() => ac.abort(), 0);
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('이미 취소된 신호면 아무것도 풀지 않고 ABORTED', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(openZipAsync(makeZip({ 'a.txt': 'x' }), { signal: ac.signal })).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('시간 조각(sliceMs)마다 이벤트 루프에 양보한다 — 앞에 걸어 둔 타이머가 해제 도중에 돈다', async () => {
    // stored 엔트리만이면 해제는 await 마이크로태스크뿐이라, 양보하지 않으면 타이머는 끝난 뒤에야 돈다.
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 5; i++) files[`f${i}.bin`] = noise(1024, i + 1);
    const stored = zipSync(files, { level: 0 });
    const order: string[] = [];
    setTimeout(() => order.push('timer'), 0);
    let t = 0;
    await openZipAsync(stored.slice().buffer, { testing: { now: () => (t += 50), sliceMs: 40 } });
    order.push('done');
    expect(order).toEqual(['timer', 'done']);
  });

  it('해제에 쓴 시간이 작업 상한을 넘으면 DOC_TOO_LARGE — 작업량 자체의 상한', async () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 10; i++) files[`f${i}.bin`] = noise(1024, i + 1);
    const stored = zipSync(files, { level: 0 });
    let t = 0;
    await expect(openZipAsync(stored.slice().buffer, { testing: { now: () => (t += 50), sliceMs: 40, maxActiveMs: 120 } }))
      .rejects.toMatchObject({ code: 'DOC_TOO_LARGE' });
  });

  it('작업 상한의 기본값을 리터럴로 고정한다', () => {
    expect(MAX_INFLATE_ACTIVE_MS).toBe(20_000);
    expect(ZIP_SLICE_MS).toBe(40);
  });
});
