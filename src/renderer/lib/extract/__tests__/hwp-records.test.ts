import { describe, it, expect, vi } from 'vitest';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { deflateSync, Inflate } from 'fflate';
import { TAG, RECORD_COST, INFLATE_CHUNK, parseRecords, buildTree, inflateBudgeted, readParaText, ctrlIdAt, stripPua } from '../hwp-records';
import { T, serialize, para, table, cell } from '../../../../../test/fixtures/hwp-builder';
import { emptyBlockBomb } from './helpers/deflate-bomb';

const codeOf = (fn: () => unknown): string => {
  try { fn(); } catch (e) { return String((e as { code?: string }).code); }
  return 'no-throw';
};
const failCode = (p: Promise<unknown>) => p.then(() => 'no-throw', (e) => String((e as { code?: string }).code));
const u16s = (...units: number[]) => {
  const b = new Uint8Array(units.length * 2);
  units.forEach((u, i) => { b[i * 2] = u & 0xff; b[i * 2 + 1] = u >>> 8; });
  return b;
};
// 큰 바이트 배열의 toEqual 은 원소마다 재귀 비교라 200KB 한 번에 0.25초가 든다(커버리지 계측 아래 CI 에서는
// 1초 이상 — 아래 무압축 블록 테스트가 2.8초까지 갔다). 길이와 바이트가 같은지만 보면 되는 자리에 쓴다.
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
let seed = 1;
// xorshift32 — LCG 상위 바이트는 규칙이 남아 100KB 가 16KB 미만으로 압축된다
const noise = (n: number) => Uint8Array.from({ length: n }, () => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed & 0xff;
});

describe('레코드 분해', () => {
  it('TAG 는 스펙 값이다 — 작성기의 독립 상수와 대조', () => {
    expect(TAG).toMatchObject({
      DOCUMENT_PROPERTIES: T.DOCUMENT_PROPERTIES, BIN_DATA: T.BIN_DATA, PARA_SHAPE: T.PARA_SHAPE,
      PARA_HEADER: T.PARA_HEADER, PARA_TEXT: T.PARA_TEXT, CTRL_HEADER: T.CTRL_HEADER, LIST_HEADER: T.LIST_HEADER,
      SHAPE_COMPONENT: T.SHAPE_COMPONENT, TABLE: T.TABLE, SHAPE_COMPONENT_PICTURE: T.PICTURE, EQEDIT: T.EQEDIT,
    });
  });

  it('태그·레벨·크기를 분해하고 레벨로 트리를 묶는다', () => {
    const flat = parseRecords(serialize([para(['앞', table(1, 1, [cell(0, 0, '칸')])])]));
    expect(flat.map((r) => [r.tag, r.level])).toEqual([
      [T.PARA_HEADER, 0], [T.PARA_TEXT, 1], [T.PARA_CHAR_SHAPE, 1], [T.CTRL_HEADER, 1],
      [T.TABLE, 2], [T.LIST_HEADER, 2], [T.PARA_HEADER, 2], [T.PARA_TEXT, 3], [T.PARA_CHAR_SHAPE, 3],
    ]);
    const [root] = buildTree(flat);
    expect(root!.children.map((c) => c.tag)).toEqual([T.PARA_TEXT, T.PARA_CHAR_SHAPE, T.CTRL_HEADER]);
    expect(root!.children[2]!.children.map((c) => c.tag)).toEqual([T.TABLE, T.LIST_HEADER, T.PARA_HEADER]);
  });

  it('크기 필드가 0xFFF 면 다음 4바이트가 실제 크기다', () => {
    const [r] = parseRecords(serialize([{ tag: T.PARA_TEXT, data: new Uint8Array(5000).fill(7) }]));
    expect(r!.data.length).toBe(5000);
  });

  it('크기가 남은 바이트를 넘거나 헤더가 잘리면 DOC_CORRUPT', () => {
    const b = serialize([{ tag: T.PARA_TEXT, data: new Uint8Array(10) }]);
    expect(codeOf(() => parseRecords(b.slice(0, 8)))).toBe('DOC_CORRUPT');
    expect(codeOf(() => parseRecords(b.slice(0, 2)))).toBe('DOC_CORRUPT');
  });

  it('레코드마다 고정 비용(RECORD_COST)을 예산에서 뺀다 — 크기 0 레코드 수로 메모리를 부풀리면 DOC_TOO_LARGE (QA36)', () => {
    // 크기 0 레코드는 4바이트라 deflate 로 ~1000:1 이다. 푼 바이트만 세면 300MB 예산 안에서 레코드가 수천만 개가
    // 되어(레코드당 힙 ~213B) 렌더러가 OOM 으로 죽었다.
    const zeroRecords = (n: number) => serialize(Array.from({ length: n }, () => ({ tag: T.PARA_CHAR_SHAPE, data: new Uint8Array(0) })));
    const ok = { remaining: 100 * RECORD_COST };
    expect(parseRecords(zeroRecords(100), ok)).toHaveLength(100);
    expect(ok.remaining).toBe(0);
    expect(codeOf(() => parseRecords(zeroRecords(101), { remaining: 100 * RECORD_COST }))).toBe('DOC_TOO_LARGE');
    // 4만 개(160KB)는 바이트로는 1MB 예산의 16% 지만 레코드 비용은 ~10MB 다
    expect(codeOf(() => parseRecords(zeroRecords(40_000), { remaining: 1_000_000 }))).toBe('DOC_TOO_LARGE');
  });

  it('레벨이 건너뛰어도(손상) 가장 가까운 얕은 조상에 붙는다', () => {
    const flat = [0, 3, 1].map((level) => ({ tag: 1, level, data: new Uint8Array(0), children: [] }));
    const roots = buildTree(flat);
    expect(roots).toHaveLength(1);
    expect(roots[0]!.children.map((c) => c.level)).toEqual([3, 1]);
  });
});

