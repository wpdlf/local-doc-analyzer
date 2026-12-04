import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// store.ts 는 module init 시 localStorage.getItem('citationPanelWidth') 를 읽으므로
// import 이전에 localStorage stub 을 설치한다. electronAPI 는 settings 디바운스에서만 호출되므로
// 본 테스트 범위(stream/Q&A FIFO)에서는 no-op 으로 stub.
const lsStore: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => lsStore[k] ?? null,
  setItem: (k: string, v: string) => { lsStore[k] = String(v); },
  removeItem: (k: string) => { delete lsStore[k]; },
});
vi.stubGlobal('window', {
  electronAPI: {
    settings: { set: vi.fn(() => Promise.resolve()), get: vi.fn(() => Promise.resolve({})) },
    ai: { embed: vi.fn(), abort: vi.fn(() => Promise.resolve()) },
  },
});
// v0.18.8 R27-I4: 결정적 stub (다른 테스트와 통일).
let _testIdCounter = 0;
vi.stubGlobal('crypto', { randomUUID: () => `id-${++_testIdCounter}` });

import { useAppStore, whenSettingsCommitted, flushPendingWrites } from '../store';

// 파일 전역 격리: 가짜 localStorage 는 모듈 스코프라 테스트 간에 그대로 남는다.
// QA22 백로그 후속(셔플 실측): 'citationPanelWidth' 를 쓰는 테스트가 정리를 하지 않아,
// 선언 순서가 바뀌면 뒤 describe 의 "아직 미저장" 단언이 앞 테스트가 남긴 '0.55' 를 보고 깨졌다
// (고정 순서에서만 그린 — 순서 의존). 각 describe 의 개별 delete 에 의존하는 대신(하나 빠뜨리면
// 재발한다) 여기서 통째로 비운다.
//
// 스토어 상태도 같다(2026-12, 셔플 시드 40개 실측): `useAppStore` 는 파일 전체가 나눠 쓰는 하나라,
// 형제 테스트가 바꾼 배율(1.5) · 분할 비율(0.7 · 0.35)이 남아 `기본값은 1` · `기본값은 0.5` 가 각각
// 29 · 28개 시드에서 깨졌다 — 선언 순서에서는 그 둘이 describe 의 첫 테스트라 통과했을 뿐이다.
// 필드를 골라 되돌리면 다음 필드에서 재발하므로 모듈 초기 상태로 통째로 되돌린다.
beforeEach(() => {
  for (const k of Object.keys(lsStore)) delete lsStore[k];
  useAppStore.setState(useAppStore.getInitialState(), true);
});

// 각 테스트 진입 시 스트림/메시지 상태만 초기화 — timer 는 fake 사용.
function resetStreams(): void {
  const s = useAppStore.getState();
  s.clearStream();
  s.clearQaStream();
  useAppStore.setState({ qaMessages: [], qaStream: '', summaryStream: '' });
}

describe('stream batching — summaryStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStreams();
    // v0.18.22 R36 P1: appendStream 이 isGenerating=true 일 때만 토큰을 받도록
    // 가드 추가됨 (appendQaStream R32 P3 미러, ghost token 차단). 기존 배치 테스트는
    // 그 가드를 우회하기 위해 명시 활성화.
    useAppStore.setState({ isGenerating: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    useAppStore.setState({ isGenerating: false });
  });

  it('appendStream 은 50ms 후 batched flush 로 summaryStream 에 반영된다', () => {
    const s = useAppStore.getState();
    s.appendStream('a');
    s.appendStream('b');
    s.appendStream('c');
    // 타이머가 돌기 전에는 아직 stream 에 반영되지 않음
    expect(useAppStore.getState().summaryStream).toBe('');
    vi.advanceTimersByTime(50);
    expect(useAppStore.getState().summaryStream).toBe('abc');
  });

  it('ghost token 가드: append → clear 후 타이머가 fire 해도 stream 은 비어있다', () => {
    const s = useAppStore.getState();
    s.appendStream('ghost');
    // 타이머 도착 전에 clear — cleared 플래그 설정, buffer 삭제
    s.clearStream();
    // 스케줄된 setTimeout 콜백이 실행되어도 cleared=true 라 set 호출하지 않아야 한다
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().summaryStream).toBe('');
  });

  it('flushStream 은 즉시 buffer 를 summaryStream 에 합친다', () => {
    const s = useAppStore.getState();
    s.appendStream('pending');
    s.flushStream();
    expect(useAppStore.getState().summaryStream).toBe('pending');
    // flush 후 타이머가 추가로 fire 해도 double-apply 되지 않는다 (buffer 비움 + timer null)
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().summaryStream).toBe('pending');
  });

  // v0.18.22 R36 P1 회귀 가드: isGenerating=false 면 토큰 무시.
  // appendQaStream(R32 P3) 의 ghost-token race 가 요약 측에도 비대칭으로 존재하던 결함을
  // 동일 입구 게이트로 차단. 사용자 Stop → handleAbort 가 flushStream + setIsGenerating(false)
  // 직후 in-flight IPC 토큰이 도착해도 summaryStream 에 ghost text 가 남지 않아야 한다.
  it('isGenerating=false 일 때 appendStream 호출은 summaryStream 을 건드리지 않는다 (R36 P1 ghost-token race)', () => {
    useAppStore.setState({ isGenerating: false });
    const s = useAppStore.getState();
    s.appendStream('zombie');
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().summaryStream).toBe('');
  });
});

describe('stream batching — qaStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStreams();
    // v0.18.19 patch R32 P3: appendQaStream 이 isQaGenerating=true 일 때만 토큰을 받도록
    // 가드 추가됨 (ghost token 차단). 기존 배치 테스트는 그 가드를 우회하기 위해 명시 활성화.
    useAppStore.setState({ isQaGenerating: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    useAppStore.setState({ isQaGenerating: false });
  });

  it('appendQaStream 도 동일하게 50ms batched flush 동작', () => {
    const s = useAppStore.getState();
    s.appendQaStream('x');
    s.appendQaStream('y');
    expect(useAppStore.getState().qaStream).toBe('');
    vi.advanceTimersByTime(50);
    expect(useAppStore.getState().qaStream).toBe('xy');
  });

  it('qa ghost token 가드: clearQaStream 후 타이머 fire 해도 잔존 없음', () => {
    const s = useAppStore.getState();
    s.appendQaStream('gh');
    s.clearQaStream();
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().qaStream).toBe('');
  });

  it('appendQaStream 이후 새 append 는 flush 이후에도 버퍼 초기화되어 정상 축적', () => {
    const s = useAppStore.getState();
    s.appendQaStream('first ');
    vi.advanceTimersByTime(50);
    s.appendQaStream('second');
    vi.advanceTimersByTime(50);
    expect(useAppStore.getState().qaStream).toBe('first second');
  });

  // v0.18.19 patch R32 P3 회귀 가드: isQaGenerating=false 면 토큰 무시.
  it('isQaGenerating=false 일 때 append 호출은 qaStream 을 건드리지 않는다 (R32 P3 ghost-token race)', () => {
    useAppStore.setState({ isQaGenerating: false });
    const s = useAppStore.getState();
    s.appendQaStream('zombie');
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().qaStream).toBe('');
  });
});

