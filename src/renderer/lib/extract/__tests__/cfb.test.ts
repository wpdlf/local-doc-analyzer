import { describe, it, expect } from 'vitest';
import { openCfb, MAX_CFB_ENTRIES } from '../cfb';
import { buildCfb, toArrayBuffer } from '../../../../../test/fixtures/cfb-builder';

const fill = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);
const codeOf = (fn: () => unknown): string => {
  try { fn(); } catch (e) { return String((e as { code?: string }).code); }
  return 'no-throw';
};
const poke32 = (bytes: Uint8Array, off: number, v: number) => new DataView(bytes.buffer, bytes.byteOffset).setUint32(off, v >>> 0, true);

/**
 * fn 이 도는 동안 길이 인자로 만든 Uint8Array · Uint32Array 의 최대 바이트 수와 실패 코드(QA36). 크기 필드를 믿고
 * 버퍼부터 잡는지 본다 — 그 검사가 빠져도 뒤의 체인 검사가 DOC_CORRUPT 를 내므로 코드만으로는 가려지지 않는다.
 * 64MB 를 넘는 요청은 실제로 잡지 않고 던진다(검사가 빠진 코드가 GB 단위를 할당하지 않게).
 */
function allocationsDuring(fn: () => unknown): { code: string; maxBytes: number } {
  const saved = { Uint8Array: globalThis.Uint8Array, Uint32Array: globalThis.Uint32Array };
  let maxBytes = 0;
  const watch = <C extends Uint8ArrayConstructor | Uint32ArrayConstructor>(Ctor: C): C => new Proxy(Ctor, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number') {
        const bytes = args[0] * target.BYTES_PER_ELEMENT;
        maxBytes = Math.max(maxBytes, bytes);
        if (bytes > 64 * 2 ** 20) throw new Error(`typed array of ${bytes} bytes`);
      }
      return Reflect.construct(target, args, newTarget) as object;
    },
  });
  globalThis.Uint8Array = watch(saved.Uint8Array);
  globalThis.Uint32Array = watch(saved.Uint32Array);
  try {
    const code = codeOf(fn);
    return { code, maxBytes };
  } finally {
    globalThis.Uint8Array = saved.Uint8Array;
    globalThis.Uint32Array = saved.Uint32Array;
  }
}

