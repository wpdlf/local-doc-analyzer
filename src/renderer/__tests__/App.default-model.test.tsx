// @vitest-environment happy-dom

/**
 * 기본 모델 교체(gemma3 → gemma4:e2b)의 **기동 배선**.
 *
 * 규칙 자체는 `types/__tests__/default-models.test.ts` 가 순수 함수로 지킨다. 여기서는 App 이 기동할 때
 * 그 규칙이 실제로 적용되는지를 본다 — 종전 모델이 깔린 기기에서 (1) 새 기본 모델을 백그라운드로 받지 않고
 * (2) 설정의 모델이 쓰던 모델로 고정되어 저장되는지. 둘 중 하나라도 빠지면 기존 사용자는 업데이트 직후
 * 4.6GB 를 받거나, 받는 동안 요약이 "모델 없음" 으로 실패한다.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup, waitFor } from '@testing-library/react';

vi.mock('../components/PdfUploader', () => ({ PdfUploader: () => null }));
vi.mock('../components/RecentDocuments', () => ({ RecentDocuments: () => null }));
vi.mock('../components/GlobalSearch', () => ({ GlobalSearch: () => null }));
vi.mock('../components/CollectionsList', () => ({ CollectionsList: () => null }));
vi.mock('../components/TabBar', () => ({ TabBar: () => null }));
vi.mock('../components/SummaryViewer', () => ({ SummaryViewer: () => null }));
vi.mock('../components/SummaryTypeSelector', () => ({ SummaryTypeSelector: () => null }));
vi.mock('../components/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('../components/SettingsPanel', () => ({ SettingsPanel: () => null }));
vi.mock('../components/OllamaSetupWizard', () => ({ OllamaSetupWizard: () => null }));
vi.mock('../lib/use-summarize', () => ({
  useSummarize: () => ({ handleSummarize: vi.fn(), handleAbort: vi.fn() }),
}));
vi.mock('../lib/use-qa', () => ({ useRagBuilder: () => undefined }));
vi.mock('../lib/use-session', () => ({ useSessionPersistence: () => undefined }));
vi.mock('../lib/safe-markdown', () => ({ prefetchMarkdownRenderer: vi.fn() }));
vi.mock('../lib/document-open', () => ({ openDocumentData: vi.fn(), cancelDocumentParse: vi.fn() }));
vi.mock('../assets/logo.png', () => ({ default: 'logo.png' }));

type Status = { installed: boolean; running: boolean; models: string[] };
const ollama = {
  getStatus: vi.fn<() => Promise<Status>>(),
  pullModel: vi.fn<(model: string) => Promise<{ success: boolean }>>(),
};
const settingsApi = {
  get: vi.fn<() => Promise<Record<string, unknown>>>(),
  set: vi.fn<(s: Record<string, unknown>) => Promise<void>>(),
};

vi.stubGlobal('window', Object.assign(window, {
  electronAPI: {
    update: { onStatus: () => () => {}, getState: () => Promise.resolve(null), download: vi.fn(), install: vi.fn() },
    ollama,
    settings: settingsApi,
    file: { openPdf: vi.fn() },
    onFileDropped: () => () => {},
    getPathForFile: () => '',
  },
}));

import App from '../App';
import { useAppStore } from '../lib/store';
import { DEFAULT_SETTINGS } from '../types';
import { t } from '../lib/i18n';

/** 기동을 끝까지 흘려보낸다 — init 의 await 들과 설정 저장 디바운스(300ms). */
async function boot(models: string[], saved: Record<string, unknown> = {}) {
  ollama.getStatus.mockResolvedValue({ installed: true, running: true, models });
  settingsApi.get.mockResolvedValue(saved);
  await act(async () => { render(<App />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
}

const pulled = (): string[] => ollama.pullModel.mock.calls.map((c) => c[0]);
const savedModels = (): unknown[] => settingsApi.set.mock.calls.map((c) => c[0].model);

beforeEach(() => {
  ollama.getStatus.mockReset();
  ollama.pullModel.mockReset().mockResolvedValue({ success: true });
  settingsApi.get.mockReset();
  settingsApi.set.mockReset().mockResolvedValue(undefined);
  useAppStore.setState({
    settings: { ...DEFAULT_SETTINGS }, settingsLoadFailed: false, document: null, error: null, notice: null, view: 'main',
    ollamaStatus: { installed: false, running: false, models: [] },
  });
});

afterEach(() => {
  cleanup();
});

describe('기동 시 기본 모델 — 기존 설치는 쓰던 모델을 그대로 쓴다', () => {
  it('종전 모델이 깔린 기기: 새 기본 모델을 받지 않고, 설정을 종전 모델로 고정해 저장한다', async () => {
    await boot(['gemma3:latest', 'nomic-embed-text:latest']);
    expect(pulled()).toEqual([]);
    expect(useAppStore.getState().settings.model).toBe('gemma3');
    await waitFor(() => expect(savedModels()).toEqual(['gemma3']));
    expect(useAppStore.getState().error).toBeNull();
  });

  it('종전 모델은 있는데 임베딩 모델이 없으면 임베딩 모델만 받는다', async () => {
    await boot(['gemma3:latest']);
    expect(pulled()).toEqual(['nomic-embed-text']);
    expect(useAppStore.getState().settings.model).toBe('gemma3');
  });

  it('새 기본 모델이 깔린 기기: 아무것도 받지 않고 설정도 건드리지 않는다', async () => {
    await boot(['gemma4:e2b', 'gemma3:latest', 'nomic-embed-text:latest']);
    expect(pulled()).toEqual([]);
    expect(useAppStore.getState().settings.model).toBe('gemma4:e2b');
    expect(settingsApi.set).not.toHaveBeenCalled();
  });

  it('사용자가 고른 모델은 그대로 둔다 — 종전 모델이 깔려 있어도', async () => {
    await boot(['gemma3:latest', 'exaone3.5:latest', 'nomic-embed-text:latest'], { model: 'exaone3.5' });
    expect(pulled()).toEqual([]);
    expect(useAppStore.getState().settings.model).toBe('exaone3.5');
    expect(settingsApi.set).not.toHaveBeenCalled();
  });

  it('종전 모델이 없는 기기(다른 모델만 있음): 새 기본 모델을 받는다', async () => {
    await boot(['gemma3n:e4b', 'nomic-embed-text:latest']);
    expect(pulled()).toEqual(['gemma4:e2b']);
    expect(useAppStore.getState().settings.model).toBe('gemma4:e2b');
    expect(settingsApi.set).not.toHaveBeenCalled();
  });

  // settings.json 에 model 이 없는 경우로 본다(스토어의 모델 = 기본값). 클라우드 모델이 저장돼 있으면
  // legacyModelToKeep 이 먼저 null 을 내어 프로바이더 가드를 지나가지 않는다 — 가드를 지워도 통과하던 입력이다.
  it('클라우드 프로바이더를 쓰는 사용자의 설정은 건드리지 않는다', async () => {
    await boot(['gemma3:latest', 'nomic-embed-text:latest'], { provider: 'claude' });
    expect(useAppStore.getState().settings.provider).toBe('claude');
    expect(useAppStore.getState().settings.model).toBe(DEFAULT_SETTINGS.model);
    expect(settingsApi.set).not.toHaveBeenCalled();
  });

  // QA36: main 의 pullFailed 문구는 "모델 다운로드 실패: {detail}" 로 혼자 서는 문구다. 여기 배너 문구가 이미
  // 같은 접두를 다는데 그것을 통째로 넣어 "모델 다운로드 실패: … — 모델 다운로드 실패: …" 가 기동마다 5초 떴다.
  it('기본 모델 받기가 실패하면 "모델 다운로드 실패" 를 한 번만 적는다', async () => {
    const detail = 'pull model manifest: file does not exist (exit code: 1)';
    ollama.pullModel.mockResolvedValue({
      success: false, error: `모델 다운로드 실패: ${detail}`, errorKey: 'pullFailed', errorParams: { detail },
    } as { success: boolean });
    await boot(['gemma3n:e4b', 'nomic-embed-text:latest']);
    expect(pulled()).toEqual(['gemma4:e2b']);
    const prefix = t('mainerr.pullFailed', { detail: '' }).trim();
    const text = document.body.textContent ?? '';
    expect(text).toContain(t('app.modelDownloadFail', { model: 'gemma4:e2b', error: detail }));
    expect(text.split(prefix).length - 1).toBe(1);
  });

  // QA36: 설치 마법사는 모델이 하나도 없을 때만 뜬다. 설정의 모델(저장된 'gemma3')을 지웠지만 다른 모델은
  // 남은 기기는 마법사를 건너뛰어, 첫 요약이 "모델 'gemma3' 미설치" 로 실패했다(마법사 쪽만 고쳐져 있었다).
  it('설정의 모델이 지워졌고 새 기본 모델이 깔려 있으면 그것으로 바꿔 저장하고 알린다', async () => {
    await boot(['gemma4:e2b', 'nomic-embed-text:latest'], { model: 'gemma3' });
    expect(pulled()).toEqual([]);
    expect(useAppStore.getState().settings.model).toBe('gemma4:e2b');
    await waitFor(() => expect(savedModels()).toEqual(['gemma4:e2b']));
    expect(useAppStore.getState().notice?.message).toBe(t('setup.modelSwitched', { from: 'gemma3', to: 'gemma4:e2b' }));
  });

  it('기본 모델을 백그라운드로 받은 뒤에도 깔리지 않은 설정 모델을 받은 모델로 바꾼다', async () => {
    const before = ['gemma3n:e4b', 'nomic-embed-text:latest'];
    ollama.getStatus
      .mockResolvedValueOnce({ installed: true, running: true, models: before })
      .mockResolvedValue({ installed: true, running: true, models: [...before, 'gemma4:e2b'] });
    settingsApi.get.mockResolvedValue({ model: 'qwen3.5:4b' });
    await act(async () => { render(<App />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(pulled()).toEqual(['gemma4:e2b']);
    expect(useAppStore.getState().settings.model).toBe('gemma4:e2b');
    await waitFor(() => expect(savedModels()).toEqual(['gemma4:e2b']));
    expect(useAppStore.getState().notice?.message).toBe(t('setup.modelSwitched', { from: 'qwen3.5:4b', to: 'gemma4:e2b' }));
  });

  it('설정을 읽지 못한 기동에서는 고정하지 않는다 — 스토어의 기본값은 사용자의 설정이 아니다', async () => {
    ollama.getStatus.mockResolvedValue({ installed: true, running: true, models: ['gemma3:latest', 'nomic-embed-text:latest'] });
    settingsApi.get.mockRejectedValue(new Error('EBUSY'));
    await act(async () => { render(<App />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(useAppStore.getState().settingsLoadFailed).toBe(true);
    expect(settingsApi.set).not.toHaveBeenCalled();
    // 저장 봉인 배너(SETTINGS_LOAD_FAIL)를 기동이 스스로 띄우지 않는다
    expect(useAppStore.getState().error).toBeNull();
  });
});