describe('addQaMessage FIFO cap (10 turns = 20 messages)', () => {
  beforeEach(() => { resetStreams(); });

  it('20 메시지까지는 그대로 보존', () => {
    const s = useAppStore.getState();
    for (let i = 0; i < 10; i++) {
      s.addQaMessage({ role: 'user', content: `u${i}` });
      s.addQaMessage({ role: 'assistant', content: `a${i}` });
    }
    const msgs = useAppStore.getState().qaMessages;
    expect(msgs).toHaveLength(20);
    expect(msgs[0]!.content).toBe('u0');
    expect(msgs[19]!.content).toBe('a9');
  });

  it('v0.18.5 M3: 21번째(홀수 excess) 메시지 추가 시 짝수(2개) drop — 윈도우는 19개로 수축하되 user 로 시작', () => {
    const s = useAppStore.getState();
    for (let i = 0; i < 10; i++) {
      s.addQaMessage({ role: 'user', content: `u${i}` });
      s.addQaMessage({ role: 'assistant', content: `a${i}` });
    }
    // 21번째 메시지 = 11턴의 user
    s.addQaMessage({ role: 'user', content: 'u10' });
    const msgs = useAppStore.getState().qaMessages;
    // excess=1 → dropCount=2 → u0/a0 쌍 drop. 첫 메시지는 u1 (user→assistant 짝 유지).
    expect(msgs).toHaveLength(19);
    expect(msgs[0]!.role).toBe('user');
    expect(msgs[0]!.content).toBe('u1');
    expect(msgs[msgs.length - 1]!.content).toBe('u10');
  });

  it('v0.18.5 M3: 22번째(짝수 excess) 메시지까지 추가되면 윈도우 20개 회복 + user→assistant 불변식 유지', () => {
    const s = useAppStore.getState();
    for (let i = 0; i < 10; i++) {
      s.addQaMessage({ role: 'user', content: `u${i}` });
      s.addQaMessage({ role: 'assistant', content: `a${i}` });
    }
    s.addQaMessage({ role: 'user', content: 'u10' });
    s.addQaMessage({ role: 'assistant', content: 'a10' });
    const msgs = useAppStore.getState().qaMessages;
    expect(msgs).toHaveLength(20);
    expect(msgs[0]!.role).toBe('user');
    expect(msgs[0]!.content).toBe('u1');
    expect(msgs[msgs.length - 1]!.content).toBe('a10');
  });

  it('v0.18.5 M3 불변식: FIFO 동작 중 윈도우 선두는 항상 user 역할', () => {
    const s = useAppStore.getState();
    // 13 턴(26 메시지) 주입하며 매 호출 후 첫 메시지 role 을 확인
    for (let i = 0; i < 13; i++) {
      s.addQaMessage({ role: 'user', content: `u${i}` });
      const afterUser = useAppStore.getState().qaMessages;
      if (afterUser.length > 0) expect(afterUser[0]!.role).toBe('user');
      s.addQaMessage({ role: 'assistant', content: `a${i}` });
      const afterAssistant = useAppStore.getState().qaMessages;
      if (afterAssistant.length > 0) expect(afterAssistant[0]!.role).toBe('user');
    }
  });

  it('메시지에는 고유 id 가 부여된다', () => {
    const s = useAppStore.getState();
    s.addQaMessage({ role: 'user', content: 'q' });
    s.addQaMessage({ role: 'assistant', content: 'a' });
    const msgs = useAppStore.getState().qaMessages;
    expect(msgs[0]!.id).toBeTruthy();
    expect(msgs[1]!.id).toBeTruthy();
    expect(msgs[0]!.id).not.toBe(msgs[1]!.id);
  });
});

describe('citationPanelWidth clamp + persist', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 이전 테스트의 localStorage 잔존 초기화
    delete lsStore['citationPanelWidth'];
  });
  afterEach(() => { vi.useRealTimers(); });

  it('0.2–0.8 범위로 clamp 된다', () => {
    const s = useAppStore.getState();
    s.setCitationPanelWidth(0.05);
    expect(useAppStore.getState().citationPanelWidth).toBe(0.2);
    s.setCitationPanelWidth(0.95);
    expect(useAppStore.getState().citationPanelWidth).toBe(0.8);
    s.setCitationPanelWidth(0.5);
    expect(useAppStore.getState().citationPanelWidth).toBe(0.5);
  });

  it('200ms 디바운스 후 localStorage 에 저장된다 (마지막 값만)', () => {
    const s = useAppStore.getState();
    s.setCitationPanelWidth(0.3);
    s.setCitationPanelWidth(0.4);
    s.setCitationPanelWidth(0.55);
    // 디바운스 창 내에선 아직 미저장
    expect(lsStore['citationPanelWidth']).toBeUndefined();
    vi.advanceTimersByTime(200);
    expect(lsStore['citationPanelWidth']).toBe('0.55');
  });
});

