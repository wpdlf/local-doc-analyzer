// @vitest-environment happy-dom

// PdfViewer 인용 점프 — 대상 쪽으로 스크롤한 **뒤에** 레이아웃이 바뀌어도 대상 쪽에 서 있는지.
//
// 렌더는 한 번에 한 쪽씩이고 순서는 "먼저 큐에 든 1쪽 → 인용 대상 → 나머지" 다. 그래서 대상이
// 그려진 순간에는 그 위쪽 쪽이 아직 200px 자리(placeholder)일 수 있고, 그때 계산한 스크롤 목표는
// 위쪽 쪽이 그려져 자라는 순간 낡는다. 실앱에서는 이 경합에 지면 뷰어가 **한 쪽 앞에서** 멈췄다
// (v1.13.0 실측: 요약 직후 6회 중 3회, CPU 를 2배 늦추면 5회 중 4회, 6배면 5회 전부).
//
// 여기서는 쪽마다 렌더 완료를 테스트가 쥐어 그 창을 결정적으로 만든다.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act } from '@testing-library/react';

const P = vi.hoisted(() => {
  const gates = new Map<number, { promise: Promise<void>; open: () => void }>();
  /** n쪽의 렌더가 끝나는 시점 — open() 을 부르기 전에는 그 쪽이 그려지지 않는다. */
  const gate = (n: number) => {
    let g = gates.get(n);
    if (!g) {
      let open!: () => void;
      const promise = new Promise<void>((resolve) => { open = resolve; });
      g = { promise, open };
      gates.set(n, g);
    }
    return g;
  };
  const pageFor = (n: number) => ({
    getViewport: ({ scale = 1 }: { scale?: number } = {}) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: gate(n).promise, cancel: vi.fn() }),
    cleanup: vi.fn(),
  });
  const makeDoc = (numPages: number) => ({
    numPages,
    getPage: vi.fn((n: number) => Promise.resolve(pageFor(n))),
    destroy: vi.fn(() => Promise.resolve()),
  });
  return { gates, gate, makeDoc, getDocument: vi.fn() };
});
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: 'mock-worker' },
  getDocument: P.getDocument,
}));

import { PdfViewer } from '../PdfViewer';
import { useAppStore } from '../../lib/store';

// ── ResizeObserver 목: 관측 대상을 잡아 두고 테스트가 통지를 직접 보낸다 ──
const roInstances: FakeRO[] = [];
class FakeRO {
  cb: ResizeObserverCallback;
  elements: Element[] = [];
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    roInstances.push(this);
  }
  observe(el: Element) { this.elements.push(el); }
  unobserve(el: Element) { this.elements = this.elements.filter((e) => e !== el); }
  disconnect() { this.elements = []; }
}

/** scrollIntoView 가 불린 요소들(순서대로)과 그때의 behavior. */
const scrolled: Element[] = [];
const behaviors: (ScrollBehavior | undefined)[] = [];

const realRO = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;

beforeEach(() => {
  vi.clearAllMocks();
  P.gates.clear();
  roInstances.length = 0;
  scrolled.length = 0;
  behaviors.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
    scrolled.push(this);
    behaviors.push(typeof arg === 'object' ? arg.behavior : undefined);
  };
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeRO;
  // canvas 2d 컨텍스트 스텁 — 렌더 경로가 canvas 를 실제로 append 하도록 (LRU · 배율 테스트와 동일).
  HTMLCanvasElement.prototype.getContext = (() => ({})) as unknown as HTMLCanvasElement['getContext'];
  useAppStore.setState({ pdfBytes: null, citationTarget: null, citationJumpNonce: 0, pdfViewerZoom: 1 });
});
afterEach(() => {
  cleanup();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = realRO;
  useAppStore.setState({ pdfViewerZoom: 1 });
});

const PAGE_OFFSET = 114; // 뷰어 위의 헤더 · 툴바 높이(실측) — 좌표가 문서 기준과 섞이면 드러난다.
const GAP = 12;

/**
 * happy-dom 에는 레이아웃이 없다 — 가짜 레이아웃을 깐다(PdfViewer-zoom.test 와 같은 규칙).
 * 그려진 슬롯의 높이는 style.height, 아직 안 그려진 슬롯은 placeholder 200 이다.
 * 그려지는 순간 pump 가 style.height 를 박으므로 **아래 슬롯들의 top 이 그만큼 밀린다.**
 */
