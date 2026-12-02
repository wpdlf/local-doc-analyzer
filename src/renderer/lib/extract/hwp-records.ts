/**
 * HWP 5.x 레코드 스트림의 순수 함수들 — 레코드 분해·트리, 문서 전체 예산 inflate, PARA_TEXT 제어문자.
 *
 * 바이트 배치는 한컴 공개 스펙 "한글 문서 파일 구조 5.0" 을 따르되, 실물로 확인한 값이 스펙 표와 다르면
 * 실물을 따른다(설계 §0 "실물로 확정한 바이트 배치").
 */
import { Inflate } from 'fflate';
import { extractFail } from './errors';

export const TAG = {
  DOCUMENT_PROPERTIES: 0x10,
  BIN_DATA: 0x12,
  PARA_SHAPE: 0x19,
  PARA_HEADER: 0x42,
  PARA_TEXT: 0x43,
  CTRL_HEADER: 0x47,
  LIST_HEADER: 0x48,
  SHAPE_COMPONENT: 0x4c,
  TABLE: 0x4d,
  SHAPE_COMPONENT_PICTURE: 0x55,
  EQEDIT: 0x58,
} as const;

export interface HwpRecord {
  tag: number;
  level: number;
  data: Uint8Array;
  children: HwpRecord[];
}

export function u16(b: Uint8Array, o: number): number {
  return o + 2 <= b.length ? b[o]! | (b[o + 1]! << 8) : 0;
}

export function u32(b: Uint8Array, o: number): number {
  return o + 4 <= b.length ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : 0;
}

/** UTF-16LE count 글자. 버퍼를 넘는 부분은 읽지 않는다. */
export function readUtf16(b: Uint8Array, o: number, count: number): string {
  let s = '';
  for (let i = 0; i < count && o + i * 2 + 2 <= b.length; i++) s += String.fromCharCode(u16(b, o + i * 2));
  return s;
}

/**
 * 레코드 하나가 힙에 차지하는 크기의 근사(바이트) — 객체 + data 뷰(subarray) + children 배열. 실측 213B(Node 24,
 * 크기 0 레코드 100만 개)를 올려 잡았다. QA36: 크기 0 레코드는 4바이트라 deflate 로 ~1000:1 이고, 푼 바이트만
 * 세면 300MB 예산 안에서 레코드가 수천만 개가 되어(31KB 스트림 → 힙 1GB) 렌더러가 OOM 으로 죽었다. 레코드도
 * 같은 예산에서 빼므로 예산이 곧 메모리 상한이고, 레코드 수는 문서 전체 ~120만 개로 묶인다. 실물 .hwp 는
 * DocInfo 를 합쳐 386개(레코드당 25B)라 비용은 ~0.1MB 다.
 */
export const RECORD_COST = 256;

/**
 * 레코드 헤더(u32): tag bit0-9 · level bit10-19 · size bit20-31(0xFFF 면 다음 u32 가 크기).
 * budget 을 주면 레코드마다 RECORD_COST 를 빼고, 넘으면 다 만들기 전에 DOC_TOO_LARGE.
 */
export function parseRecords(bytes: Uint8Array, budget?: InflateBudget): HwpRecord[] {
  const out: HwpRecord[] = [];
  let p = 0;
  while (p < bytes.length) {
    if (budget && (budget.remaining -= RECORD_COST) < 0) extractFail('DOC_TOO_LARGE', 'record count exceeded');
    if (p + 4 > bytes.length) extractFail('DOC_CORRUPT', 'truncated record header');
    const h = u32(bytes, p);
    p += 4;
    let size = h >>> 20;
    if (size === 0xfff) {
      if (p + 4 > bytes.length) extractFail('DOC_CORRUPT', 'truncated record size');
      size = u32(bytes, p);
      p += 4;
    }
    if (size > bytes.length - p) extractFail('DOC_CORRUPT', 'record size exceeds stream');
    out.push({ tag: h & 0x3ff, level: (h >>> 10) & 0x3ff, data: bytes.subarray(p, p + size), children: [] });
    p += size;
  }
  return out;
}

/** 평평한 레코드 열 → 트리. level 이 건너뛰면(손상) 가장 가까운 얕은 조상에 붙인다. */
export function buildTree(flat: HwpRecord[]): HwpRecord[] {
  const roots: HwpRecord[] = [];
  const stack: HwpRecord[] = [];
  for (const r of flat) {
    while (stack.length > 0 && stack[stack.length - 1]!.level >= r.level) stack.pop();
    const parent = stack[stack.length - 1];
    (parent ? parent.children : roots).push(r);
    stack.push(r);
  }
  return roots;
}

/**
 * 문서 하나의 "읽거나 푼 바이트" 누적 예산 — 문서 하나에 객체 하나를 만들어 모든 스트림이 나눠 쓴다(스트림별 상한이
 * 아니다). 모든 스트림의 읽은 바이트에 압축 스트림의 푼 바이트를 더해 센다(zip.ts 가 항목마다 originalSize 를 세는 것과
 * 같은 취지 — 읽기 증폭은 압축 스트림에서도 생기므로 읽은 바이트도 뺀다).
 */