describe('openCfb — 정상 경로', () => {
  it('일반 섹터 스트림 · 미니 스트림 · 중첩 저장소 경로를 그대로 읽는다', () => {
    const big = fill(5000, 1);
    const small = fill(100, 2);
    const nested = fill(70, 3);
    const idx = openCfb(toArrayBuffer(buildCfb({ FileHeader: small, 'BodyText/Section0': big, 'BinData/BIN0001.jpg': nested }).bytes));
    expect(idx.names().sort()).toEqual(['BinData/BIN0001.jpg', 'BodyText/Section0', 'FileHeader']);
    expect(idx.bytes('BodyText/Section0')).toEqual(big);
    expect(idx.bytes('FileHeader')).toEqual(small);
    expect(idx.bytes('BinData/BIN0001.jpg')).toEqual(nested);
    expect(idx.has('BodyText')).toBe(false); // 저장소는 스트림이 아니다
    expect(idx.bytes('없음')).toBeNull();
  });

  it('크기 0 스트림은 빈 바이트다', () => {
    expect(openCfb(toArrayBuffer(buildCfb({ empty: new Uint8Array(0) }).bytes)).bytes('empty')).toEqual(new Uint8Array(0));
  });

  it('미니 스트림 경계 — 4095 바이트(미니)와 4096 바이트(일반)를 둘 다 읽는다', () => {
    const a = fill(4095, 4);
    const b = fill(4096, 5);
    const idx = openCfb(toArrayBuffer(buildCfb({ a, b }).bytes));
    expect(idx.bytes('a')).toEqual(a);
    expect(idx.bytes('b')).toEqual(b);
  });

  it('FAT 섹터가 109개를 넘으면 DIFAT 체인을 따라간다 (~7MB)', () => {
    const big = fill(7_400_000, 9);
    const layout = buildCfb({ big });
    expect(layout.difatSectorCount).toBeGreaterThan(0);
    const out = openCfb(toArrayBuffer(layout.bytes)).bytes('big')!;
    expect(out.length).toBe(big.length);
    expect(out.subarray(0, 1000)).toEqual(big.subarray(0, 1000));
    expect(out.subarray(-1000)).toEqual(big.subarray(-1000));
  });

  it('v4(4096 바이트 섹터) — 헤더가 한 섹터를 차지하고, 일반·미니 스트림·중첩 저장소를 그대로 읽는다', () => {
    const big = fill(20_000, 4);
    const small = fill(300, 5);
    const layout = buildCfb({ EncryptionInfo: small, EncryptedPackage: big, 'a/b': fill(64, 6) }, { sectorSize: 4096 });
    const dv = new DataView(layout.bytes.buffer, layout.bytes.byteOffset);
    expect(dv.getUint16(26, true)).toBe(4); // major version
    expect(dv.getUint16(30, true)).toBe(12); // sector shift
    expect(layout.bytes.length % 4096).toBe(0);
    const idx = openCfb(toArrayBuffer(layout.bytes));
    expect(idx.names().sort()).toEqual(['EncryptedPackage', 'EncryptionInfo', 'a/b']);
    expect(idx.bytes('EncryptedPackage')).toEqual(big);
    expect(idx.bytes('EncryptionInfo')).toEqual(small);
    expect(idx.bytes('a/b')).toEqual(fill(64, 6));
  });

  it('v4 에서 FAT 섹터가 둘 이상이어도 읽는다 (5MB)', () => {
    // v4 FAT 섹터 하나가 1024 섹터(4MB)를 덮는다 — 5MB 면 FAT 섹터 둘. DIFAT 까지는 ~446MB 가 필요해 보지 않는다.
    const big = fill(5_000_000, 7);
    const layout = buildCfb({ big }, { sectorSize: 4096 });
    const out = openCfb(toArrayBuffer(layout.bytes)).bytes('big')!;
    expect(out.length).toBe(big.length);
    expect(out.subarray(-1000)).toEqual(big.subarray(-1000));
  });

  it(`디렉터리 항목이 정확히 ${MAX_CFB_ENTRIES}개면 연다 (경계)`, () => {
    const streams: Record<string, Uint8Array> = {};
    for (let i = 0; i < MAX_CFB_ENTRIES - 1; i++) streams[`s${i}`] = new Uint8Array(0); // + 루트 = MAX
    expect(openCfb(toArrayBuffer(buildCfb(streams).bytes)).names()).toHaveLength(MAX_CFB_ENTRIES - 1);
  });
});

