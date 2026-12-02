import { describe, it, expect } from 'vitest';
import { collectImages, throwIfAborted, type ImageCandidate } from '../common';
import type { ImageFitter } from '../image-fit';
import type { ZipIndex } from '../types';

/** 경로 → 바이트만 아는 가짜 zip. 바이트 내용은 경로를 담아 fit 이 어느 그림인지 알게 한다. */
function fakeZip(paths: Iterable<string>): ZipIndex {
  const set = new Set(paths);
  return {
    names: () => [...set],
    has: (n) => set.has(n),
    text: () => null,
    bytes: (n) => (set.has(n) ? new TextEncoder().encode(n) : null),
  };
}

/** 받은 바이트(=경로)를 base64 자리에 되돌려, 어느 그림이 채택됐는지 단언할 수 있게 한다. */
function countingFit(accept = true): { fit: ImageFitter; calls: () => number } {
  let n = 0;
  const fit: ImageFitter = async (bytes) => {
    n += 1;
    if (!accept) return null;
    return { base64: new TextDecoder().decode(bytes), width: 100, height: 100, mimeType: 'image/png' };
  };
  return { fit, calls: () => n };
}

const unique = (n: number): ImageCandidate[] => Array.from({ length: n }, (_, i) => ({ path: `m/${i}.png`, unitIndex: i }));

describe('collectImages — 예산', () => {
  it('같은 경로의 중복 참조는 검사 예산을 쓰지 않는다 — 401번 재사용된 로고 뒤의 고유 그림도 채택', async () => {
    const candidates: ImageCandidate[] = [
      ...Array.from({ length: 401 }, (_, i) => ({ path: 'm/logo.png', unitIndex: i })),
      { path: 'm/unique.png', unitIndex: 401 },
    ];
    const { fit } = countingFit();
    const out = await collectImages(candidates, fakeZip(['m/logo.png', 'm/unique.png']), fit);
    expect(out.images.map((i) => [i.base64, i.unitIndex])).toEqual([['m/logo.png', 0], ['m/unique.png', 401]]);
    expect(out.imageBudgetExceeded).toBe(false);
  });

  it('고유 경로 401개 → 400개만 검사하고 예산 초과 표식을 세운다', async () => {
    const c = unique(401);
    const { fit, calls } = countingFit(false);
    const out = await collectImages(c, fakeZip(c.map((x) => x.path!)), fit);
    expect(calls()).toBe(400);
    expect(out.imageBudgetExceeded).toBe(true);
  });

  it('고유 경로 정확히 400개면 예산 초과가 아니다', async () => {
    const c = unique(400);
    const { fit, calls } = countingFit(false);
    const out = await collectImages(c, fakeZip(c.map((x) => x.path!)), fit);
    expect(calls()).toBe(400);
    expect(out.imageBudgetExceeded).toBe(false);
  });

  it('고유 그림 51개 → 50개 채택 + 표식', async () => {
    const c = unique(51);
    const { fit } = countingFit();
    const out = await collectImages(c, fakeZip(c.map((x) => x.path!)), fit);
    expect(out.images).toHaveLength(50);
    expect(out.imageBudgetExceeded).toBe(true);
  });

  it('경로 없음·바이트 없음·fit null 은 건너뛴다', async () => {
    const c: ImageCandidate[] = [
      { path: null, unitIndex: 0 }, { path: undefined, unitIndex: 0 }, { path: 'm/missing.png', unitIndex: 1 },
      { path: 'm/ok.png', unitIndex: 2 },
    ];
    const { fit } = countingFit();
    const out = await collectImages(c, fakeZip(['m/ok.png']), fit);
    expect(out.images.map((i) => i.unitIndex)).toEqual([2]);
    const rejected = await collectImages(c, fakeZip(['m/ok.png']), countingFit(false).fit);
    expect(rejected.images).toEqual([]);
    expect(rejected.imageBudgetExceeded).toBe(false);
  });

  it('취소된 signal 이면 ABORTED', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(collectImages(unique(1), fakeZip(['m/0.png']), countingFit().fit, ctrl.signal))
      .rejects.toMatchObject({ code: 'ABORTED' });
    expect(() => throwIfAborted(ctrl.signal)).toThrow();
    expect(() => throwIfAborted(undefined)).not.toThrow();
  });
});