// v1.6.0: 뷰어 배율 — 앱 전체 하나, 재시작 후 유지(persistRatio 경로에 편입).
describe('pdfViewerZoom clamp + persist', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('기본값은 1(화면 맞춤)', () => {
    expect(useAppStore.getState().pdfViewerZoom).toBe(1);
  });

  it('0.5–3 범위로 clamp 되고 비정상 값은 1 로', () => {
    const s = useAppStore.getState();
    s.setPdfViewerZoom(0.1);
    expect(useAppStore.getState().pdfViewerZoom).toBe(0.5);
    s.setPdfViewerZoom(7);
    expect(useAppStore.getState().pdfViewerZoom).toBe(3);
    s.setPdfViewerZoom(Number.NaN);
    expect(useAppStore.getState().pdfViewerZoom).toBe(1);
    s.setPdfViewerZoom(1.5);
    expect(useAppStore.getState().pdfViewerZoom).toBe(1.5);
  });

  it('200ms 디바운스 후 localStorage 에 저장된다 (마지막 값만)', () => {
    const s = useAppStore.getState();
    s.setPdfViewerZoom(1.25);
    s.setPdfViewerZoom(1.5);
    expect(lsStore['pdfViewerZoom']).toBeUndefined();
    vi.advanceTimersByTime(200);
    expect(lsStore['pdfViewerZoom']).toBe('1.5');
  });

  it('디바운스 미발화 상태에서 flush → 즉시 저장 (종료 경로 편입)', () => {
    useAppStore.getState().setPdfViewerZoom(2);
    expect(lsStore['pdfViewerZoom']).toBeUndefined();
    flushPendingWrites();
    expect(lsStore['pdfViewerZoom']).toBe('2');
  });

  // 패널 비율 복원은 0.2~0.8 범위 검사를 거치는데 배율은 0.5~3 이다 — 그 검사를 그대로 타면
  // 200% 가 "범위 밖" 으로 버려져 재시작마다 100% 로 돌아간다(선택된 요구: 재시작 후 유지).
  it('모듈 초기화 시 저장된 배율(2)을 복원한다 — 패널 비율의 0.2~0.8 검사에 걸리지 않는다', async () => {
    lsStore['pdfViewerZoom'] = '2';
    vi.resetModules();
    const fresh = await import('../store');
    expect(fresh.useAppStore.getState().pdfViewerZoom).toBe(2);
  });

  it('저장값이 손상돼 있으면(범위 밖) 1 로 복원한다', async () => {
    lsStore['pdfViewerZoom'] = '99';
    vi.resetModules();
    const fresh = await import('../store');
    expect(fresh.useAppStore.getState().pdfViewerZoom).toBe(1);
  });
});

/**
 * QA33(H6): v1.5.0 세로 분할이 **끝에서 끝까지 무보호**였다 — 뮤테이션 실측에서 복원·clamp·
 * 영속화 3종이 전부 생존했다(`summarySplitRatio: 0.5` 상수로 박아도 전량 그린). 형제인
 * `pdfViewerZoom` 은 같은 4종이 모두 검출되므로, v1.5.0→v1.6.0 사이의 형제 누락이다.
 * `citationPanelWidth` 도 clamp·persist 만 있고 **복원** 단언이 없어 함께 채운다.
 */
describe('summarySplitRatio clamp + persist + 복원', () => {
  beforeEach(() => { vi.useFakeTimers(); delete lsStore['summarySplitRatio']; });
  afterEach(() => { vi.useRealTimers(); delete lsStore['summarySplitRatio']; });

  it('기본값은 0.5(균등 분할)', () => {
    expect(useAppStore.getState().summarySplitRatio).toBe(0.5);
  });

  it('0.2–0.8 범위로 clamp 된다 — 한쪽 pane 이 사라지지 않도록', () => {
    const s = useAppStore.getState();
    s.setSummarySplitRatio(0.05);
    expect(useAppStore.getState().summarySplitRatio).toBe(0.2);
    s.setSummarySplitRatio(0.95);
    expect(useAppStore.getState().summarySplitRatio).toBe(0.8);
    s.setSummarySplitRatio(0.7);
    expect(useAppStore.getState().summarySplitRatio).toBe(0.7);
  });

  it('200ms 디바운스 후 저장되고, 미발화 상태의 flush 도 커밋한다', () => {
    useAppStore.getState().setSummarySplitRatio(0.65);
    expect(lsStore['summarySplitRatio']).toBeUndefined();
    vi.advanceTimersByTime(200);
    expect(lsStore['summarySplitRatio']).toBe('0.65');
    useAppStore.getState().setSummarySplitRatio(0.35);
    flushPendingWrites();
    expect(lsStore['summarySplitRatio']).toBe('0.35');
  });

  it('모듈 초기화 시 저장된 비율을 복원한다 (재시작 후 유지)', async () => {
    lsStore['summarySplitRatio'] = '0.7';
    vi.resetModules();
    const fresh = await import('../store');
    expect(fresh.useAppStore.getState().summarySplitRatio).toBe(0.7);
  });

  it('저장값이 범위 밖이면 0.5 로 복원한다', async () => {
    lsStore['summarySplitRatio'] = '0.95';
    vi.resetModules();
    const fresh = await import('../store');
    expect(fresh.useAppStore.getState().summarySplitRatio).toBe(0.5);
  });
});

describe('citationPanelWidth 복원', () => {
  afterEach(() => { delete lsStore['citationPanelWidth']; });

  it('모듈 초기화 시 저장된 비율을 복원한다', async () => {
    lsStore['citationPanelWidth'] = '0.35';
    vi.resetModules();
    const fresh = await import('../store');
    expect(fresh.useAppStore.getState().citationPanelWidth).toBe(0.35);
  });
});