describe('inflateBudgeted — 문서 전체 누적 예산', () => {
  it('여러 청크로 나뉘는 입력(>16KB 압축)도 원문을 복원한다', async () => {
    const src = noise(100_000);
    const z = deflateSync(src);
    expect(z.length).toBeGreaterThan(16 * 1024);
    expect(await inflateBudgeted(z, { remaining: 1_000_000 })).toEqual(src);
  });

  it('여러 블록 · 여러 청크에 걸친 텍스트형 스트림을 끝까지 푼다 — 마지막 블록이 시작됐다고 끝난 것이 아니다', async () => {
    // streamEnded 는 "마지막 블록 표시(f)" 와 "진행 중인 블록 없음(!l)" 둘 다 봐야 한다. 마지막 블록이 청크 경계에
    // 걸리면 f 만 서고 l 은 남는다 — 그때 멈추면 구역 끝이 조용히 잘린다. 크기를 고루 바꿔 경계 위치를 흩는다.
    let seed = 1;
    const words = Array.from({ length: 400 }, (_, i) => `낱말${i} `);
    for (let k = 0; k < 35; k++) {
      const n = 3_000 + k * 29_989;
      let s = '';
      while (s.length < n) { seed = (seed * 1_103_515_245 + 12_345) >>> 0; s += words[seed % words.length]; }
      const src = new TextEncoder().encode(s);
      const z = new Uint8Array(deflateRawSync(src));
      const out = await inflateBudgeted(z, { remaining: 1e9 });
      expect(out.length).toBe(src.length);
      expect(Buffer.compare(out, src)).toBe(0);
    }
  });

  it('예산은 호출 사이에 누적된다 — 각각은 상한 안이어도 합이 넘으면 DOC_TOO_LARGE', async () => {
    const budget = { remaining: 150_000 };
    const z = deflateSync(noise(100_000));
    await inflateBudgeted(z, budget);
    expect(await failCode(inflateBudgeted(z, budget))).toBe('DOC_TOO_LARGE');
  });

  it('압축 폭탄은 다 풀기 전에 멈춘다', async () => {
    // 폭탄은 네이티브 zlib 으로 만든다(같은 raw deflate). fflate 의 JS 압축은 커버리지 계측 아래에서 6배
    // 느려져(로컬 0.2 → 1.2초, CI 2.6~5.1초) 이 테스트 시간의 90% 를 **검사 대상이 아닌 준비**가 썼고,
    // 기본 제한 5초를 넘겨 커버리지 게이트를 깼다. 네이티브는 계측과 무관하게 0.07초다.
    const bomb = new Uint8Array(deflateRawSync(new Uint8Array(50_000_000)));
    const budget = { remaining: 1_000_000 };
    expect(await failCode(inflateBudgeted(bomb, budget))).toBe('DOC_TOO_LARGE');
    expect(budget.remaining).toBeGreaterThan(-20_000_000); // 50MB 를 다 푼 뒤가 아니다
  });

  it('스트림 끝 뒤의 꼬리 바이트는 버리고 푼 내용을 낸다 — 꼬리를 계속 밀어 넣지 않는다(O(n²) 방지)', async () => {
    // fflate Inflate 는 스트림이 끝난 뒤 push 된 바이트를 소비하지 않고 내부 버퍼에 이어 붙여 매번 복사한다.
    // 꼬리가 크면 push 횟수 × 버퍼 크기 = O(n²) 이고, 출력이 없어 예산도 걸리지 않는다.
    const src = noise(1_000);
    const z = deflateSync(src);
    const padded = new Uint8Array(z.length + 8 * 1024 * 1024);
    padded.set(z, 0);
    const push = vi.spyOn(Inflate.prototype, 'push');
    try {
      const t0 = performance.now();
      expect(await inflateBudgeted(padded, { remaining: 1_000_000 })).toEqual(src);
      // 8MB 꼬리를 청크마다 다 넣으면 수백~수천 회다. 스트림이 첫 청크에서 끝나므로 한 번이면 된다.
      expect(push.mock.calls.length).toBeLessThanOrEqual(2);
      expect(performance.now() - t0).toBeLessThan(2_000);
    } finally {
      push.mockRestore();
    }
  });

  it('여러 청크에 걸친 스트림 뒤의 꼬리도 버린다 — 끝난 뒤로는 push 하지 않는다', async () => {
    const src = noise(100_000);
    const z = deflateSync(src);
    const padded = new Uint8Array(z.length + 4 * 1024 * 1024);
    padded.set(z, 0);
    const push = vi.spyOn(Inflate.prototype, 'push');
    try {
      expect(await inflateBudgeted(padded, { remaining: 1_000_000 })).toEqual(src);
      // 청크 크기는 push 시간에 따라 바뀐다(아래 QA36) — 횟수 대신 밀어 넣은 바이트로 본다: 스트림 끝을 넘는 것은
      // 끝을 담은 청크 하나뿐이다.
      const pushed = push.mock.calls.reduce((n, c) => n + (c[0] as Uint8Array).length, 0);
      expect(pushed).toBeLessThanOrEqual(z.length + INFLATE_CHUNK);
    } finally {
      push.mockRestore();
    }
  });

  it('저장(무압축) 블록은 push 에 출력이 0 일 수 있다 — 그것을 스트림 끝으로 오인하지 않는다', async () => {
    const src = noise(200_000);
    const z = deflateSync(src, { level: 0 });
    const padded = new Uint8Array(z.length + 100_000);
    padded.set(z, 0);
    expect(sameBytes(await inflateBudgeted(z, { remaining: 1_000_000 }), src)).toBe(true);
    expect(sameBytes(await inflateBudgeted(padded, { remaining: 1_000_000 }), src)).toBe(true);
  });

  it('deflate 가 아니면 DOC_CORRUPT', async () => {
    expect(await failCode(inflateBudgeted(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]), { remaining: 1e6 }))).toBe('DOC_CORRUPT');
  });

  it(`한 번에 밀어 넣는 입력은 INFLATE_CHUNK(${INFLATE_CHUNK}) 이하다 — 상한 초과분(최대 비율 ~1032:1)을 그만큼으로 묶는다`, async () => {
    const z = new Uint8Array(deflateRawSync(new Uint8Array(30_000_000)));
    const push = vi.spyOn(Inflate.prototype, 'push');
    try {
      expect(sameBytes(await inflateBudgeted(z, { remaining: 40_000_000 }), new Uint8Array(30_000_000))).toBe(true);
      expect(Math.max(...push.mock.calls.map((c) => (c[0] as Uint8Array).length))).toBeLessThanOrEqual(INFLATE_CHUNK);
    } finally {
      push.mockRestore();
    }
  });
});

