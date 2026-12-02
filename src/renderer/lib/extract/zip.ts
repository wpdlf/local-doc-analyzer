import { inflateSync } from 'fflate';
import type { ZipIndex } from './types';
import { extractFail } from './errors';

/**
 * 압축 해제 누적 바이트 상한.
 *
 * 파일 크기 캡(MAX_PDF_SIZE_BYTES, 100MB)은 zip 에서 실질 방어가 못 된다 — 100MB zip 이 수 GB 로
 * 풀릴 수 있다. central directory 가 **해제 전에** 각 엔트리의 originalSize 를 주므로 여기서 누적해 막는다.
 */
export const MAX_UNZIPPED_BYTES = 300 * 1024 * 1024;

/**
 * 엔트리 수 상한 — 수십만 개의 빈 엔트리로 메모리를 밀어내는 형태를 막는다.
 *
 * R15: 2000 이던 때는 정상적인 ~400장 PPTX 덱(슬라이드마다 slideN.xml · 그 rels · 빈 노트
 * notesSlideN.xml · 그 rels 로 ≈4 엔트리)을 "너무 크다"는 엉뚱한 사유로 거절했다. 상한을 단위
 * 상한(MAX_PAGE_COUNT 500)에서 도출한다: 500장 × 슬라이드당 파트 ~6(슬라이드·노트·차트/다이어그램
 * 파트와 각 rels) ≈ 3000 + 미디어·레이아웃·마스터·테마 수천 → 10000. 메모리 방어의 본체는 여전히
 * 해제 총량 상한(MAX_UNZIPPED_BYTES 300MB)이고, 이 상한은 엔트리 목록 순회 비용만 묶는다.
 */
export const MAX_ZIP_ENTRIES = 10_000;

/**
 * 문서 열기 경로(openZipAsync)가 이벤트 루프에 양보하지 않고 일하는 최대 시간(ms).
 *
 * QA36(High): 종전 openZip 은 fflate unzipSync 한 번으로 끝까지 동기였다. 출력 0 인 동적 허프만 블록을 반복한
 * 1MB DOCX 는 블록마다 2^15 칸 표를 두 번 만들어 9.1초(이 기기 실측 6.6초) 동안 렌더러를 잡았다 — 스피너도
 * 취소 버튼도 먹지 않았다. 조각(40ms)마다 양보하고 그 사이에 취소를 확인한다. 한 조각이 넘칠 수 있는 최대치는
 * 쓰기 한 번(INFLATE_CHUNK 16KB 입력 → 최대 ~16MB 출력, 수십 ms)이라 렌더러를 잡는 시간은 ~100ms 안이다.
 */
export const ZIP_SLICE_MS = 40;

/**
 * 해제에 쓴 **작업 시간**(양보한 시간은 빼고)의 상한 — 넘으면 DOC_TOO_LARGE.
 *
 * 작업량의 1차 상한은 입력이다: 내장 압축 해제(zlib)는 블록마다 표 비용이 부호 수에 비례해(최대 1444칸) 압축
 * 바이트당 비용이 상수다 — 입력은 MAX_PDF_SIZE_BYTES(100MB)로 묶이고(같은 꼴 1MB 가 Node 실측 55ms → 100MB 도
 * 수 초), 출력은 MAX_UNZIPPED_BYTES 로 묶인다. 이 값은 그 계산 밖의 병리(알려지지 않은 느린 꼴 · 내장 해제가 없는
 * 환경의 폴백)를 위한 백스톱이다. 정상 최대치(300MB 출력)는 느린 기기에서도 수 초라 10배 가까운 여유가 있다.
 */
export const MAX_INFLATE_ACTIVE_MS = 20_000;

/** 내장 압축 해제에 한 번에 넣는 입력 크기 — 쓰기 한 번이 동기로 도는 최대 작업량을 정한다(위 ZIP_SLICE_MS 참조). */
const INFLATE_CHUNK = 16 * 1024;

export interface OpenZipOptions {
  /**
   * 해제 누적 바이트 상한 — 테스트 전용 오버라이드. 기본값은 `MAX_UNZIPPED_BYTES`.
   * 프로덕션 호출부(document-open.ts)는 이 옵션을 넘기지 않으므로 항상 기본값을 쓴다.
   */
  maxUnzippedBytes?: number;
  /**
   * 엔트리 이름 필터 — false 를 돌려준 엔트리는 **풀지 않는다**(inflate 자체를 건너뛴다).
   * 거부된 엔트리는 ZipIndex 에서 없는 것으로 보이고(has=false, bytes/text=null, names 에서 빠짐)
   * 해제 총량에도 들어가지 않는다. 쓰지도 않을 파트(예: 이미지 분석이 꺼졌을 때의
   * word/media/**) 때문에 메모리를 쓰거나 DOC_TOO_LARGE 로 거절되지 않게 하려는 것이다.
   * 엔트리 수 상한은 거부 여부와 무관하게 전체 엔트리에 건다 — 목록을 훑는 비용은 똑같이 든다.
   */
  filter?: (name: string) => boolean;
}

