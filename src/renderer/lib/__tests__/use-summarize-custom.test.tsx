// @vitest-environment happy-dom

// QA11 A축(테스트갭): 커스텀 요약 템플릿의 **실행 오케스트레이션** 회귀 안전망.
//
// v0.31.21~22 가 도입한 summarizeCustom / summarizeCustomChunked 는 buildPrompt(main),
// IPC 검증, 셀렉터 필터, 설정 CRUD 에만 테스트가 있었고, 런타임 동작 — 전략 분기, 단일패스
// 절단 고지, 청크+통합 파이프라인, 삭제된 템플릿(고아 선택자) 조기 종료 — 은 실 Ollama 수동
// 검증에만 의존했다. AiClient 만 목 격리(기존 use-summarize-hook.test 와 동일 철학)하고
// customPrompt(4번째 인자)를 캡처해 프롬프트 관통을 검증한다.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const M = vi.hoisted(() => ({
  available: true,
  tokens: ['결', '과'] as string[],
  calls: [] as { text: string; type: string; customPrompt?: string }[],
}));

vi.mock('../ai-client', () => ({
  AiClient: class {
    constructor(_settings: unknown) { /* noop */ }
    async isAvailable() { return M.available; }
    prepareSummarize() { return 'req-1'; }
    async *summarize(text: string, type: string, _requestId?: string, customPrompt?: string): AsyncGenerator<string> {
      M.calls.push({ text, type, customPrompt });
      for (const tk of M.tokens) yield tk;
    }
    async analyzeImage(): Promise<string | null> { return null; }
  },
}));

vi.stubGlobal('window', Object.assign(window, {
  electronAPI: { ai: { abort: vi.fn(() => Promise.resolve()), analyzeImage: vi.fn() } },
}));
vi.stubGlobal('crypto', { randomUUID: () => 'uuid-fixed' });

import { useSummarize, labelParagraphsWithPages } from '../use-summarize';
import { useAppStore } from '../store';
import { DEFAULT_SETTINGS } from '../../types';
import type { PdfDocument, SummaryTemplate } from '../../types';

const TPL: SummaryTemplate = { id: 't1', name: '액션아이템', prompt: '실행 항목만 뽑아줘' };

function makeDoc(over: Partial<PdfDocument> = {}): PdfDocument {
  return {
    id: 'doc-1', fileName: 'a.pdf', filePath: '/d/a.pdf', pageCount: 1,
    extractedText: '본문 텍스트입니다.', pageTexts: ['본문 텍스트입니다.'],
    chapters: [], images: [], createdAt: new Date('2026-07-10T00:00:00Z'),
    ...over,
  };
}

/** templates + summaryType 을 커스텀으로 세팅. */
function useTemplate(tpl: SummaryTemplate, doc = makeDoc()) {
  useAppStore.setState({
    settings: { ...DEFAULT_SETTINGS, provider: 'ollama', enableImageAnalysis: false, customSummaryTemplates: [tpl] },
    document: doc,
    summaryType: `custom:${tpl.id}`,
  });
}

async function runSummarize() {
  const { result } = renderHook(() => useSummarize());
  await act(async () => { await result.current.handleSummarize(); });
  return result;
}

beforeEach(() => {
  M.available = true;
  M.tokens = ['결', '과'];
  M.calls = [];
  useAppStore.setState({
    settings: { ...DEFAULT_SETTINGS, provider: 'ollama', enableImageAnalysis: false },
    document: makeDoc(), summaryType: 'full', isGenerating: false, isQaGenerating: false,
    summaryStream: '', summary: null, error: null, enrichedPageTexts: null,
    currentRequestId: null, notice: null,
  });
});
afterEach(() => {
  useAppStore.setState({ isGenerating: false });
});

describe('커스텀 템플릿 — 전략 분기', () => {
  it('전략 미지정 → 단일 패스 1회 호출, type=custom + 사용자 프롬프트 관통', async () => {
    useTemplate(TPL);
    await runSummarize();

    expect(M.calls).toHaveLength(1);
    expect(M.calls[0]!.type).toBe('custom');
    expect(M.calls[0]!.customPrompt).toBe('실행 항목만 뽑아줘');
    expect(useAppStore.getState().summaryStream).toBe('결과');
  });

  it("전략 'single' 명시 → 단일 패스 (chunked 아님)", async () => {
    useTemplate({ ...TPL, strategy: 'single' });
    await runSummarize();
    expect(M.calls).toHaveLength(1);
  });

  it('단일 패스는 페이지 라벨([p.N])이 붙은 텍스트를 보낸다 (인용 유지)', async () => {
    useTemplate(TPL, makeDoc({ pageTexts: ['첫 페이지 내용', '둘째 페이지 내용'], pageCount: 2 }));
    await runSummarize();
    expect(M.calls[0]!.text).toContain('[p.1]');
    expect(M.calls[0]!.text).toContain('[p.2]');
  });
});