// v0.18.6 D1 — notice 채널이 error 와 분리되어 있어 setError(null) 이 notice 를 클리어하지 않음.
describe('notice channel (D1)', () => {
  it('setError(null) 은 notice 를 건드리지 않는다', () => {
    const s = useAppStore.getState();
    s.setNotice({ message: '다중 파일 경고' });
    s.setError({ code: 'PDF_PARSE_FAIL', message: '에러 발생' });
    expect(useAppStore.getState().notice?.message).toBe('다중 파일 경고');
    s.setError(null);
    // 핵심: error 가 지워져도 notice 는 그대로
    expect(useAppStore.getState().error).toBeNull();
    expect(useAppStore.getState().notice?.message).toBe('다중 파일 경고');
  });

  it('setNotice(null) 은 error 를 건드리지 않는다 (대칭)', () => {
    const s = useAppStore.getState();
    s.setError({ code: 'PDF_PARSE_FAIL', message: '에러' });
    s.setNotice({ message: 'notice' });
    s.setNotice(null);
    expect(useAppStore.getState().error?.message).toBe('에러');
    expect(useAppStore.getState().notice).toBeNull();
  });

  // R30 P2 (v0.18.18): setNotice 후 일정 시간(6초) 지나면 자동으로 dismiss.
  it('setNotice 후 6초 경과하면 자동으로 notice 가 null 로 비워진다', () => {
    vi.useFakeTimers();
    try {
      const s = useAppStore.getState();
      s.setNotice({ message: '자동 dismiss 테스트' });
      expect(useAppStore.getState().notice?.message).toBe('자동 dismiss 테스트');
      // 6초 직전엔 남아 있어야 함
      vi.advanceTimersByTime(5999);
      expect(useAppStore.getState().notice).not.toBeNull();
      // 6초 도달 시 비워짐
      vi.advanceTimersByTime(1);
      expect(useAppStore.getState().notice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('setNotice 중복 호출 시 이전 타이머는 cancel 되고 마지막 notice 만 dismiss 대상', () => {
    vi.useFakeTimers();
    try {
      const s = useAppStore.getState();
      s.setNotice({ message: 'first' });
      vi.advanceTimersByTime(3000);
      s.setNotice({ message: 'second' });
      // 'first' 의 타이머가 cancel 됐는지 — 3 + 3 = 6초 경과해도 'second' 는 살아 있어야 함
      vi.advanceTimersByTime(3000);
      expect(useAppStore.getState().notice?.message).toBe('second');
      // 'second' 의 자체 6초 후엔 dismiss
      vi.advanceTimersByTime(3000);
      expect(useAppStore.getState().notice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // R31 회귀 (v0.18.18 patch): setNotice(null) 호출 시 pending 타이머 cancel.
  it('setNotice(null) 호출 시 pending dismiss 타이머는 cancel 된다', () => {
    vi.useFakeTimers();
    try {
      const s = useAppStore.getState();
      s.setNotice({ message: 'pending' });
      vi.advanceTimersByTime(3000);
      // 사용자가 직접 닫기 → pending 6초 타이머는 cancel 되어야 함
      s.setNotice(null);
      expect(useAppStore.getState().notice).toBeNull();
      // 추가로 3초 흘려도 stale 타이머가 발화해 다른 동작을 일으키지 않아야 함
      vi.advanceTimersByTime(3000);
      // 새 notice 를 설정해 6초 dismiss 가 정상 작동하는지 확인 — 이전 타이머가 cancel
      // 안 됐다면 3초 후 (전 타이머 6초 도달) 잘못된 dismiss 발화 가능.
      s.setNotice({ message: 'fresh' });
      vi.advanceTimersByTime(5999);
      expect(useAppStore.getState().notice?.message).toBe('fresh');
      vi.advanceTimersByTime(1);
      expect(useAppStore.getState().notice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

// R28 P2 (v0.18.12): setDocument 비-null 분기에서도 resetSummaryState 가 호출되어
// 이전 문서의 stale 상태가 새 문서로 누출되지 않아야 함.
describe('setDocument(newDoc) — stale state cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStreams();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('새 문서 로드 시 이전 문서의 summaryStream / qaMessages / summary 가 모두 비워진다', () => {
    const s = useAppStore.getState();
    // 이전 문서 + stale 데이터 시뮬레이션
    s.setDocument({
      id: 'old',
      fileName: 'old.pdf',
      filePath: '/old.pdf',
      pageCount: 1,
      extractedText: 'a'.repeat(50),
      pageTexts: ['a'.repeat(50)],
      chapters: [],
      images: [],
      createdAt: new Date(),
    });
    useAppStore.setState({
      summaryStream: '이전 요약 본문',
      summary: {
        id: 'sum-old',
        documentId: 'old',
        type: 'full',
        content: '이전 요약',
        model: 'gemma3',
        provider: 'ollama',
        createdAt: new Date(),
        durationMs: 1000,
      },
      qaMessages: [{ id: 'msg-old', role: 'user', content: '이전 질문' }],
    });
    expect(useAppStore.getState().summaryStream).toBe('이전 요약 본문');

    // 새 문서 로드
    s.setDocument({
      id: 'new',
      fileName: 'new.pdf',
      filePath: '/new.pdf',
      pageCount: 1,
      extractedText: 'b'.repeat(50),
      pageTexts: ['b'.repeat(50)],
      chapters: [],
      images: [],
      createdAt: new Date(),
    });

    const after = useAppStore.getState();
    expect(after.document?.fileName).toBe('new.pdf');
    expect(after.summaryStream).toBe('');
    expect(after.summary).toBeNull();
    expect(after.qaMessages).toEqual([]);
    expect(after.enrichedPageTexts).toBeNull();
  });
});

// v0.18.20 R32 P2: resetSummaryState 가 in-flight ai 요청을 abort 하지 않아 stale 토큰이
// 새 세션에 인터리브되던 cross-session contamination 회귀 가드.
describe('resetSummaryState abort propagation (R32 P2)', () => {
  beforeEach(() => {
    resetStreams();
    // window.electronAPI.ai.abort 호출 카운트 리셋
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    abortMock.mockClear();
  });

  it('qaRequestId 가 있으면 abort 가 호출된다', () => {
    useAppStore.setState({ qaRequestId: 'qa-stale-123' });
    useAppStore.getState().resetSummaryState();
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    expect(abortMock).toHaveBeenCalledWith('qa-stale-123');
  });

  it('currentRequestId 가 있으면 abort 가 호출된다 (요약 중 문서 전환)', () => {
    useAppStore.setState({ currentRequestId: 'sum-stale-456' });
    useAppStore.getState().resetSummaryState();
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    expect(abortMock).toHaveBeenCalledWith('sum-stale-456');
  });

  it('두 id 모두 있으면 둘 다 abort 한다', () => {
    useAppStore.setState({ qaRequestId: 'qa-1', currentRequestId: 'sum-1' });
    useAppStore.getState().resetSummaryState();
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    expect(abortMock).toHaveBeenCalledWith('qa-1');
    expect(abortMock).toHaveBeenCalledWith('sum-1');
    expect(abortMock).toHaveBeenCalledTimes(2);
  });

  // QA21(B-MED, 과금): 문서 교체 경로는 `clearQa()` → `setDocument()`(→resetSummaryState) 순서라,
  // clearQa 가 qaRequestId 를 먼저 null 로 만들면 뒤따르는 abort 가 대상을 잃는다. 그러면
  // in-flight 클라우드 Q&A 요청이 끊기지 않고 완주하며 계속 과금된다(응답은 버려지므로 순손실).
  it('clearQa 가 qaRequestId 를 지우기 전에 abort 를 호출한다 (문서 교체 시 고아 요청 방지)', () => {
    useAppStore.setState({ qaRequestId: 'qa-inflight-789', isQaGenerating: true });
    useAppStore.getState().clearQa();
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    expect(abortMock).toHaveBeenCalledWith('qa-inflight-789');
    expect(useAppStore.getState().qaRequestId).toBeNull();
  });

  // 실제 순서 재현: clearQa 직후 resetSummaryState 가 돌아도 abort 는 정확히 1회여야 한다
  // (clearQa 가 이미 끊었고 id 는 비었으므로 reset 은 중복 abort 하지 않는다).
  it('clearQa → resetSummaryState 연쇄에서 abort 중복 호출이 없다', () => {
    useAppStore.setState({ qaRequestId: 'qa-once', currentRequestId: null });
    useAppStore.getState().clearQa();
    useAppStore.getState().resetSummaryState();
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    expect(abortMock).toHaveBeenCalledTimes(1);
  });

  it('id 가 모두 null 이면 abort 가 호출되지 않는다', () => {
    useAppStore.setState({ qaRequestId: null, currentRequestId: null });
    useAppStore.getState().resetSummaryState();
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    expect(abortMock).not.toHaveBeenCalled();
  });

  it('reset 이후 store 의 qaRequestId/currentRequestId 는 null 로 비워진다', () => {
    useAppStore.setState({ qaRequestId: 'q', currentRequestId: 'c' });
    useAppStore.getState().resetSummaryState();
    const after = useAppStore.getState();
    expect(after.qaRequestId).toBeNull();
    expect(after.currentRequestId).toBeNull();
  });

  it('ai.abort 가 reject 해도 reset 의 동기 동작은 유지된다 (silent catch)', () => {
    const abortMock = window.electronAPI.ai.abort as ReturnType<typeof vi.fn>;
    abortMock.mockReturnValueOnce(Promise.reject(new Error('IPC down')));
    useAppStore.setState({ qaRequestId: 'q' });
    expect(() => useAppStore.getState().resetSummaryState()).not.toThrow();
    expect(useAppStore.getState().qaRequestId).toBeNull();
  });
});

// v0.18.20 R32 P2: setError 가 sanitizeErrorPath 를 자동 적용해 PDF parse / file-dialog
// 에러에 포함된 절대경로가 banner 로 새지 않도록 함. AppErrorBoundary 의 render-time 경로
// 와 별도 채널 (App.tsx drop/Ctrl+O, PdfUploader 등) 의 정보 누출 회귀 가드.
describe('setError path sanitization (R32 P2)', () => {
  it('Windows 홈 경로가 message 에 포함되면 ~ 로 치환', () => {
    const s = useAppStore.getState();
    s.setError({ code: 'PDF_PARSE_FAIL', message: "ENOENT: 'C:\\Users\\jjw\\Documents\\private.pdf'" });
    const msg = useAppStore.getState().error?.message ?? '';
    expect(msg).not.toContain('jjw');
    expect(msg).not.toContain('private.pdf');
    expect(msg).toContain('~');
  });

  it('Linux 홈 경로도 치환', () => {
    useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: 'cannot read /home/alice/work/a.pdf' });
    const msg = useAppStore.getState().error?.message ?? '';
    expect(msg).not.toContain('alice');
    expect(msg).toContain('~');
  });

  it('Windows 일반 드라이브 경로는 <path> 로 치환', () => {
    useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: 'failed at D:\\Projects\\secret\\plan.pdf' });
    const msg = useAppStore.getState().error?.message ?? '';
    expect(msg).not.toContain('secret');
    expect(msg).toContain('<path>');
  });

  it('setError(null) 은 그대로 null', () => {
    useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: 'pre' });
    useAppStore.getState().setError(null);
    expect(useAppStore.getState().error).toBeNull();
  });

  it('경로 없는 일반 message 는 원본 보존', () => {
    useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: 'pdfjs internal error: invalid xref' });
    expect(useAppStore.getState().error?.message).toBe('pdfjs internal error: invalid xref');
  });
});

// v0.18.19 patch R32 P2 회귀: setEnrichedPageTexts 는 단순 setter 지만, use-summarize 의
// Vision-partial-failure 경로에서 명시적으로 null 호출해야 stale enriched 데이터가 RAG 에
// 남지 않는다. 이 store-level 동작은 setter 자체가 idempotent 임을 확인하는 가드.
describe('setEnrichedPageTexts idempotent null reset (R32 P2)', () => {
  it('이전에 enriched 값이 있어도 null 호출 시 정확히 null 로 비워진다', () => {
    const s = useAppStore.getState();
    s.setEnrichedPageTexts(['page1 + image desc', 'page2 + image desc']);
    expect(useAppStore.getState().enrichedPageTexts).not.toBeNull();
    s.setEnrichedPageTexts(null);
    expect(useAppStore.getState().enrichedPageTexts).toBeNull();
  });

  it('이미 null 인 상태에서 null 재호출도 안전 (멱등)', () => {
    useAppStore.getState().setEnrichedPageTexts(null);
    useAppStore.getState().setEnrichedPageTexts(null);
    expect(useAppStore.getState().enrichedPageTexts).toBeNull();
  });

  // v0.18.22 R36 P2 회귀 가드: 동일 reference 호출은 version bump 도 건너뛴다.
  // 이전엔 idempotent null 호출도 매번 version 을 증가시켜, fingerprint 로직이 향후
  // `r` 분기에서 version 을 포함하도록 바뀌면 false-positive 재빌드가 발생하던 잠재 결함.
  it('R36 P2: 동일 reference 재호출 시 version 은 증가하지 않는다', () => {
    useAppStore.getState().setEnrichedPageTexts(null);
    const v0 = useAppStore.getState().enrichedPageTextsVersion;
    useAppStore.getState().setEnrichedPageTexts(null);
    useAppStore.getState().setEnrichedPageTexts(null);
    expect(useAppStore.getState().enrichedPageTextsVersion).toBe(v0);

    const same = ['p1', 'p2'];
    useAppStore.getState().setEnrichedPageTexts(same);
    const v1 = useAppStore.getState().enrichedPageTextsVersion;
    useAppStore.getState().setEnrichedPageTexts(same);
    expect(useAppStore.getState().enrichedPageTextsVersion).toBe(v1);

    // 다른 reference(다른 내용) 는 bump — useRagBuilder 가 새 enrichment 로 재빌드해야 한다.
    useAppStore.getState().setEnrichedPageTexts(['p1', 'p2 + 새 그림 설명']);
    expect(useAppStore.getState().enrichedPageTextsVersion).toBe(v1 + 1);
  });

  // QA36(R-1, High): 종전에는 "다른 reference(같은 내용)" 도 의도된 bump 였다(내용 비교 대신 참조
  // 비교). 그런데 요약은 run 마다 enriched 배열을 **새로 만든다** — 다시 요약하거나 유형만 바꿔도
  // 버전이 올라 RAG 가 문서 전체를 다시 임베딩했다(클라우드 임베딩이면 실과금, 로컬이면 수 분).
  it('QA36: 내용이 같은 새 배열은 version 을 올리지 않고 기존 참조를 유지한다', () => {
    const first = ['p1 [이미지 분석: A]', 'p2'];
    useAppStore.getState().setEnrichedPageTexts(first);
    const v = useAppStore.getState().enrichedPageTextsVersion;
    useAppStore.getState().setEnrichedPageTexts(['p1 [이미지 분석: A]', 'p2']);
    expect(useAppStore.getState().enrichedPageTextsVersion).toBe(v);
    // 참조까지 유지해야 useRagBuilder 의 deps(enrichedPageTexts)도 흔들리지 않는다.
    expect(useAppStore.getState().enrichedPageTexts).toBe(first);
    // 길이가 다르거나 한 칸이라도 다르면 종전대로 bump.
    useAppStore.getState().setEnrichedPageTexts(['p1 [이미지 분석: A]']);
    expect(useAppStore.getState().enrichedPageTextsVersion).toBe(v + 1);
    useAppStore.getState().setEnrichedPageTexts(['p1 [이미지 분석: B]']);
    expect(useAppStore.getState().enrichedPageTextsVersion).toBe(v + 2);
  });
});

// session-persistence(module-3): 복원 게이트/마커 + resetSummaryState 초기화.
describe('session-persistence store fields', () => {
  it('setSessionRestorePending / setRestoredSession 동작', () => {
    useAppStore.getState().setSessionRestorePending(true);
    expect(useAppStore.getState().sessionRestorePending).toBe(true);
    const marker = { docId: 'd1', provider: 'ollama', embedModel: 'm' };
    useAppStore.getState().setRestoredSession(marker);
    expect(useAppStore.getState().restoredSession).toEqual(marker);
  });

  it('setQaMessages 는 대화를 일괄 교체', () => {
    useAppStore.getState().setQaMessages([
      { id: 'a', role: 'user', content: 'q' },
      { id: 'b', role: 'assistant', content: 'a' },
    ]);
    expect(useAppStore.getState().qaMessages).toHaveLength(2);
    expect(useAppStore.getState().qaMessages[0]!.id).toBe('a');
  });

  it('resetSummaryState 는 restoredSession/sessionRestorePending 를 초기화', () => {
    useAppStore.getState().setRestoredSession({ docId: 'd1', provider: 'ollama', embedModel: 'm' });
    useAppStore.getState().setSessionRestorePending(true);
    useAppStore.getState().resetSummaryState();
    expect(useAppStore.getState().restoredSession).toBeNull();
    expect(useAppStore.getState().sessionRestorePending).toBe(false);
  });

  it('H1: summaryCollapsed 는 setSummaryCollapsed 로 토글, resetSummaryState 가 false 로 초기화', () => {
    // 접힌 채로 문서 전환/완전 닫기 시 collapsed 가 stale-true 로 남으면 새 문서의 뷰어가
    // 숨겨지는 회귀 — resetSummaryState(=setDocument 경로) 가 반드시 false 로 리셋해야 한다.
    useAppStore.getState().setSummaryCollapsed(true);
    expect(useAppStore.getState().summaryCollapsed).toBe(true);
    useAppStore.getState().resetSummaryState();
    expect(useAppStore.getState().summaryCollapsed).toBe(false);
  });
});

describe('컬렉션 Q&A 상태 (multi-doc Phase 2)', () => {
  beforeEach(() => {
    useAppStore.setState({ collection: { enabled: false, memberHashes: [] } });
  });

  it('기본값은 비활성 + 빈 멤버', () => {
    expect(useAppStore.getState().collection).toEqual({ enabled: false, memberHashes: [] });
  });

  it('setCollectionEnabled 는 멤버를 보존한 채 모드만 토글', () => {
    useAppStore.getState().setCollectionMembers(['a', 'b']);
    useAppStore.getState().setCollectionEnabled(true);
    expect(useAppStore.getState().collection).toEqual({ enabled: true, memberHashes: ['a', 'b'] });
    useAppStore.getState().setCollectionEnabled(false);
    expect(useAppStore.getState().collection.memberHashes).toEqual(['a', 'b']); // 멤버 보존
  });

  it('toggleCollectionMember 는 포함/제외를 번갈아 적용', () => {
    const s = useAppStore.getState();
    s.toggleCollectionMember('a');
    expect(useAppStore.getState().collection.memberHashes).toEqual(['a']);
    s.toggleCollectionMember('b');
    expect(useAppStore.getState().collection.memberHashes).toEqual(['a', 'b']);
    s.toggleCollectionMember('a'); // 제외
    expect(useAppStore.getState().collection.memberHashes).toEqual(['b']);
  });

  // R46 Important: 닫힌 탭의 docHash 가 컬렉션 멤버에 stale 로 남지 않아야 함
  it('removeOpenTab 은 닫힌 탭의 docHash 를 컬렉션 멤버에서도 제거 (후보 2개 이상 남으면 모드 유지)', () => {
    useAppStore.setState({
      openTabs: [
        { filePath: '/a', fileName: 'a.pdf', pageCount: 1, docHash: 'ha' },
        { filePath: '/b', fileName: 'b.pdf', pageCount: 1, docHash: 'hb' },
        { filePath: '/c', fileName: 'c.pdf', pageCount: 1, docHash: 'hc' },
      ],
      collection: { enabled: true, memberHashes: ['ha', 'hb', 'hc'] },
    });
    useAppStore.getState().removeOpenTab('/b');
    expect(useAppStore.getState().collection.memberHashes).toEqual(['ha', 'hc']);
    expect(useAppStore.getState().collection.enabled).toBe(true); // 후보 2개 남음 → 모드 유지
  });

  // QA6-C M1: 후보(docHash 탭)가 2개 미만이면 CollectionBar 가 렌더되지 않아 토글을 끌 수 없는
  // "유령 활성"이 남고, resolveCollectionSearch 가 컬렉션 경로로 진입해 모든 답변에 오도성 강등
  // 경고가 붙었다 → 후보<2 면 컬렉션 모드 전체 리셋.
  it('removeOpenTab 으로 docHash 후보가 2개 미만이 되면 컬렉션 모드 초기화 (탭 2→1 유령 활성 방지)', () => {
    useAppStore.setState({
      openTabs: [
        { filePath: '/a', fileName: 'a.pdf', pageCount: 1, docHash: 'ha' },
        { filePath: '/b', fileName: 'b.pdf', pageCount: 1, docHash: 'hb' },
      ],
      collection: { enabled: true, memberHashes: ['ha', 'hb'] },
    });
    useAppStore.getState().removeOpenTab('/b');
    expect(useAppStore.getState().openTabs).toHaveLength(1);
    expect(useAppStore.getState().collection).toEqual({ enabled: false, memberHashes: [] });
  });

  // QA23(A/D-MED, 회수 불가 손실): 저장된 컬렉션을 **열자마자의 정상 상태**는
  // enabled=false + memberHashes=[] 다(openCollection 이 그렇게 초기화한다). 그런데 해제 조건이
  // 그 둘만 봐서, 이 상태에서 탭을 전부 닫아도 `saved` 소속이 남았다. 이후 **무관한 문서**를
  // 열어 저장하면 이름이 프리필된 채 같은 id 로 upsert 돼 원본 컬렉션의 멤버가 통째로 교체된다
  // (확인 프롬프트도 되돌리기도 없음 — collections.json 은 유일 사본).
  it('컬렉션을 열기만 하고 탭을 전부 닫으면 saved 소속도 함께 끊긴다', () => {
    useAppStore.setState({
      openTabs: [
        { filePath: '/a', fileName: 'a.pdf', pageCount: 1, docHash: 'ha' },
        { filePath: '/b', fileName: 'b.pdf', pageCount: 1, docHash: 'hb' },
      ],
      // 열기 직후 상태: 토글 OFF, 멤버 미선택, 소속만 기록됨
      collection: { enabled: false, memberHashes: [], saved: { id: 'c1', name: '강의 묶음' } },
    });
    useAppStore.getState().removeOpenTab('/b');
    useAppStore.getState().removeOpenTab('/a');
    expect(useAppStore.getState().collection.saved, '해체된 세트의 소속이 남으면 안 된다').toBeUndefined();
  });

  it('removeOpenTab 으로 모든 탭이 닫히면 컬렉션 모드 초기화', () => {
    useAppStore.setState({
      openTabs: [{ filePath: '/a', fileName: 'a.pdf', pageCount: 1, docHash: 'ha' }],
      collection: { enabled: true, memberHashes: ['ha'] },
    });
    useAppStore.getState().removeOpenTab('/a');
    expect(useAppStore.getState().openTabs).toHaveLength(0);
    expect(useAppStore.getState().collection).toEqual({ enabled: false, memberHashes: [] });
  });
});

describe('updateSettings — 디바운스 저장 실패 처리', () => {
  // QA24 후속: `settingsLoadFailed` 는 **저장을 봉인하는** 상태다. 리셋하지 않으면 봉인 테스트
  // 이후의 테스트가 봉인된 스토어에서 돌아 IPC 가 아예 나가지 않는다 — 셔플 실행에서 실제로
  // 2건이 SETTINGS_LOAD_FAIL 로 깨졌다(고정 순서에서는 봉인 테스트가 뒤에 있어 가려져 있었음).
  // QA22 가 야간 셔플 잡을 만든 이유가 이 클래스이고, 이번엔 내가 만든 상태가 원인이었다.
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState({ error: null, settingsLoadFailed: false });
  });
  afterEach(() => {
    // 모듈 레벨 settingsSaveTimer 가 미발화로 남아 다음 테스트로 새지 않도록 정리.
    vi.clearAllTimers();
    vi.useRealTimers();
    useAppStore.setState({ error: null, settingsLoadFailed: false });
  });

  it('settings.set IPC 실패 → SETTINGS_SAVE_FAIL 에러 설정', async () => {
    vi.mocked(window.electronAPI.settings.set).mockRejectedValueOnce(new Error('disk full'));
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, theme: 'dark' });
    // 300ms 디바운스 만료 + .catch 마이크로태스크 flush
    await vi.advanceTimersByTimeAsync(300);
    expect(useAppStore.getState().error?.code).toBe('SETTINGS_SAVE_FAIL');
  });

  // ─── QA24(C-H1): settings:get 실패 후 덮어쓰기 봉인 ───
  // main 의 settings:set 도 read 실패 시 중단하지만 그 가드는 오류가 **지속되는 동안만** 유효하다.
  // EBUSY 가 풀린 뒤에는 read 가 성공하므로, 렌더러가 든 기본값 전량이 그대로 확정된다.
  it('settings:get 이 일시 I/O 오류로 실패 → 이후 저장이 봉인되고 IPC 가 나가지 않는다', async () => {
    const setMock = vi.mocked(window.electronAPI.settings.set);
    setMock.mockClear();
    vi.mocked(window.electronAPI.settings.get).mockRejectedValueOnce(
      Object.assign(new Error('EBUSY'), { code: 'EBUSY' }),
    );

    await useAppStore.getState().loadSettings();
    expect(useAppStore.getState().settingsLoadFailed).toBe(true);

    // 로드 실패 상태에서 사용자가 테마를 토글 — 스토어의 값은 사용자 설정이 아니라 기본값이다
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, theme: 'dark' });
    await vi.advanceTimersByTimeAsync(300);

    expect(setMock).not.toHaveBeenCalled();
    expect(useAppStore.getState().error?.code).toBe('SETTINGS_LOAD_FAIL');
  });

  it('settings:get 이 성공하면 봉인이 풀린다(부재/손상은 main 이 defaults 로 성공 반환)', async () => {
    const setMock = vi.mocked(window.electronAPI.settings.set);
    useAppStore.setState({ settingsLoadFailed: true });
    vi.mocked(window.electronAPI.settings.get).mockResolvedValueOnce({ theme: 'dark' });

    await useAppStore.getState().loadSettings();
    expect(useAppStore.getState().settingsLoadFailed).toBe(false);

    setMock.mockClear();
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, theme: 'light' });
    await vi.advanceTimersByTimeAsync(300);
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  it('성공하면 에러를 설정하지 않는다', async () => {
    // 기본 stub(set: () => Promise.resolve())이 성공 경로 — 별도 override 불필요.
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, theme: 'light' });
    await vi.advanceTimersByTimeAsync(300);
    expect(useAppStore.getState().error).toBeNull();
  });

  it('빠른 연속 변경은 마지막 1건만 IPC 전송(디바운스)', async () => {
    const setMock = vi.mocked(window.electronAPI.settings.set);
    const base = useAppStore.getState().settings;
    useAppStore.getState().updateSettings({ ...base, maxChunkSize: 2000 });
    useAppStore.getState().updateSettings({ ...base, maxChunkSize: 3000 });
    useAppStore.getState().updateSettings({ ...base, maxChunkSize: 4000 });
    await vi.advanceTimersByTimeAsync(300);
    expect(setMock).toHaveBeenCalledTimes(1);
    expect((setMock.mock.calls[0]![0] as { maxChunkSize: number }).maxChunkSize).toBe(4000);
  });

  // C5-M3(QA cycle5): whenSettingsCommitted — 대기 중 커밋이 있으면 IPC flush 완료까지 대기.
  // RAG 재빌드가 프로바이더 전환 직후 main 의 구 설정(300ms 디바운스 지연)으로 임베딩하던 race 의 방어.
  it('C5-M3: whenSettingsCommitted 는 디바운스 flush(IPC 완료) 후에 resolve', async () => {
    const setMock = vi.mocked(window.electronAPI.settings.set);
    setMock.mockClear();
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, provider: 'openai' });
    let resolved = false;
    void whenSettingsCommitted().then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(299);
    expect(resolved).toBe(false);           // flush 전 — 아직 대기
    expect(setMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);   // 300ms 도달 → IPC 발화 + settle
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(true);
  });

  it('C5-M3: 대기 커밋이 없으면 whenSettingsCommitted 는 즉시 resolve', async () => {
    let resolved = false;
    void whenSettingsCommitted().then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(0); // 마이크로태스크 flush
    expect(resolved).toBe(true);
  });

  it('C5-M3: IPC 실패해도 whenSettingsCommitted 는 settle(영구 대기 방지) + 에러 배너', async () => {
    vi.mocked(window.electronAPI.settings.set).mockRejectedValueOnce(new Error('disk full'));
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, theme: 'dark' });
    let resolved = false;
    void whenSettingsCommitted().then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(300);
    expect(resolved).toBe(true);
    expect(useAppStore.getState().error?.code).toBe('SETTINGS_SAVE_FAIL');
  });

  it('디바운스 발화 전 렌더러 컨텍스트 소실(electronAPI 부재) → 안전 no-op(unhandled 방지)', async () => {
    // 회귀 가드: 300ms 타이머가 앱 종료/테스트 teardown 후 발화하면 window.electronAPI 접근이
    // ReferenceError(unhandled)를 던져 CI 가 false-fail 했다(Node22 타이밍). 가드로 no-op 보장.
    const setMock = vi.mocked(window.electronAPI.settings.set);
    setMock.mockClear();
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, theme: 'dark' });
    const savedApi = window.electronAPI;
    (window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
    // throw 없이 통과해야 함(가드가 동기 ReferenceError 를 막음)
    await vi.advanceTimersByTimeAsync(300);
    expect(setMock).not.toHaveBeenCalled();
    expect(useAppStore.getState().error).toBeNull();
    (window as unknown as { electronAPI?: unknown }).electronAPI = savedApi;
  });
});