export interface OpenZipAsyncOptions extends OpenZipOptions {
  /** 사용자 취소 — 조각마다 확인한다. 취소되면 code 'ABORTED'. */
  signal?: AbortSignal;
  /** 테스트 전용 — 시계 · 조각 길이 · 작업 상한 주입. 프로덕션 호출부는 넘기지 않는다. */
  testing?: { now?: () => number; sliceMs?: number; maxActiveMs?: number };
}

/**
 * opts.maxUnzippedBytes 미지정 시의 기본값 해석 — 순수 함수로 분리해 기본값이
 * `MAX_UNZIPPED_BYTES` 에서 조용히 drift 하지 않도록 직접 단위 테스트한다(zip.test.ts).
 * 이 분리가 없으면 기본값 회귀는 300MB 문자열을 실제로 만들어야만 잡히는 비싼 테스트가 된다.
 */
export function resolveMaxUnzippedBytes(opts: OpenZipOptions = {}): number {
  return opts.maxUnzippedBytes ?? MAX_UNZIPPED_BYTES;
}

/** central directory 한 항목 — 풀 엔트리만. */
interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate */
  method: number;
  /** 압축 데이터의 시작(로컬 헤더 뒤) */
  start: number;
  compressedSize: number;
  originalSize: number;
}

const u16 = (d: Uint8Array, o: number): number => (d[o]! | (d[o + 1]! << 8)) >>> 0;
const u32 = (d: Uint8Array, o: number): number => (d[o]! | (d[o + 1]! << 8) | (d[o + 2]! << 16) | (d[o + 3]! << 24)) >>> 0;
const u64 = (d: Uint8Array, o: number): number => u32(d, o) + u32(d, o + 4) * 4294967296;
const corrupt = (why: string): never => extractFail('DOC_CORRUPT', why);

/**
 * central directory 를 읽어 풀 엔트리를 고른다 — 엔트리 수 · 필터 · 해제 총량 상한을 **아무것도 풀기 전에** 건다.
 *
 * 읽는 규칙은 종전에 쓰던 fflate unzipSync 와 같다(EOCD 를 끝에서 거꾸로 찾음 · zip64 EOCD · 확장 필드의 zip64
 * 크기 · UTF-8 플래그가 없으면 Latin-1 이름 · 같은 이름은 뒤의 것). 다른 점은 헤더 서명과 데이터 범위를 확인한다는
 * 것뿐이다 — fflate 는 엉뚱한 오프셋에서 0 을 읽어 쓰레기 엔트리를 만들거나 잘린 데이터를 조용히 넘겼다.
 */