function installFakeLayout(scroller: HTMLElement, viewportHeight: number) {
  const slotHeight = (el: HTMLElement) => Number.parseFloat(el.style.height || el.style.minHeight || '200');
  const slots = () => Array.from(scroller.querySelectorAll('[data-page-index]')) as HTMLElement[];
  const contentTop = (el: HTMLElement) => {
    let top = 0;
    for (const s of slots()) { if (s === el) break; top += slotHeight(s) + GAP; }
    return top;
  };
  let scrollTop = 0;
  for (const el of slots()) {
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => slotHeight(el) });
    el.getBoundingClientRect = () => ({
      top: PAGE_OFFSET + contentTop(el) - scrollTop,
      height: slotHeight(el),
      bottom: PAGE_OFFSET + contentTop(el) - scrollTop + slotHeight(el),
      left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
  }
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => viewportHeight });
  Object.defineProperty(scroller, 'scrollHeight', {
    configurable: true,
    get: () => slots().reduce((sum, s) => sum + slotHeight(s), 0) + GAP * (slots().length - 1),
  });
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v; } });
  scroller.getBoundingClientRect = () => ({
    top: PAGE_OFFSET, height: viewportHeight, bottom: PAGE_OFFSET + viewportHeight,
    left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}),
  }) as DOMRect;
}

/** 뷰어를 열고(문서 로드 완료 · 아직 한 쪽도 안 그려짐) 가짜 레이아웃을 깐다. */
async function openViewer(numPages: number, targetPage: number, viewportHeight = 400) {
  P.getDocument.mockReturnValue({ promise: Promise.resolve(P.makeDoc(numPages)), destroy: vi.fn(() => Promise.resolve()) });
  // 테스트마다 새 바이트 — 뷰어는 같은 참조의 문서를 모듈 수준에서 캐시한다.
  const bytes = new Uint8Array([1, 2, 3]);
  const utils = render(<PdfViewer pdfBytes={bytes} targetPage={targetPage} onClose={vi.fn()} />);
  const scroller = await waitFor(() => {
    const el = utils.container.querySelector('[data-testid="pdfviewer-scroll"]') as HTMLElement;
    expect(el.querySelectorAll('[data-page-index]').length).toBe(numPages);
    return el;
  });
  installFakeLayout(scroller, viewportHeight);
  const slots = Array.from(scroller.querySelectorAll('[data-page-index]')) as HTMLElement[];
  return { ...utils, scroller, slots, bytes };
}

/** n쪽을 그린다 — 렌더를 끝내고 canvas 가 슬롯에 붙을 때까지 기다린다. */
async function paint(slots: HTMLElement[], n: number) {
  P.gate(n).open();
  await waitFor(() => expect(slots[n - 1]!.querySelector('canvas')).toBeTruthy());
}

/**
 * 쪽 목록(슬롯들의 부모)의 크기가 바뀌었다고 알린다 — 실제 브라우저에서는 쪽이 그려져 슬롯이
 * 자라면 ResizeObserver 가 보낸다. 목록을 지켜보는 관측자가 없으면 아무 일도 일어나지 않는다.
 */
function notifyListResized(slots: HTMLElement[]) {
  const list = slots[0]!.parentElement!;
  for (const ro of [...roInstances]) {
    if (ro.elements.includes(list)) ro.cb([], ro as unknown as ResizeObserver);
  }
}