export interface InflateBudget {
  remaining: number;
  /**
   * 압축 해제에 더 쓸 수 있는 시간(ms) — 문서 전체 누적. push 마다 걸린 시간을 빼고, 넣은 입력·낸 출력 MB 당
   * INFLATE_MS_PER_MB 만큼 늘린다. 비어 있으면 첫 호출이 INFLATE_TIME_BASE_MS 로 채운다. 0 아래로 내려가면 DOC_CORRUPT.
   */
  timeMs?: number;
}

/**
 * 오래 걸리는 동기 구간 사이에 부르는 양보 지점 — 양보할 때가 됐으면 양보 후 취소를 확인하는 Promise, 아니면
 * undefined(기다리지 않는다). 추출기가 문서마다 하나를 만들어 압축 해제와 본문 처리가 같이 쓴다.
 */
export type Pace = () => Promise<void> | undefined;

/**
 * 스트림을 읽은 만큼 예산에서 뺀다. CFB 는 여러 디렉터리 항목이 한 섹터 체인을 가리킬 수 있어(체인 순환 검사는
 * 항목 하나 안에서만 본다) 같은 바이트를 몇천 번 읽는 증폭이 가능하다 — 읽을 때마다 센다.
 */
export function chargeRead(raw: Uint8Array, budget: InflateBudget): Uint8Array {
  budget.remaining -= raw.length;
  if (budget.remaining < 0) extractFail('DOC_TOO_LARGE', 'read size exceeded');
  return raw;
}

/**
 * 한 번에 밀어 넣는 입력의 **최대** 크기. fflate 는 push 한 번의 출력을 한 번에 내므로, 통째로 넣으면 폭탄이 다
 * 풀린 뒤에야 크기를 셀 수 있다. 16KB 입력의 최대 출력(deflate 최대 비율 ~1032:1)은 ~16.5MB 라 상한 초과분도
 * 그만큼으로 묶인다.
 */
export const INFLATE_CHUNK = 16 * 1024;
/**
 * 청크는 INFLATE_CHUNK_MIN 에서 시작해 push 가 빠르면 두 배로 키우고, SLOW_PUSH_MS 를 넘으면 반으로 줄인다.
 * QA36: 출력 0 인 동적 허프만 블록(~29B)마다 fflate 가 32768칸 표를 둘 새로 만들어(~0.2ms) 16KB push 하나가
 * ~125ms 였다. 정상 스트림은 push 가 짧아 곧 16KB 로 자란다(작게 고정하면 push 마다 드는 fflate 의 160KB
 * 버퍼 할당 때문에 텍스트형 스트림이 2~4배 느려진다).
 */
const INFLATE_CHUNK_MIN = 1024;
const SLOW_PUSH_MS = 8;
/**
 * 압축 해제 작업 시간 허용치 — 문서마다 INFLATE_TIME_BASE_MS 로 시작해, 넣은 입력과 낸 출력 MB 당
 * INFLATE_MS_PER_MB 씩 늘어난다(InflateBudget.timeMs). 정상 스트림은 이 기기에서 MB 당 2~16ms(청크가 작을 때
 * 최대 28ms)라 허용치가 줄지 않는다. 출력 0 블록 반복은 입력 MB 당 ~7,600ms 라 기본 허용치를 ~0.13MB 에서
 * 다 쓰고 DOC_CORRUPT 가 된다 — 유효한 deflate 지만 정상 작성기는 만들지 않는 모양이다(블록 수를 직접 셀 수 없어
 * 걸린 시간으로 잰다. 양보 사이 시간은 세지 않는다).
 */
export const INFLATE_TIME_BASE_MS = 1_000;
const INFLATE_MS_PER_MB = 100;

/**
 * fflate 0.8 Inflate 의 내부 상태 — `s.f` 는 마지막 블록(BFINAL) 표시, `s.l` 은 진행 중인 허프만 블록의 표.
 * 마지막 블록을 다 읽으면 `f` 는 참·`l` 은 비어 있다(esm/browser.js inflt 끝의 `st.l = lm, st.f = final`).
 */
interface InflateState { s?: { f?: number; l?: unknown } }

/** deflate 스트림이 끝났는지. 내부 상태를 못 읽으면(fflate 구조 변경) false — 그때는 끝까지 넣는 옛 동작으로 돌아간다. */
function streamEnded(inflate: Inflate): boolean {
  const st = (inflate as unknown as InflateState).s;
  return !!st && !!st.f && !st.l;
}