function selectEntries(bytes: Uint8Array, opts: OpenZipOptions): ZipEntry[] {
  const maxUnzippedBytes = resolveMaxUnzippedBytes(opts);
  let e = bytes.length - 22;
  while (e < 0 || u32(bytes, e) !== 0x06054b50) {
    if (e <= 0 || bytes.length - e > 65558) corrupt('not a readable zip archive');
    e--;
  }
  let count = u16(bytes, e + 8);
  let o = u32(bytes, e + 16);
  let zip64 = e >= 20 && u32(bytes, e - 20) === 0x07064b50;
  if (zip64) {
    const ze = u32(bytes, e - 12);
    zip64 = ze + 56 <= bytes.length && u32(bytes, ze) === 0x06064b50;
    if (zip64) {
      count = u64(bytes, ze + 32);
      o = u64(bytes, ze + 48);
    }
  }
  if (count > MAX_ZIP_ENTRIES) extractFail('DOC_TOO_LARGE', 'zip entry count exceeded');

  const utf8 = new TextDecoder('utf-8');
  const latin1 = (b: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
    return s;
  };
  const picked = new Map<string, ZipEntry>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (o + 46 > bytes.length || u32(bytes, o) !== 0x02014b50) corrupt('bad central directory');
    const flags = u16(bytes, o + 8);
    const method = u16(bytes, o + 10);
    let compressedSize = u32(bytes, o + 20);
    let originalSize = u32(bytes, o + 24);
    const nameLen = u16(bytes, o + 28);
    const extraLen = u16(bytes, o + 30);
    const commentLen = u16(bytes, o + 32);
    let localOffset = u32(bytes, o + 42);
    const nameBytes = bytes.subarray(o + 46, o + 46 + nameLen);
    const name = flags & 0x800 ? utf8.decode(nameBytes) : latin1(nameBytes);
    // zip64 확장 필드(id 1): 0xffffffff 로 표시된 값만, 원본 → 압축 → 오프셋 순서로 담긴다.
    if (compressedSize === 0xffffffff || originalSize === 0xffffffff || localOffset === 0xffffffff) {
      const end = o + 46 + nameLen + extraLen;
      for (let x = o + 46 + nameLen; x + 4 <= end; x += 4 + u16(bytes, x + 2)) {
        if (u16(bytes, x) !== 1) continue;
        let p = x + 4;
        if (originalSize === 0xffffffff) { originalSize = u64(bytes, p); p += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(bytes, p); p += 8; }
        if (localOffset === 0xffffffff) localOffset = u64(bytes, p);
        break;
      }
    }
    o += 46 + nameLen + extraLen + commentLen;

    // 디렉터리 엔트리와 호출자가 거부한 엔트리는 풀지 않는다 — 풀지 않을 것은 총량에도
    // 넣지 않는다(총량 상한은 "실제로 풀리는 바이트"에 대한 방어다).
    if (name.endsWith('/')) continue;
    if (opts.filter && !opts.filter(name)) continue;
    total += originalSize;
    if (total > maxUnzippedBytes) extractFail('DOC_TOO_LARGE', 'unzipped size exceeded');
    if (method !== 0 && method !== 8) corrupt(`unknown compression type ${method}`);
    if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) corrupt('bad local header');
    const start = localOffset + 30 + u16(bytes, localOffset + 26) + u16(bytes, localOffset + 28);
    if (start + compressedSize > bytes.length) corrupt('entry data out of range');
    // 같은 이름은 뒤의 것이 이기고 자리는 처음 것 — fflate 가 객체 키에 덮어쓰던 것과 같다(Map.set 도 자리를 지킨다).
    picked.set(name, { name, method, start, compressedSize, originalSize });
  }
  return [...picked.values()];
}

function indexOf(files: Map<string, Uint8Array>): ZipIndex {
  const decoder = new TextDecoder('utf-8');
  return {
    names: () => [...files.keys()],
    has: (name) => files.has(name),
    bytes: (name) => files.get(name) ?? null,
    text: (name) => {
      const b = files.get(name);
      return b ? decoder.decode(b) : null;
    },
  };
}

/**
 * 동기 zip 열기 — **테스트 헬퍼 · 작은 신뢰 입력 전용**. 문서 열기 경로는 openZipAsync 를 쓴다.
 *
 * ⚠️ 렌더러에서 사용자 파일에 쓰지 말 것: fflate 의 동기 inflate 는 양보도 취소도 없고, 출력 0 인 동적 블록 반복에
 * 블록마다 2^15 칸 표를 만들어 1MB 가 수 초다(QA36). 추출기 테스트들이 ZipIndex 를 동기로 만들려고 쓴다.
 */
export function openZip(data: ArrayBuffer, opts: OpenZipOptions = {}): ZipIndex {
  const bytes = new Uint8Array(data);
  const files = new Map<string, Uint8Array>();
  for (const entry of selectEntries(bytes, opts)) {
    const raw = bytes.subarray(entry.start, entry.start + entry.compressedSize);
    if (entry.method === 0) {
      files.set(entry.name, raw.slice());
      continue;
    }
    try {
      files.set(entry.name, inflateSync(raw, { out: new Uint8Array(entry.originalSize) }));
    } catch {
      corrupt('invalid deflate data');
    }
  }
  return indexOf(files);
}

/** 시간 조각 — 조각이 끝나면 이벤트 루프에 양보하고 취소 · 작업 상한을 확인한다. */
class Slicer {
  private readonly now: () => number;
  private readonly sliceMs: number;
  private readonly maxActiveMs: number;
  private sliceStart: number;
  private activeMs = 0;

  constructor(private readonly signal: AbortSignal | undefined, testing: OpenZipAsyncOptions['testing'] = {}) {
    this.now = testing.now ?? (() => performance.now());
    this.sliceMs = testing.sliceMs ?? ZIP_SLICE_MS;
    this.maxActiveMs = testing.maxActiveMs ?? MAX_INFLATE_ACTIVE_MS;
    this.sliceStart = this.now();
  }

  throwIfAborted(): void {
    if (this.signal?.aborted) extractFail('ABORTED', 'aborted');
  }