describe('PdfViewer 인용 점프 — 스크롤한 뒤 위쪽 쪽이 그려져도 대상 쪽에 선다', () => {
  it('대상(3쪽)으로 스크롤한 뒤 2쪽이 그려져 자라면 3쪽으로 다시 맞춘다', async () => {
    const { slots } = await openViewer(5, 3);

    // 렌더 순서: 1쪽(이미 큐 맨 앞) → 3쪽(인용 대상, 앞으로 끌어올림) → 2쪽 …
    await paint(slots, 1);
    await paint(slots, 3);
    await waitFor(() => expect(scrolled).toEqual([slots[2]]));

    // 결함의 창: 3쪽으로 스크롤을 걸었는데 2쪽은 아직 placeholder 다.
    expect(slots[1]!.querySelector('canvas')).toBeNull();

    // 2쪽이 그려진다 → 200px 이던 자리가 480px 이 되어 3쪽이 280px 아래로 밀린다.
    await paint(slots, 2);
    notifyListResized(slots);

    expect(scrolled).toEqual([slots[2], slots[2]]);
    // 첫 스크롤은 부드럽게, **바로잡는 스크롤은 즉시.** 바로잡을 때도 smooth 로 걸면 그때마다
    // 스크롤이 처음부터 다시 시작하는데, 먼 쪽으로 가는 동안에는 지나가는 쪽이 계속 그려지며 대상을
    // 밀어내므로 끝없이 다시 걸린다(실측: 24쪽 문서 · 20쪽 인용에서 17번 다시 걸려 5.2초).
    expect(behaviors).toEqual(['smooth', 'instant']);
  });

  // 다시 맞추는 것은 smooth 스크롤을 처음부터 다시 거는 일이다 — 대상의 위치가 그대로인데 걸면
  // 진행 중이던 스크롤이 쪽이 그려질 때마다 멈칫한다.
  it('대상보다 아래쪽 쪽이 그려지는 것으로는 다시 스크롤하지 않는다', async () => {
    const { slots } = await openViewer(5, 2);
    await paint(slots, 1);
    await paint(slots, 2);
    await waitFor(() => expect(scrolled).toEqual([slots[1]]));

    await paint(slots, 3); // 대상 아래 — 2쪽의 위치는 그대로다
    notifyListResized(slots);

    expect(scrolled).toEqual([slots[1]]);
  });

  // 문서 끝 근처: 대상의 자리는 그대로여도, 아래쪽 쪽이 아직 placeholder 라 스크롤이 거기까지
  // **닿지 못하는** 동안에는 대상이 뷰포트 맨 위보다 아래에 걸린다(위쪽 쪽의 끝이 함께 보인다).
  // 아래쪽 쪽이 그려져 문서가 길어지면 닿을 수 있게 되므로 그때 다시 맞춘다.
  it('문서 끝 근처에서 아래쪽 쪽이 자라 대상까지 스크롤할 수 있게 되면 다시 맞춘다', async () => {
    const { slots } = await openViewer(5, 4, 900);
    // 대상(4쪽)과 그 위쪽 쪽이 모두 그려진 뒤에 첫 스크롤이 걸리게 한다 — 남은 변수는 5쪽뿐이다.
    for (const n of [1, 4, 2, 3]) P.gate(n).open();
    await waitFor(() => expect(slots[2]!.querySelector('canvas')).toBeTruthy());
    await waitFor(() => expect(scrolled).toEqual([slots[3]]));
    // 4쪽의 자리 = 3×(480+12) = 1476. 문서 길이 = 4×480 + 200 + 4×12 = 2168 → 최대 스크롤 1268 < 1476.

    await paint(slots, 5); // 문서 길이 2448 → 최대 스크롤 1548 ≥ 1476
    notifyListResized(slots);

    expect(scrolled).toEqual([slots[3], slots[3]]);
  });
});

