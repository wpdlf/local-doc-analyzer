/**
 * 테스트 전용 — 출력 0 바이트인 동적 허프만 블록 N 개로 된 **유효한** raw deflate(zlib 도 오류 없이 푼다).
 *
 * 블록마다 리터럴/길이 · 거리 부호의 최대 길이를 15 로 둔다 — fflate 는 동적 블록마다 2^15 칸 표를 둘 새로
 * 만들므로, 블록 하나(~29B)가 출력 없이 ~0.2ms 를 쓴다(QA36: 1MB → 동기 9.9초). 출력이 0 이라 바이트 예산은
 * 걸리지 않는다.
 */
class BitWriter {
  private readonly bytes: number[] = [];
  private cur = 0;
  private n = 0;
  bits(v: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this.cur |= ((v >>> i) & 1) << this.n;
      if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; }
    }
  }
  /** 허프만 부호는 MSB 먼저 */
  code(c: number, len: number): void {
    for (let i = len - 1; i >= 0; i--) this.bits((c >>> i) & 1, 1);
  }
  finish(): Uint8Array {
    if (this.n > 0) this.bytes.push(this.cur);
    return Uint8Array.from(this.bytes);
  }
}

/** 길이 목록 → 정규(canonical) 허프만 부호 */
function canonical(lengths: number[]): ({ c: number; l: number } | null)[] {
  const max = Math.max(...lengths);
  const count = new Array<number>(max + 1).fill(0);
  for (const l of lengths) if (l) count[l]! += 1;
  const next = new Array<number>(max + 2).fill(0);
  let code = 0;
  for (let b = 1; b <= max; b++) { code = (code + count[b - 1]!) << 1; next[b] = code; }
  return lengths.map((l) => (l ? { c: next[l]!++, l } : null));
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function emptyDynamicBlock(w: BitWriter, final: boolean): void {
  w.bits(final ? 1 : 0, 1);
  w.bits(2, 2); // 동적 허프만
  // 리터럴/길이 257개: 0..13 → 길이 2..15, 14 → 15, 256(EOB) → 1 (완전 부호)
  const lit = new Array<number>(257).fill(0);
  for (let s = 0; s <= 13; s++) lit[s] = s + 2;
  lit[14] = 15;
  lit[256] = 1;
  // 거리 16개: 1..15, 15 (완전 부호)
  const dist = [...Array.from({ length: 15 }, (_, s) => s + 1), 15];
  w.bits(0, 5); // HLIT = 257
  w.bits(dist.length - 1, 5); // HDIST
  w.bits(19 - 4, 4); // HCLEN
  // 코드 길이 부호: 기호 0..15 와 18 — 15개는 4비트, 2개는 5비트(완전)
  const clLen = new Array<number>(19).fill(0);
  [...Array.from({ length: 16 }, (_, i) => i), 18].forEach((s, i) => { clLen[s] = i < 15 ? 4 : 5; });
  for (const s of CL_ORDER) w.bits(clLen[s]!, 3);
  const cl = canonical(clLen);
  const emit = (sym: number) => w.code(cl[sym]!.c, cl[sym]!.l);
  for (let s = 0; s <= 14; s++) emit(lit[s]!);
  // 15..255 = 241 개 0 → 18(138) + 18(103)
  emit(18); w.bits(138 - 11, 7);
  emit(18); w.bits(103 - 11, 7);
  emit(lit[256]!);
  for (const d of dist) emit(d);
  const lc = canonical(lit);
  w.code(lc[256]!.c, lc[256]!.l); // 본문: EOB 하나
}

export function emptyBlockBomb(blocks: number): Uint8Array {
  const w = new BitWriter();
  for (let i = 0; i < blocks; i++) emptyDynamicBlock(w, i === blocks - 1);
  return w.finish();
}