  async tick(): Promise<void> {
    this.throwIfAborted();
    const t = this.now();
    if (t - this.sliceStart < this.sliceMs) return;
    this.activeMs += t - this.sliceStart;
    if (this.activeMs > this.maxActiveMs) extractFail('DOC_TOO_LARGE', 'inflate work budget exceeded');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    this.throwIfAborted();
    this.sliceStart = this.now();
  }
}

const codeOf = (err: unknown): unknown => (err as { code?: unknown } | null)?.code;

/**
 * raw deflate 한 엔트리를 내장 압축 해제(DecompressionStream, zlib)로 조각조각 푼다.
 *
 * fflate 대신 내장을 쓰는 이유가 QA36 의 본체다 — 같은 꼴(출력 0 블록 반복) 1MB 가 fflate 6.6초 / 내장 55ms(Node
 * 실측). 입력을 INFLATE_CHUNK 씩 넣고 넣을 때마다 Slicer 가 양보 · 취소 · 작업 상한을 본다(쓰기 자체는 동기다 —
 * Chromium 의 변환은 쓰기 한 번을 한 번에 처리하고 그 사이 await 은 마이크로태스크뿐이라, 명시적 양보가 없으면
 * 전체가 한 태스크로 돈다). 선언한 크기(originalSize)보다 많이 나오면 DOC_CORRUPT — 총량 상한이 선언값으로
 * 셈하므로 그것을 넘는 출력은 상한 우회다.
 */
async function inflateRawAsync(input: Uint8Array<ArrayBuffer>, declared: number, slicer: Slicer): Promise<Uint8Array> {
  // 빈 압축 데이터는 빈 출력(fflate 와 같다) — 내장 해제는 이것을 "잘린 입력" 으로 거절한다.
  if (input.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(declared);
  let len = 0;
  let overflow = false;
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const pumped = (async (): Promise<unknown> => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return null;
        if (len + value.byteLength > declared) { overflow = true; throw new Error('entry larger than declared'); }
        out.set(value, len);
        len += value.byteLength;
      }
    } catch (err) {
      // 읽기 쪽이 먼저 멈추면 쓰기 쪽이 배압으로 영영 기다린다 — 스트림을 취소해 그 대기를 풀어 준다.
      reader.cancel(err).catch(() => {});
      return err;
    }
  })();
  let writeErr: unknown = null;
  try {
    for (let i = 0; i < input.length; i += INFLATE_CHUNK) {
      await slicer.tick();
      await writer.write(input.subarray(i, Math.min(i + INFLATE_CHUNK, input.length)));
    }
    await writer.close();
  } catch (err) {
    writeErr = err;
    writer.abort(err).catch(() => {});
  }
  const readErr = await pumped;
  // 우리가 던진 것(취소 · 작업 상한)은 그대로, 나머지(깨진 데이터 · 잘린 입력 · 뒤에 붙은 쓰레기 · 선언 초과)는 손상.
  if (writeErr && (codeOf(writeErr) === 'ABORTED' || codeOf(writeErr) === 'DOC_TOO_LARGE')) throw writeErr;
  if (writeErr || readErr) corrupt(overflow ? 'entry larger than declared' : 'invalid deflate data');
  return out.subarray(0, len);
}

/**
 * 문서 열기용 zip 열기 — 양보 · 취소 · 작업 상한이 있다(QA36). document-open.ts 의 유일한 zip 진입점.
 *
 * 디렉터리 읽기와 상한(엔트리 수 · 필터 · 해제 총량)은 openZip 과 같은 selectEntries 를 쓴다. stored 엔트리는
 * 복사만, deflate 엔트리는 inflateRawAsync. 엔트리 사이와 쓰기 조각마다 Slicer 를 거친다.
 */
export async function openZipAsync(data: ArrayBuffer, opts: OpenZipAsyncOptions = {}): Promise<ZipIndex> {
  const slicer = new Slicer(opts.signal, opts.testing);
  slicer.throwIfAborted();
  // 내장 해제가 없는 환경(Electron 44 · Node ≥22 에는 항상 있다)은 종전 동기 경로로 — 열리긴 한다.
  if (typeof DecompressionStream !== 'function') return openZip(data, opts);
  const bytes = new Uint8Array(data);
  const files = new Map<string, Uint8Array>();
  for (const entry of selectEntries(bytes, opts)) {
    await slicer.tick();
    const raw = bytes.subarray(entry.start, entry.start + entry.compressedSize);
    files.set(entry.name, entry.method === 0 ? raw.slice() : await inflateRawAsync(raw, entry.originalSize, slicer));
  }
  slicer.throwIfAborted();
  return indexOf(files);
}