// QA7(B-LOW): pagehide flush — 종료/새로고침 직전 디바운스 미발화 pending 값을 즉시 커밋.
describe('flushPendingWrites (pagehide 종료 flush)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState({ error: null });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    useAppStore.setState({ error: null });
    delete lsStore['citationPanelWidth'];
  });

  it('설정 디바운스(300ms) 미발화 상태에서 flush → 즉시 IPC 발화 + 커밋 settle', async () => {
    const setMock = vi.mocked(window.electronAPI.settings.set);
    setMock.mockClear();
    useAppStore.getState().updateSettings({ ...useAppStore.getState().settings, provider: 'openai' });
    let resolved = false;
    void whenSettingsCommitted().then(() => { resolved = true; });
    // 300ms 도달 전 flush
    flushPendingWrites();
    expect(setMock).toHaveBeenCalledTimes(1);
    expect((setMock.mock.calls[0]![0] as { provider: string }).provider).toBe('openai');
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(true);
    // 이후 300ms 도달해도 중복 발화 없음(타이머 이미 clear)
    await vi.advanceTimersByTimeAsync(300);
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  it('패널폭 디바운스(200ms) 미발화 상태에서 flush → localStorage 즉시 저장', () => {
    useAppStore.getState().setCitationPanelWidth(0.7);
    expect(lsStore['citationPanelWidth']).toBeUndefined(); // 아직 미저장(디바운스)
    flushPendingWrites();
    expect(lsStore['citationPanelWidth']).toBe('0.7');
  });

  it('pending 없으면 no-op (throw 없음)', () => {
    const setMock = vi.mocked(window.electronAPI.settings.set);
    setMock.mockClear();
    expect(() => flushPendingWrites()).not.toThrow();
    expect(setMock).not.toHaveBeenCalled();
  });
});

// QA28(B-Important): 문서 교체 구간을 잠그는 store 플래그는 넷인데 isDocSwapPending 은 셋만
// 봤다 — openCollection 이 첫 멤버 복원 뒤 남은 멤버를 로드하는 창(sessionRestorePending 은
// 이미 내려간 상태)에서 요약/Q&A 시작이 통과했다. 네 플래그 각각 단독으로 true 를 만든다.
describe('isDocSwapPending (QA28 B-Important)', () => {
  it('collectionOpenInFlight 단독으로도 true', async () => {
    const { isDocSwapPending } = await import('../store');
    const base = { isParsing: false, isTabSwitching: false, sessionRestorePending: false, collectionOpenInFlight: false };
    expect(isDocSwapPending(base)).toBe(false);
    expect(isDocSwapPending({ ...base, collectionOpenInFlight: true })).toBe(true);
    // 형제 셋도 여전히 단독 true (회귀 방지)
    expect(isDocSwapPending({ ...base, isParsing: true })).toBe(true);
    expect(isDocSwapPending({ ...base, isTabSwitching: true })).toBe(true);
    expect(isDocSwapPending({ ...base, sessionRestorePending: true })).toBe(true);
  });
});