describe('inflateBudgeted — 출력 0 인 블록 반복(QA36): 양보 · 취소 · 작업 시간 상한', () => {
  // 출력이 없으니 바이트 예산은 걸리지 않는다. fflate 가 동적 블록마다 32768칸 표를 새로 만들어 블록 하나(~29B)가
  // ~0.2ms — 1MB .hwp 가 렌더러를 9.9초 동기로 잡았고 20ms 취소 타이머가 9896ms 에 실행됐다.
  const bomb = emptyBlockBomb(6_000); // ~170KB, fflate 로 ~1.3초

  it('(전제) 폭탄은 유효한 deflate 다 — zlib 이 오류 없이 0 바이트로 푼다', () => {
    expect(inflateRawSync(bomb).length).toBe(0);
  });

  it('작업 시간이 허용치(timeMs)를 넘으면 다 풀기 전에 DOC_CORRUPT — 유효한 deflate 라도 정상 작성기는 만들지 않는 모양', async () => {
    const budget = { remaining: 1e9, timeMs: 30 };
    const t0 = performance.now();
    expect(await failCode(inflateBudgeted(bomb, budget))).toBe('DOC_CORRUPT');
    expect(performance.now() - t0).toBeLessThan(600);
  });

  it('허용치는 문서 전체 누적이다 — 시간을 다 쓴 예산으로는 다음 스트림도 못 푼다', async () => {
    const budget = { remaining: 1e9, timeMs: 30 };
    await failCode(inflateBudgeted(bomb, budget));
    expect(await failCode(inflateBudgeted(emptyBlockBomb(200), budget))).toBe('DOC_CORRUPT');
  });

  it('정상 스트림은 허용치를 줄이지 않는다 — 넣은 입력·낸 출력만큼 늘어난다', async () => {
    const budget = { remaining: 1e9, timeMs: 50 };
    const src = noise(2_000_000);
    expect(sameBytes(await inflateBudgeted(deflateSync(src), budget), src)).toBe(true);
    expect(budget.timeMs).toBeGreaterThan(50);
  });

  it('push 사이마다 pace 를 부른다 — pace 가 취소로 던지면 그대로 ABORTED', async () => {
    let calls = 0;
    const pace = vi.fn(() => {
      calls += 1;
      return calls >= 3 ? Promise.reject(Object.assign(new Error('aborted'), { code: 'ABORTED' })) : undefined;
    });
    expect(await failCode(inflateBudgeted(bomb, { remaining: 1e9 }, pace))).toBe('ABORTED');
    expect(pace).toHaveBeenCalledTimes(3);
  });

});