/**
 * 스트림 끝 뒤의 꼬리 바이트는 **버리고 푼 내용을 낸다** — 실제 작성기가 섹터 경계까지 채우는 일이 있고, 끝난 스트림
 * 뒤의 바이트는 본문에 아무것도 더하지 않는다(DOC_CORRUPT 로 문서 전체를 버릴 이유가 아니다).
 *
 * 꼬리를 계속 push 하면 안 된다: Inflate 는 끝난 뒤의 입력을 소비하지 않고 내부 버퍼에 이어 붙여 push 마다 통째로
 * 복사한다(O(n²)). 출력이 없어 예산도 걸리지 않으므로 100MB 꼬리면 렌더러 메인 스레드가 ~100초 멈춘다.
 * 끝을 "출력 0 인 push" 로 가리면 틀린다 — 저장(무압축) 블록은 블록 전체(최대 64KB)가 모일 때까지 16KB push 에
 * 출력이 0 이다. 그래서 fflate 내부 상태를 타입 캐스트로 읽는다. fflate 를 올려 구조가 바뀌면 hwp-records.test 의
 * push 횟수 단언이 깨져 알려 준다.
 *
 * QA36: 비동기다 — push 사이마다 pace 를 불러 렌더러에 양보하고 취소를 본다(출력 0 블록 반복이 1MB 에 9.9초 동기
 * 정지였다). 작업량은 시간 허용치(InflateBudget.timeMs)로 묶는다.
 */
export async function inflateBudgeted(raw: Uint8Array, budget: InflateBudget, pace?: Pace): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  const inflate = new Inflate((chunk: Uint8Array) => {
    budget.remaining -= chunk.length;
    if (budget.remaining < 0) extractFail('DOC_TOO_LARGE', 'decompressed size exceeded');
    total += chunk.length;
    parts.push(chunk);
  });
  const push = (chunk: Uint8Array, final: boolean) => {
    try {
      inflate.push(chunk, final);
    } catch (err) {
      if ((err as { code?: unknown }).code === 'DOC_TOO_LARGE') throw err;
      extractFail('DOC_CORRUPT', 'inflate failed');
    }
  };
  budget.timeMs ??= INFLATE_TIME_BASE_MS;
  if (raw.length === 0) push(raw, true);
  let size = INFLATE_CHUNK_MIN;
  for (let i = 0; i < raw.length && !streamEnded(inflate);) {
    const end = Math.min(raw.length, i + size);
    const before = total;
    const t0 = performance.now();
    push(raw.subarray(i, end), end >= raw.length);
    const ms = performance.now() - t0;
    budget.timeMs += ((end - i + total - before) / 1e6) * INFLATE_MS_PER_MB - ms;
    if (budget.timeMs < 0) extractFail('DOC_CORRUPT', 'inflate work exceeded');
    size = ms > SLOW_PUSH_MS ? Math.max(INFLATE_CHUNK_MIN, size >> 1) : Math.min(INFLATE_CHUNK, size << 1);
    i = end;
    const wait = pace?.();
    if (wait) await wait;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export type TextSeg = { kind: 'text'; text: string } | { kind: 'ctrl'; id: string };

/** 8 wchar 를 차지하는 인라인·확장 컨트롤 문자 */
const WIDE_CONTROLS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
/** 그중 CTRL_HEADER 와 짝을 이루는 확장 컨트롤 */
const EXTENDED_CONTROLS = new Set([1, 2, 3, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23]);

/** 사용자 정의 영역 — 한글 전용 글머리 기호 글리프. AI 입력에 깨진 글자로 들어간다(설계 H5). */
const PUA = /[\uE000-\uF8FF]|[\uDB80-\uDBFF][\uDC00-\uDFFF]/g;

export function stripPua(s: string): string {
  return s.replace(PUA, '');
}

/** 컨트롤 id — 4바이트를 뒤집어 읽는다(CTRL_HEADER 와 PARA_TEXT 확장 컨트롤이 같은 표기). */
export function ctrlIdAt(data: Uint8Array, offset: number): string {
  if (offset + 4 > data.length) return '';
  return String.fromCharCode(data[offset + 3]!, data[offset + 2]!, data[offset + 1]!, data[offset]!);
}

/** PARA_TEXT → 텍스트 조각과 확장 컨트롤 자리표시의 순서열. */
export function readParaText(data: Uint8Array): TextSeg[] {
  const segs: TextSeg[] = [];
  const n = Math.floor(data.length / 2);
  let buf = '';
  const flush = () => {
    if (buf) segs.push({ kind: 'text', text: stripPua(buf) });
    buf = '';
  };
  for (let i = 0; i < n;) {
    const c = u16(data, i * 2);
    if (c >= 32) { buf += String.fromCharCode(c); i += 1; continue; }
    if (WIDE_CONTROLS.has(c)) {
      if (i + 8 > n) extractFail('DOC_CORRUPT', 'truncated control in PARA_TEXT');
      if (c === 9) buf += '\t';
      else if (EXTENDED_CONTROLS.has(c)) { flush(); segs.push({ kind: 'ctrl', id: ctrlIdAt(data, i * 2 + 2) }); }
      i += 8;
      continue;
    }
    if (c === 10) buf += '\n';
    else if (c === 24) buf += '-';
    else if (c === 30 || c === 31) buf += ' ';
    // 13(문단 끝) · 0 · 25~29 는 글자가 아니다.
    i += 1;
  }
  flush();
  return segs;
}