describe('PdfViewer 인용 점프 — 다시 맞추기를 그만두는 때', () => {
  /** 3쪽으로 한 번 스크롤했고 2쪽은 아직 안 그려진 상태(= 다시 맞출 일이 남은 상태)까지 간다. */
  async function jumpedWithPageAbovePending() {
    const utils = await openViewer(5, 3);
    await paint(utils.slots, 1);
    await paint(utils.slots, 3);
    await waitFor(() => expect(scrolled).toEqual([utils.slots[2]]));
    return utils;
  }

  // 사용자가 직접 움직였으면 그 뒤로는 사용자의 위치가 옳다 — 읽는 도중에 끌려가면 안 된다.
  it.each(['wheel', 'pointerdown', 'keydown', 'touchstart'])('사용자가 뷰어를 직접 조작하면(%s) 그 뒤로는 다시 맞추지 않는다', async (type) => {
    const { slots } = await jumpedWithPageAbovePending();

    slots[0]!.dispatchEvent(new Event(type, { bubbles: true })); // 슬롯에서 난 이벤트가 스크롤 영역까지 올라온다

    await paint(slots, 2);
    notifyListResized(slots);
    expect(scrolled).toEqual([slots[2]]);
  });

  // 배율 변경은 "보던 지점(뷰포트 중앙)을 지킨다" 는 자기 규칙이 있다(PdfViewer-zoom.test).
  // 점프 유지가 살아 있으면 배율을 바꿀 때마다 대상 쪽 맨 위로 끌어다 놓아 그 규칙과 싸운다.
  it('배율을 바꾸면 그 뒤로는 다시 맞추지 않는다', async () => {
    const { slots } = await jumpedWithPageAbovePending();

    act(() => { useAppStore.getState().setPdfViewerZoom(1.5); });
    // 재렌더가 반영될 때까지(1쪽 480 → 720) — 이때 3쪽의 위치도 함께 바뀐다.
    await waitFor(() => expect(slots[0]!.style.height || slots[0]!.style.minHeight).toBe('720px'));
    notifyListResized(slots);

    expect(scrolled).toEqual([slots[2]]);
  });

  it('다른 쪽으로 새로 점프하면 이전 대상으로는 더 이상 맞추지 않는다', async () => {
    const { slots, rerender, bytes } = await jumpedWithPageAbovePending();

    // 같은 문서(같은 바이트 참조)에서 대상 쪽만 바뀐다 — 참조가 바뀌면 문서 교체가 된다.
    rerender(<PdfViewer pdfBytes={bytes} targetPage={1} onClose={vi.fn()} />);
    await waitFor(() => expect(scrolled).toEqual([slots[2], slots[0]]));

    await paint(slots, 2); // 예전 대상(3쪽)은 밀리지만 지금 대상(1쪽)의 위치는 그대로다
    notifyListResized(slots);

    expect(scrolled).toEqual([slots[2], slots[0]]);
  });

  it('뷰어가 닫히면(언마운트) 쪽 목록을 더 이상 지켜보지 않는다', async () => {
    const { slots, unmount } = await jumpedWithPageAbovePending();
    const list = slots[0]!.parentElement!;
    expect(roInstances.some((ro) => ro.elements.includes(list))).toBe(true);

    unmount();

    expect(roInstances.some((ro) => ro.elements.includes(list))).toBe(false);
  });

  // QA36(변이 탐침): 위 두 테스트는 첫 점프가 **폴링 경로**(대상이 아직 안 그려짐)다. 이미 그려진 쪽으로 가는
  // **즉시 경로**의 정리(`return () => release?.()`)를 지워도 통과했다 — 지우면 이전 대상의 유지가 살아남아
  // 다른 쪽이 그려질 때 이전 대상으로 끌려가고, 뷰어를 닫은 뒤에도 쪽 목록을 계속 지켜본다.
  describe('이미 그려진 쪽으로 점프할 때(즉시 경로)도 같다', () => {
    it('다른 쪽으로 새로 점프하면 이전 대상으로는 더 이상 맞추지 않는다', async () => {
      const { slots, rerender, bytes } = await jumpedWithPageAbovePending();
      // 1쪽 · 3쪽은 이미 그려져 있다 — 아래 점프는 전부 즉시 경로다.
      rerender(<PdfViewer pdfBytes={bytes} targetPage={1} onClose={vi.fn()} />);
      await waitFor(() => expect(scrolled).toEqual([slots[2], slots[0]]));
      rerender(<PdfViewer pdfBytes={bytes} targetPage={3} onClose={vi.fn()} />);
      await waitFor(() => expect(scrolled).toEqual([slots[2], slots[0], slots[2]]));
      rerender(<PdfViewer pdfBytes={bytes} targetPage={1} onClose={vi.fn()} />);
      await waitFor(() => expect(scrolled).toEqual([slots[2], slots[0], slots[2], slots[0]]));

      await paint(slots, 2); // 예전 대상(3쪽)은 밀리지만 지금 대상(1쪽)의 위치는 그대로다
      notifyListResized(slots);

      expect(scrolled).toEqual([slots[2], slots[0], slots[2], slots[0]]);
    });

    it('뷰어가 닫히면(언마운트) 쪽 목록을 더 이상 지켜보지 않는다', async () => {
      const { slots, rerender, bytes, unmount } = await jumpedWithPageAbovePending();
      rerender(<PdfViewer pdfBytes={bytes} targetPage={1} onClose={vi.fn()} />);
      await waitFor(() => expect(scrolled).toEqual([slots[2], slots[0]]));
      const list = slots[0]!.parentElement!;
      expect(roInstances.some((ro) => ro.elements.includes(list))).toBe(true);

      unmount();

      expect(roInstances.some((ro) => ro.elements.includes(list))).toBe(false);
    });
  });
});

// 브라우저는 내용의 크기가 바뀌면 "보던 것이 제자리에 있도록" scrollTop 을 스스로 옮긴다(스크롤 앵커링).
// 대상 쪽 **자신이** 자랄 때 그 기준이 대상 아래쪽 쪽으로 잡히면 화면이 한 쪽 밀린다 — 대상의 위치는
// 그대로라 "닿을 자리" 는 바뀌지 않으므로 다시 맞추기도 걸리지 않는다. 실측: 2쪽으로 점프한 뒤 창 폭을
// 줄이면(모든 쪽이 placeholder 로 돌아갔다가 다시 그려진다) 4회 중 4회, 3쪽 맨 위에 섰다.
// 그래서 유지하는 동안에는 위치를 뷰어만 정한다.
describe('PdfViewer 인용 점프 — 유지하는 동안 브라우저가 스크롤을 스스로 옮기지 못하게 한다', () => {
  async function jumped() {
    const utils = await openViewer(5, 3);
    await paint(utils.slots, 1);
    await paint(utils.slots, 3);
    await waitFor(() => expect(scrolled).toEqual([utils.slots[2]]));
    return utils;
  }

  it('대상 쪽에 맞추는 동안에는 스크롤 영역의 스크롤 앵커링을 끈다', async () => {
    const { scroller } = await jumped();

    expect(scroller.style.overflowAnchor).toBe('none');
  });

  it('사용자가 뷰어를 직접 움직이면 스크롤 앵커링을 되돌린다 — 읽는 동안에는 브라우저가 화면을 지켜야 한다', async () => {
    const { scroller, slots } = await jumped();

    slots[0]!.dispatchEvent(new Event('wheel', { bubbles: true }));

    expect(scroller.style.overflowAnchor).toBe('');
  });
});