describe('커스텀 템플릿 — 단일 패스 절단 고지', () => {
  it('예산(16000자) 초과 → 앞부분 절단 + 절단 고지 notice', async () => {
    const long = '가'.repeat(20000);
    useTemplate(TPL, makeDoc({ pageTexts: [long], extractedText: long }));
    await runSummarize();

    expect(M.calls).toHaveLength(1);
    const sent = M.calls[0]!.text;
    expect(sent.endsWith('\n\n[...]')).toBe(true);
    expect(sent.length).toBe(16000 + '\n\n[...]'.length);
    expect(useAppStore.getState().notice?.message).toContain('앞부분만');
  });

  /**
   * QA32(C): notice 는 **1회성**이라 세션에 남지 않는다. 그래서 재오픈하면 앞부분만 보고 쓴
   * 산출물이 "이 문서의 커스텀 요약" 으로만 보였다. 같은 파일의 기존 규약(partialMarker /
   * outputLimitMarker)은 이미 "저장본만 봐도 미완성임을 알 수 있어야 한다" 를 근거로 본문
   * 말미에 대괄호 한 줄을 넣는데, **입력 절단만 그 규약 밖**이었다.
   */
  it('예산 초과 산출물에는 절단 표식이 본문에 남는다 (notice 는 세션에 안 남는다)', async () => {
    const long = '가'.repeat(20000);
    useTemplate(TPL, makeDoc({ pageTexts: [long], extractedText: long }));
    await runSummarize();

    const content = useAppStore.getState().summary?.content ?? '';
    expect(content, '표식 없이 정식 커스텀 요약으로 저장된다').toContain('앞부분만 읽고 작성한 요약');
  });

  it('예산 안이면 표식이 붙지 않는다 (짝 — 늘 붙으면 위가 공허하다)', async () => {
    useTemplate(TPL, makeDoc({ pageTexts: ['짧은 본문'], extractedText: '짧은 본문' }));
    await runSummarize();

    const content = useAppStore.getState().summary?.content ?? '';
    expect(content).not.toContain('앞부분만 읽고 작성한 요약');
  });

  // QA28(A-Important): 절단 오프셋이 `[p.N]` 라벨 한가운데 떨어지면 `[p.12` 같은 반쪽 인용이
  // 모델 입력 끝에 남고, 모델이 `[p.12]` 로 완성해 정상처럼 보이는 오답 인용이 된다 — QA27 이
  // 통합 요약에만 넣은 stripTrailingPartialCitation 의 형제 경로.
  it('절단 지점이 [p.N] 라벨 안에 떨어져도 프롬프트 끝에 반쪽 인용이 남지 않는다', async () => {
    // 절단점(16000)이 라벨 내부에 오도록 첫 페이지 길이를 조정해 전제 조건을 **확인**한다
    // (전제가 성립하지 않으면 테스트가 공허해지므로 실패시킨다).
    let pageTexts: string[] | null = null;
    for (let pad = 0; pad < 60 && !pageTexts; pad++) {
      const candidate = ['가'.repeat(50 + pad), ...Array.from({ length: 400 }, () => '나'.repeat(40))];
      if (/\[p\.\d+$/.test(labelParagraphsWithPages(candidate).slice(0, 16000))) pageTexts = candidate;
    }
    expect(pageTexts, '절단점이 라벨 안에 오는 입력을 만들지 못했다').not.toBeNull();
    useTemplate(TPL, makeDoc({ pageTexts: pageTexts!, extractedText: pageTexts!.join('\n\n'), pageCount: pageTexts!.length }));
    await runSummarize();

    expect(M.calls).toHaveLength(1);
    const sent = M.calls[0]!.text;
    expect(sent.endsWith('\n\n[...]')).toBe(true);
    const body = sent.slice(0, -'\n\n[...]'.length);
    expect(body).not.toMatch(/\[[^\]\n]*$/);
    expect(body.length).toBeLessThan(16000);
    expect(useAppStore.getState().notice?.message).toContain('앞부분만');
  });

  it('예산 이내 → 절단하지 않고 고지도 없음', async () => {
    useTemplate(TPL, makeDoc({ pageTexts: ['짧은 본문'], extractedText: '짧은 본문' }));
    await runSummarize();
    expect(M.calls[0]!.text).not.toContain('[...]');
    expect(useAppStore.getState().notice).toBeNull();
  });
});

describe('커스텀 템플릿 — 청크+통합 전략', () => {
  it('다중 청크 → 청크별 호출 + 통합 호출, 모든 호출에 동일 프롬프트 관통', async () => {
    const tpl = { ...TPL, strategy: 'chunked' as const };
    // maxChunkSize 는 **토큰** 단위이고 chunkText 가 maxChars = max(100, size * charsPerToken)
    // 로 환산한다(한국어 ≈1.5자/토큰). 100토큰 → 150자 상한, 본문 4문단×200자 → 다중 청크.
    const body = Array.from({ length: 4 }, (_, i) => `${i}번 문단 ` + '내용입니다. '.repeat(30)).join('\n\n');
    useAppStore.setState({
      settings: {
        ...DEFAULT_SETTINGS, provider: 'ollama', enableImageAnalysis: false,
        customSummaryTemplates: [tpl], maxChunkSize: 100,
      },
      document: makeDoc({ pageTexts: [body], extractedText: body }),
      summaryType: `custom:${tpl.id}`,
    });

    await runSummarize();

    // 청크 N개(≥2) + 통합 1회 — 통합은 청크가 2개 이상일 때만 발화
    expect(M.calls.length).toBeGreaterThanOrEqual(3);
    expect(M.calls.every((c) => c.type === 'custom')).toBe(true);
    expect(M.calls.every((c) => c.customPrompt === '실행 항목만 뽑아줘')).toBe(true);
  });

  // 전체 요약(use-summarize-hook.test)과 같은 결함의 형제 경로 — 통합 예산 계산이 두 곳에 있다.
  it('통합 호출의 입력은 추정 토큰이 청크 설정의 1.5배를 넘지 않는다', async () => {
    const { estimateTokens } = await import('../../../shared/ollama-context');
    const tpl = { ...TPL, strategy: 'chunked' as const };
    const para = '문단 내용이 길게 이어집니다. '.repeat(40);
    M.tokens = ['- 2025-10-01 발송 12,840건, 성공 12,511건(97.44%) [p.1]\n'.repeat(60)];
    useAppStore.setState({
      settings: {
        ...DEFAULT_SETTINGS, provider: 'ollama', enableImageAnalysis: false,
        customSummaryTemplates: [tpl], maxChunkSize: 1000,
      },
      document: makeDoc({
        pageCount: 4,
        pageTexts: Array.from({ length: 4 }, () => `${para}\n\n${para}`),
        extractedText: para,
      }),
      summaryType: `custom:${tpl.id}`,
    });

    await runSummarize();

    expect(M.calls.length, '청크 요약 여러 번 + 통합 1번').toBeGreaterThan(2);
    const integration = M.calls[M.calls.length - 1]!;
    // 생략 표식·말줄임표까지 넣고도 상한 안이다.
    expect(estimateTokens(integration.text)).toBeLessThanOrEqual(1000 * 1.5);
  });

  it('통합 호출의 입력: 청크 요약의 밀도가 고르지 않아도 상한을 넘지 않는다', async () => {
    const { estimateTokens } = await import('../../../shared/ollama-context');
    const tpl = { ...TPL, strategy: 'chunked' as const };
    const para = '문단 내용이 길게 이어집니다. '.repeat(40);
    // 첫 청크의 요약은 길고 성기게, 나머지는 짧고 빽빽하게 — 호출마다 다른 출력을 낸다.
    const sparse = 'The scheduler picks the next process to run based on its priority. '.repeat(150);
    const dense = '- 2025-10-01 12,840 97.44% [p.1]\n'.repeat(30);
    M.tokens = {
      * [Symbol.iterator]() { yield M.calls.length === 1 ? sparse : dense; },
    } as unknown as string[];
    useAppStore.setState({
      settings: {
        ...DEFAULT_SETTINGS, provider: 'ollama', enableImageAnalysis: false,
        customSummaryTemplates: [tpl], maxChunkSize: 1000,
      },
      document: makeDoc({
        pageCount: 4,
        pageTexts: Array.from({ length: 4 }, () => `${para}\n\n${para}`),
        extractedText: para,
      }),
      summaryType: `custom:${tpl.id}`,
    });

    await runSummarize();

    expect(M.calls.length, '청크 요약 여러 번 + 통합 1번').toBeGreaterThan(2);
    const integration = M.calls[M.calls.length - 1]!;
    expect(integration.text, '전제: 성긴 요약과 빽빽한 요약이 함께 들어 있다').toContain('scheduler');
    expect(integration.text).toContain('12,840');
    expect(estimateTokens(integration.text)).toBeLessThanOrEqual(1000 * 1.5);
  });

  it('단일 청크 → 통합 단계 생략 (1회 호출)', async () => {
    const tpl = { ...TPL, strategy: 'chunked' as const };
    useTemplate(tpl, makeDoc({ pageTexts: ['짧다'], extractedText: '짧다' }));
    await runSummarize();
    expect(M.calls).toHaveLength(1);
  });
});

describe('커스텀 템플릿 — 고아 선택자 / 빈 문서', () => {
  it('선택된 템플릿이 삭제됨 → 안내 후 조기 종료 (AI 호출 0, 토큰 소각 없음)', async () => {
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS, provider: 'ollama', enableImageAnalysis: false, customSummaryTemplates: [] },
      document: makeDoc(),
      summaryType: 'custom:deleted-id',
    });

    await runSummarize();

    expect(M.calls).toHaveLength(0);
    expect(useAppStore.getState().notice?.message).toContain('찾을 수 없습니다');
    expect(useAppStore.getState().isGenerating).toBe(false);
  });

  it('본문이 공백뿐 → PDF_NO_TEXT 에러, AI 호출 0', async () => {
    useTemplate(TPL, makeDoc({ pageTexts: ['   '], extractedText: '   ' }));
    await runSummarize();

    expect(M.calls).toHaveLength(0);
    expect(useAppStore.getState().error?.code).toBe('PDF_NO_TEXT');
    expect(useAppStore.getState().isGenerating).toBe(false);
  });
});