/** 경로 → 지정한 바이트를 돌려주는 가짜 zip. */
function bytesZip(files: Record<string, Uint8Array>): ZipIndex {
  return {
    names: () => Object.keys(files),
    has: (n) => n in files,
    text: () => null,
    bytes: (n) => files[n] ?? null,
  };
}

/** 내용이 다른 그림 바이트 — 길이 · 앞 · 뒤가 모두 같고 가운데 한 바이트만 다르게 만들 수 있다. */
function picture(len: number, seed: number, poke?: number): Uint8Array {
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i++) b[i] = (i * 31 + seed) & 255;
  if (poke !== undefined) b[poke] = (b[poke]! + 1) & 255;
  return b;
}

/** 받은 바이트 수와 첫 바이트를 base64 자리에 — 어느 그림이 채택됐는지 단언한다. */
function echoFit(): { fit: ImageFitter; calls: () => number } {
  let n = 0;
  const fit: ImageFitter = async (bytes) => {
    n += 1;
    return { base64: `${bytes.length}:${bytes[0]}`, width: 100, height: 100, mimeType: 'image/png' };
  };
  return { fit, calls: () => n };
}

// QA36(Low): 중복 제거가 zip 경로만 봤다 — 같은 그림이 다른 파트로 들어 있는 문서(PPTX 의 슬라이드 복사 · 다른 덱에서
// 붙여 넣기, HWPX 의 BinData 중복)는 같은 로고가 Vision 예산을 여러 장 먹었다. PDF 경로(imageSignature)처럼 내용으로도 거른다.
describe('collectImages — 내용 중복 제거 (QA36)', () => {
  it('경로가 달라도 바이트가 같은 그림은 처음 나온 단위에만 붙이고, 다시 디코드하지 않는다', async () => {
    const logo = picture(5000, 1);
    const zip = bytesZip({ 'ppt/media/image1.png': logo, 'ppt/media/image7.png': logo.slice(), 'ppt/media/fig.png': picture(5000, 2) });
    const c: ImageCandidate[] = [
      { path: 'ppt/media/image1.png', unitIndex: 0 },
      { path: 'ppt/media/image7.png', unitIndex: 3 },
      { path: 'ppt/media/fig.png', unitIndex: 4 },
    ];
    const { fit, calls } = echoFit();
    const out = await collectImages(c, zip, fit);
    expect(out.images.map((i) => i.unitIndex)).toEqual([0, 4]);
    expect(calls()).toBe(2);
    expect(out.imageBudgetExceeded).toBe(false);
  });

  it('길이 · 앞 · 뒤가 같아도 가운데가 다르면 다른 그림이다 — 표본만으로 판정하지 않는다', async () => {
    const a = picture(300_000, 5);
    const b = picture(300_000, 5, 150_001);
    const { fit } = echoFit();
    const out = await collectImages(
      [{ path: 'a.png', unitIndex: 0 }, { path: 'b.png', unitIndex: 1 }],
      bytesZip({ 'a.png': a, 'b.png': b }),
      fit,
    );
    expect(out.images.map((i) => i.unitIndex)).toEqual([0, 1]);
  });

  it('같은 그림의 사본 60개가 50장 예산을 채우지 않는다 — 사본 뒤의 고유 그림이 채택된다', async () => {
    const logo = picture(2000, 9);
    const files: Record<string, Uint8Array> = {};
    const c: ImageCandidate[] = [];
    for (let i = 0; i < 60; i++) { files[`m/logo${i}.png`] = logo.slice(); c.push({ path: `m/logo${i}.png`, unitIndex: i }); }
    files['m/late.png'] = picture(2000, 10);
    c.push({ path: 'm/late.png', unitIndex: 60 });
    const out = await collectImages(c, bytesZip(files), echoFit().fit);
    expect(out.images.map((i) => i.unitIndex)).toEqual([0, 60]);
    expect(out.imageBudgetExceeded).toBe(false);
  });
});