// 청크 크기 조절 규칙. 처음에는 폭탄의 실제 push 시간(< 60ms)을 쟀는데 CI 의 커버리지 잡에서 65ms 로 흔들렸다 —
// 정상 10~20ms · 한계 60ms · 고정 16KB 때 ~125ms 라 기기 속도가 바뀌면 양쪽이 다 겹친다. push 마다 가짜 시계를
// 원하는 만큼 흘려 규칙 자체(빠르면 두 배 · 느리면 반 · 1KB 아래로는 안 내려감 · 16KB 위로는 안 올라감)를 본다.
describe('inflateBudgeted — push 시간에 따른 청크 크기', () => {
  /** push 하나가 `cost(len)` ms 걸린 것처럼 시계를 흘리고, 넣은 청크 크기들을 돌려준다(스트림 끝을 담은 마지막 것은 뺀다). */
  async function chunkSizes(cost: (len: number) => number): Promise<number[]> {
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const original = Inflate.prototype.push;
    const sizes: number[] = [];
    const push = vi.spyOn(Inflate.prototype, 'push').mockImplementation(function (this: Inflate, chunk: Uint8Array, final?: boolean) {
      sizes.push(chunk.length);
      original.call(this, chunk, final);
      clock += cost(chunk.length);
    });
    try {
      const src = noise(200_000); // 무압축 블록 — 입력이 ~200KB 라 작은 청크로도 push 가 충분히 많다
      expect(sameBytes(await inflateBudgeted(deflateSync(src, { level: 0 }), { remaining: 1e9, timeMs: 1e9 }), src)).toBe(true);
    } finally {
      push.mockRestore();
      now.mockRestore();
    }
    return sizes.slice(0, -1);
  }

  it('push 가 빠르면 1KB 에서 두 배씩 키워 INFLATE_CHUNK 에서 멈춘다', async () => {
    const sizes = await chunkSizes(() => 1);
    expect(sizes.slice(0, 5)).toEqual([1024, 2048, 4096, 8192, INFLATE_CHUNK]);
    expect(sizes.slice(5).every((s) => s === INFLATE_CHUNK)).toBe(true);
  });

  it('push 가 느려지면 다음 청크를 반으로 줄인다 — 2KB 부터 느리면 1KB · 2KB 를 오간다', async () => {
    const sizes = await chunkSizes((len) => (len >= 2048 ? 20 : 1));
    expect(sizes.slice(0, 6)).toEqual([1024, 2048, 1024, 2048, 1024, 2048]);
    expect(Math.max(...sizes)).toBe(2048);
  });

  it('계속 느려도 1KB 아래로는 줄이지 않는다', async () => {
    const sizes = await chunkSizes(() => 20);
    expect(sizes.length).toBeGreaterThan(50);
    expect(sizes.every((s) => s === 1024)).toBe(true);
  });
});