describe('openCfb — 손상 · 공격 입력', () => {
  it('CFB 매직이 아니거나 헤더보다 짧으면 DOC_CORRUPT', () => {
    expect(codeOf(() => openCfb(new ArrayBuffer(600)))).toBe('DOC_CORRUPT');
    const short = buildCfb({ a: fill(10, 1) }).bytes.slice(0, 100);
    expect(codeOf(() => openCfb(toArrayBuffer(short)))).toBe('DOC_CORRUPT');
  });

  it('섹터 크기 필드가 9·12 가 아니면 DOC_CORRUPT', () => {
    const b = buildCfb({ a: fill(10, 1) }).bytes;
    new DataView(b.buffer).setUint16(30, 20, true);
    expect(codeOf(() => openCfb(toArrayBuffer(b)))).toBe('DOC_CORRUPT');
  });

  it('FAT 순환(뒤 섹터가 앞 섹터를 가리킴)은 무한 루프가 아니라 DOC_CORRUPT', () => {
    const layout = buildCfb({ big: fill(5000, 1) });
    const s = layout.startSector('big');
    poke32(layout.bytes, layout.fatEntryOffset(s + 1), s);
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)).bytes('big'))).toBe('DOC_CORRUPT');
  });

  it('미니 FAT 순환도 DOC_CORRUPT', () => {
    const layout = buildCfb({ small: fill(200, 1) }); // 미니 섹터 4개
    const s = layout.startSector('small');
    poke32(layout.bytes, layout.miniFatEntryOffset(s + 1), s);
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)).bytes('small'))).toBe('DOC_CORRUPT');
  });

  it('디렉터리 섹터 체인 순환(크기 없이 끝까지 따라가는 체인)도 DOC_CORRUPT', () => {
    // 스트림(takeChain)이 아니라 디렉터리·미니 FAT 를 읽는 walkChain 쪽 — 위 두 순환 테스트는 이 길을 지나지 않는다.
    const layout = buildCfb({ a: fill(10, 1) });
    const dirStart = new DataView(layout.bytes.buffer, layout.bytes.byteOffset).getUint32(48, true);
    poke32(layout.bytes, layout.fatEntryOffset(dirStart), dirStart);
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)))).toBe('DOC_CORRUPT');
  });

  it('디렉터리 형제 링크 순환은 DOC_CORRUPT', () => {
    const layout = buildCfb({ a: fill(10, 1), b: fill(10, 2) });
    poke32(layout.bytes, layout.entryOffset('b') + 72, layout.entryIndex('b'));
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)))).toBe('DOC_CORRUPT');
  });

  it('저장소 중첩이 32단을 넘으면 DOC_CORRUPT (32단은 연다)', () => {
    const deep = (n: number) => `${Array.from({ length: n }, () => 'd').join('/')}/s`;
    expect(openCfb(toArrayBuffer(buildCfb({ [deep(32)]: fill(10, 1) }).bytes)).has(deep(32))).toBe(true);
    expect(codeOf(() => openCfb(toArrayBuffer(buildCfb({ [deep(33)]: fill(10, 1) }).bytes)))).toBe('DOC_CORRUPT');
  });

  it('범위 밖 시작 섹터는 DOC_CORRUPT', () => {
    const layout = buildCfb({ big: fill(5000, 1) });
    poke32(layout.bytes, layout.entryOffset('big') + 116, 0x00ffffff);
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)).bytes('big'))).toBe('DOC_CORRUPT');
  });

  it('스트림 크기가 체인보다 길면 DOC_CORRUPT', () => {
    const layout = buildCfb({ big: fill(5000, 1) });
    poke32(layout.bytes, layout.entryOffset('big') + 120, 9000);
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)).bytes('big'))).toBe('DOC_CORRUPT');
  });

  it('스트림 크기가 파일보다 크면 버퍼를 잡기 전에 DOC_CORRUPT', () => {
    const layout = buildCfb({ big: fill(5000, 1) });
    poke32(layout.bytes, layout.entryOffset('big') + 120, 0x7fffffff);
    // 코드만 보면 체인 검사(takeChain)도 DOC_CORRUPT 를 낸다 — "버퍼를 잡기 전에" 는 할당 크기로 본다(QA36).
    const r = allocationsDuring(() => openCfb(toArrayBuffer(layout.bytes)).bytes('big'));
    expect(r.code).toBe('DOC_CORRUPT');
    expect(r.maxBytes).toBeLessThanOrEqual(layout.bytes.length);
  });

  it('미니 스트림(루트 항목) 크기가 파일보다 크면 버퍼를 잡기 전에 DOC_CORRUPT (QA36)', () => {
    const layout = buildCfb({ small: fill(200, 1) });
    poke32(layout.bytes, layout.entryOffset('') + 120, 0x7fffffff);
    const r = allocationsDuring(() => openCfb(toArrayBuffer(layout.bytes)).bytes('small'));
    expect(r.code).toBe('DOC_CORRUPT');
    expect(r.maxBytes).toBeLessThanOrEqual(layout.bytes.length);
  });

  it('FAT 섹터 수가 파일 섹터 수를 넘으면 FAT 배열을 잡기 전에 DOC_CORRUPT — DIFAT 체인이 실제로 있어도 (QA36)', () => {
    // v4: DIFAT 섹터 하나가 FAT 섹터 번호 1023개를 담고, FAT 섹터 하나는 FAT 배열 4KB 가 된다. DIFAT 125개(0.5MB)로
    // numFat 127,984 를 채우면 FAT 배열이 524MB 다(DIFAT 이 없으면 DIFAT 체인 검사가 먼저 막아 이 검사를 못 본다).
    const SEC = 4096;
    const PER = SEC / 4 - 1;
    const DIFAT = 125;
    const base = buildCfb({ a: fill(10, 1) }, { sectorSize: SEC }).bytes;
    const first = base.length / SEC - 1; // 덧붙일 첫 섹터 번호(헤더가 -1 자리)
    const bytes = new Uint8Array(base.length + DIFAT * SEC);
    bytes.set(base);
    for (let i = 0; i < DIFAT; i++) poke32(bytes, (first + i + 1) * SEC + PER * 4, i < DIFAT - 1 ? first + i + 1 : 0xfffffffe);
    poke32(bytes, 44, 109 + DIFAT * PER); // FAT 섹터 수
    poke32(bytes, 68, first); // DIFAT 시작
    poke32(bytes, 72, DIFAT); // DIFAT 섹터 수
    const r = allocationsDuring(() => openCfb(toArrayBuffer(bytes)));
    expect(r.code).toBe('DOC_CORRUPT');
    expect(r.maxBytes).toBeLessThanOrEqual(bytes.length);
  });

  it('스트림의 마지막 섹터가 잘린 파일 끝에 걸리면 DOC_CORRUPT — 0 으로 채운 바이트를 내지 않는다 (QA36)', () => {
    // 마지막 섹터는 섹터 수에 들어가고(잘린 꼬리도 센다) 읽을 때 길이로 거른다 — 그 길이 검사를 본다.
    const layout = buildCfb({ big: fill(5000, 1) }); // 10 섹터
    const n = layout.bytes.length / 512 - 1; // 덧붙일 섹터 번호
    const bytes = new Uint8Array(layout.bytes.length + 100); // 512 중 100 바이트만 있는 섹터
    bytes.set(layout.bytes);
    poke32(bytes, layout.fatEntryOffset(layout.startSector('big') + 8), n); // 10번째 섹터 → 잘린 섹터
    poke32(bytes, layout.fatEntryOffset(n), 0xfffffffe);
    expect(codeOf(() => openCfb(toArrayBuffer(bytes)).bytes('big'))).toBe('DOC_CORRUPT');
  });

  it('미니 스트림이 미니 섹터 체인보다 짧으면(잘림) DOC_CORRUPT — 0 으로 채운 바이트를 내지 않는다 (QA36)', () => {
    const layout = buildCfb({ small: fill(200, 1) }); // 미니 섹터 4개 = 256 바이트
    poke32(layout.bytes, layout.entryOffset('') + 120, 128); // 루트(미니 스트림) 크기를 2 미니 섹터로
    expect(codeOf(() => openCfb(toArrayBuffer(layout.bytes)).bytes('small'))).toBe('DOC_CORRUPT');
  });

  it(`디렉터리 항목이 ${MAX_CFB_ENTRIES}개를 넘으면 DOC_TOO_LARGE`, () => {
    const streams: Record<string, Uint8Array> = {};
    for (let i = 0; i < MAX_CFB_ENTRIES; i++) streams[`s${i}`] = new Uint8Array(0); // + 루트 = MAX + 1
    expect(codeOf(() => openCfb(toArrayBuffer(buildCfb(streams).bytes)))).toBe('DOC_TOO_LARGE');
  });
});