describe('readParaText', () => {
  it('확장 컨트롤은 8 wchar 를 건너뛰고 그 자리에 컨트롤 id 를 남긴다', () => {
    const p = para(['앞 ', table(1, 1, [cell(0, 0, 'x')]), ' 뒤']);
    expect(readParaText(p.children![0]!.data)).toEqual([
      { kind: 'text', text: '앞 ' }, { kind: 'ctrl', id: 'tbl ' }, { kind: 'text', text: ' 뒤' },
    ]);
  });

  it('탭(인라인 8 wchar) · 줄바꿈(10) · 하이픈(24) · 빈칸(30·31) · 문단 끝(13)', () => {
    const d = u16s(0x61, 9, 0, 0, 0, 0, 0, 0, 9, 0x62, 10, 0x63, 24, 0x64, 30, 31, 0x65, 13);
    expect(readParaText(d)).toEqual([{ kind: 'text', text: 'a\tb\nc-d  e' }]);
  });

  it('사용자 정의 영역(PUA) 문자는 BMP·보충 평면 모두 지운다', () => {
    expect(readParaText(para('가\uE000나\u{F02B1}다').children![0]!.data)).toEqual([{ kind: 'text', text: '가나다' }]);
    expect(stripPua('\uF8FF a \u{10FFFF}')).toBe(' a ');
  });

  it('컨트롤이 문단 끝에서 잘리면 DOC_CORRUPT', () => {
    expect(codeOf(() => readParaText(u16s(0x41, 11, 0, 0)))).toBe('DOC_CORRUPT');
  });

  it('ctrlIdAt 은 저장 바이트를 뒤집어 읽는다 (실물 20 6c 62 74 → "tbl ")', () => {
    expect(ctrlIdAt(new Uint8Array([0x20, 0x6c, 0x62, 0x74]), 0)).toBe('tbl ');
  });
});
