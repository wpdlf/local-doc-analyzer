// @vitest-environment happy-dom

// 첫 설치 경량화: exaone3.5(약 4.8GB)를 필수 설치에서 선택 설치로 분리한 변경의 회귀 가드.
// 핵심 계약 — (1) 기본 상태에서 설치 목록에 exaone3.5 가 없다, (2) 체크박스 선택 시에만
// pull 대상에 포함된다, (3) INITIAL_INSTALL_MODELS 에 exaone3.5 가 다시 들어가면
// App.tsx ensureDefaultModels 가 매 실행 재다운로드하므로 상수 drift 를 차단한다.
//
// 환경 격리: CitationButton.test.tsx 와 동일하게 본 파일만 happy-dom pragma 로 실행.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const ollamaMock = {
  getStatus: vi.fn(),
  install: vi.fn(),
  start: vi.fn(),
  listModels: vi.fn(),
  pullModel: vi.fn(),
  cancelPull: vi.fn(() => Promise.resolve({ success: true })),
};

// store.ts 는 module init 시 localStorage / window.electronAPI 를 참조한다.
vi.stubGlobal('window', Object.assign(window, {
  electronAPI: {
    settings: { set: vi.fn(() => Promise.resolve()), get: vi.fn(() => Promise.resolve({})) },
    ai: { embed: vi.fn(), abort: vi.fn(() => Promise.resolve()) },
    ollama: ollamaMock,
    onSetupProgress: vi.fn(() => () => {}),
    openExternal: vi.fn(),
  },
}));

import { OllamaSetupWizard } from '../OllamaSetupWizard';
import { t } from '../../lib/i18n';
import { useAppStore } from '../../lib/store';
import {
  DEFAULT_SETTINGS,
  DEFAULT_OLLAMA_MODEL,
  INITIAL_INSTALL_MODELS,
  OPTIONAL_KOREAN_MODEL,
  KOREAN_RECOMMENDED_MODELS,
} from '../../types';

describe('설치 모델 상수 drift 가드', () => {
  it('INITIAL_INSTALL_MODELS 는 선택 설치 모델(exaone3.5)을 포함하지 않는다', () => {
    // 여기 다시 추가되면 ensureDefaultModels 가 사용자의 미설치 선택을 무시하고
    // 백그라운드에서 4.8GB 를 재다운로드하게 된다.
    expect(INITIAL_INSTALL_MODELS as readonly string[]).not.toContain(OPTIONAL_KOREAN_MODEL);
  });

  it('필수 모델은 범용 요약(기본 모델 gemma4:e2b) + RAG 임베딩(nomic-embed-text)', () => {
    expect(INITIAL_INSTALL_MODELS as readonly string[]).toContain('gemma4:e2b');
    expect(INITIAL_INSTALL_MODELS as readonly string[]).toContain('nomic-embed-text');
  });

  it('선택 설치 모델은 추천 모델 목록에 남아 설정 → 모델 관리에서 추가 가능하다', () => {
    expect(KOREAN_RECOMMENDED_MODELS).toContain(OPTIONAL_KOREAN_MODEL);
  });
});

describe('OllamaSetupWizard 선택 설치', () => {
  const koreanItemLabel = () => t('setup.downloadKorean', { model: OPTIONAL_KOREAN_MODEL });

  beforeEach(() => {
    // QA22 백로그 후속(셔플 실측): 이 beforeEach 는 매번 `mockResolvedValueOnce([])` 를 하나씩
    // **큐에 더 쌓기만** 했다(mockClear 는 호출기록만 지우고 once 큐는 남는다). 앞 테스트가 그 once
    // 를 다 소비하지 않으면 다음 테스트의 **pull 후 최종 검증** listModels 가 남은 [] 를 받아
    // "설치된 모델이 없습니다" 로 오실패한다 — 선언 순서에서만 우연히 균형이 맞아 그린이었다.
    // 매 테스트에서 목을 완전 초기화하고 기본값을 다시 세운다(키를 열거하지 않으므로 목이 늘어도 안전).
    for (const m of Object.values(ollamaMock)) m.mockReset();
    ollamaMock.cancelPull.mockResolvedValue({ success: true });
    ollamaMock.getStatus.mockResolvedValue({ installed: true, running: true, models: [DEFAULT_OLLAMA_MODEL] });
    ollamaMock.install.mockResolvedValue({ success: true });
    ollamaMock.start.mockResolvedValue(undefined);
    // 첫 호출(설치 전 검사)은 빈 목록, 이후(pull 후 최종 검증)는 설치 완료 목록
    ollamaMock.listModels
      .mockResolvedValue([DEFAULT_OLLAMA_MODEL, 'nomic-embed-text', OPTIONAL_KOREAN_MODEL])
      .mockResolvedValueOnce([]);
    ollamaMock.pullModel.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    cleanup();
    // 언어 토글/취소 테스트가 store 싱글톤(언어·view)을 바꾸므로 매 테스트 후 복원
    useAppStore.setState((s) => ({
      settings: { ...s.settings, uiLanguage: 'ko' as const, model: DEFAULT_SETTINGS.model },
      view: 'main' as const,
    }));
  });

  it('welcome 우상단 토글로 영어 전환 — 문구 즉시 영어로, 다시 한국어 복귀', async () => {
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText('English'));
    expect(useAppStore.getState().settings.uiLanguage).toBe('en');
    // useT() 가 store 구독이므로 재렌더 즉시 영어 문구 노출
    expect(screen.getByText(t('setup.start'))).toBeTruthy();
    expect(t('setup.start')).toBe('Start setup');

    await user.click(screen.getByText('한국어'));
    expect(useAppStore.getState().settings.uiLanguage).toBe('ko');
    expect(t('setup.start')).toBe('설정 시작');
  });

  it('welcome 목록에 exaone3.5 가 기본 제외되고, 체크하면 나타난다', async () => {
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    expect(screen.queryByText(koreanItemLabel())).toBeNull();
    // 안내 문구(한국어 자료 권장 + 나중에 추가 가능)가 체크박스와 함께 노출된다
    expect(screen.getByText(t('setup.koreanOptionDesc'))).toBeTruthy();

    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByText(koreanItemLabel())).toBeTruthy();

    await user.click(screen.getByRole('checkbox'));
    expect(screen.queryByText(koreanItemLabel())).toBeNull();
  });

  it('a11y M3: welcome 항목이 sr-only 상태 텍스트 노출 + 아이콘 aria-hidden', () => {
    const { container } = render(<OllamaSetupWizard />);
    // 단계 상태(대기 중)가 emoji 가 아니라 접근 가능한 텍스트로 노출된다
    expect(screen.getAllByText(`— ${t('setup.statusPending')}`).length).toBeGreaterThan(0);
    // 장식 emoji 아이콘은 SR 에서 숨김
    expect(container.querySelector('span[aria-hidden="true"]')).toBeTruthy();
  });

  it('체크 해제 상태로 시작하면 필수 모델만 pull 한다', async () => {
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() =>
      expect(ollamaMock.pullModel).toHaveBeenCalledTimes(INITIAL_INSTALL_MODELS.length),
    );
    for (const model of INITIAL_INSTALL_MODELS) {
      expect(ollamaMock.pullModel).toHaveBeenCalledWith(model);
    }
    expect(ollamaMock.pullModel).not.toHaveBeenCalledWith(OPTIONAL_KOREAN_MODEL);
  });

  it('체크하면 exaone3.5 도 함께 pull 한다', async () => {
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() =>
      expect(ollamaMock.pullModel).toHaveBeenCalledTimes(INITIAL_INSTALL_MODELS.length + 1),
    );
    expect(ollamaMock.pullModel).toHaveBeenCalledWith(OPTIONAL_KOREAN_MODEL);
  });

  it('이미 설치된 모델은 선택돼 있어도 pull 을 건너뛴다 (콜론 경계 매칭)', async () => {
    // 사용자가 exaone3.5:2.4b 같은 작은 태그를 수동 설치한 경우 재다운로드하지 않는다
    // (beforeEach 의 mockResolvedValueOnce([]) 큐를 비우기 위해 reset 후 재설정)
    ollamaMock.listModels.mockReset();
    ollamaMock.listModels.mockResolvedValue(['gemma4:e2b', 'exaone3.5:2.4b']);
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() => expect(ollamaMock.pullModel).toHaveBeenCalledTimes(1));
    expect(ollamaMock.pullModel).toHaveBeenCalledWith('nomic-embed-text');
  });

  it('R43 F1: gemma3n 만 설치된 경우 종전 기본 모델(gemma3)로 오인하지 않고 기본 모델을 pull 한다', async () => {
    ollamaMock.listModels.mockReset();
    ollamaMock.listModels.mockResolvedValue(['gemma3n:e4b']);
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() => expect(ollamaMock.pullModel).toHaveBeenCalledWith('gemma4:e2b'));
  });

  it('태그가 다른 gemma4(latest=e4b)는 기본 모델이 아니다 — 기본 모델을 pull 한다', async () => {
    ollamaMock.listModels.mockReset();
    ollamaMock.listModels.mockResolvedValue(['gemma4:latest', 'nomic-embed-text:latest']);
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() => expect(screen.getByText(t('setup.done'))).toBeTruthy());
    expect(ollamaMock.pullModel.mock.calls.map((c) => c[0])).toEqual(['gemma4:e2b']);
  });

  // 기본 모델을 gemma3 → gemma4:e2b 로 바꾼 뒤: Ollama 가 꺼진 채 앱을 켠 기존 사용자는 이 마법사로 들어온다.
  // 여기서 새 기본 모델을 "빠진 모델" 로 보고 받으면 4.6GB 를 강제로 받게 된다.
  it('종전 기본 모델이 깔린 기기: 새 기본 모델을 받지 않고, 설정을 쓰던 모델로 맞춘다', async () => {
    ollamaMock.listModels.mockReset();
    ollamaMock.listModels.mockResolvedValue(['gemma3:latest']);
    ollamaMock.getStatus.mockResolvedValue({
      installed: true, running: true, models: ['gemma3:latest', 'nomic-embed-text:latest'],
    });
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() => expect(screen.getByText(t('setup.done'))).toBeTruthy());
    expect(ollamaMock.pullModel.mock.calls.map((c) => c[0])).toEqual(['nomic-embed-text']);
    expect(useAppStore.getState().settings.model).toBe('gemma3');
  });

  // QA36: 설정을 저장한 적 있는 기존 사용자(model 'gemma3')가 Ollama 를 다시 깔거나 모델을 지우면, 마법사는 새 기본
  // 모델을 받는데 설정은 'gemma3' 그대로 남아 첫 요약이 "모델 'gemma3' 미설치" 로 실패했다.
  describe('설정의 모델이 깔려 있지 않은 채 설치가 끝나면', () => {
    afterEach(() => {
      useAppStore.setState({ notice: null, settingsLoadFailed: false });
    });

    it('설치된 기본 모델로 맞추고, 바꿨다고 알린다', async () => {
      useAppStore.setState((s) => ({ settings: { ...s.settings, provider: 'ollama' as const, model: 'gemma3' }, view: 'setup' as const }));
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));

      await waitFor(() => expect(screen.getByText(t('setup.done'))).toBeTruthy());
      expect(ollamaMock.pullModel).toHaveBeenCalledWith(DEFAULT_OLLAMA_MODEL);
      expect(useAppStore.getState().settings.model).toBe(DEFAULT_OLLAMA_MODEL);
      // 안내는 본 화면으로 넘어갈 때 — 마법사 화면에는 알림 띠가 없다
      await waitFor(() => expect(useAppStore.getState().view).toBe('main'), { timeout: 3000 });
      const message = useAppStore.getState().notice?.message ?? '';
      expect(message).toBe(t('setup.modelSwitched', { from: 'gemma3', to: DEFAULT_OLLAMA_MODEL }));
      expect(message).toContain('gemma3');
      expect(message).toContain(DEFAULT_OLLAMA_MODEL);
    });

    it('gemma3 이 깔린 기존 사용자는 그대로 둔다 — 알림도 없다', async () => {
      useAppStore.setState((s) => ({ settings: { ...s.settings, provider: 'ollama' as const, model: 'gemma3' }, view: 'setup' as const }));
      ollamaMock.listModels.mockReset();
      ollamaMock.listModels.mockResolvedValue(['gemma3:latest', 'nomic-embed-text:latest']);
      ollamaMock.getStatus.mockResolvedValue({ installed: true, running: true, models: ['gemma3:latest', 'nomic-embed-text:latest'] });
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));

      await waitFor(() => expect(useAppStore.getState().view).toBe('main'), { timeout: 3000 });
      expect(ollamaMock.pullModel).not.toHaveBeenCalled();
      expect(useAppStore.getState().settings.model).toBe('gemma3');
      expect(useAppStore.getState().notice).toBeNull();
    });

    it('설정을 읽지 못한 기동이면 바꾸지 않는다 — 스토어의 값은 사용자의 설정이 아니다', async () => {
      useAppStore.setState((s) => ({
        settings: { ...s.settings, provider: 'ollama' as const, model: 'gemma3' }, settingsLoadFailed: true, view: 'setup' as const,
      }));
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));

      await waitFor(() => expect(useAppStore.getState().view).toBe('main'), { timeout: 3000 });
      expect(useAppStore.getState().settings.model).toBe('gemma3');
      expect(useAppStore.getState().notice).toBeNull();
    });
  });

  it('새 기기: 설치가 끝나도 설정의 모델은 기본 모델 그대로다', async () => {
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() => expect(screen.getByText(t('setup.done'))).toBeTruthy());
    expect(useAppStore.getState().settings.model).toBe('gemma4:e2b');
  });

  it('R43: pull 실패 → 에러 화면 → 재시도로 복구', async () => {
    ollamaMock.pullModel.mockResolvedValueOnce({ success: false, error: '네트워크 오류' });
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    // 에러 화면: 실패 메시지 + 재시도/다른 Provider 버튼
    await waitFor(() => expect(screen.getByText('네트워크 오류')).toBeTruthy());
    expect(screen.getByText(t('common.retry'))).toBeTruthy();
    expect(screen.getByText(t('setup.otherProvider'))).toBeTruthy();

    // 재시도 — pullModel 기본 mock(success)으로 복구되어 done 단계 도달
    await user.click(screen.getByText(t('common.retry')));
    await waitFor(() => expect(screen.getByText(t('setup.done'))).toBeTruthy());
  });

  // QA36: 0.30.9 미만 Ollama 는 기본 모델(gemma4:e2b)을 412 로 거절한다. 종전에는 오류가 Ollama 의 영어 사유,
  // 힌트는 "디스크 공간과 네트워크 확인" 이었고, "다시 시도" 는 Ollama 를 올리지 않은 채 같은 받기만 되풀이했다.
  describe('오래된 Ollama 라서 모델을 받지 못하면', () => {
    const outdated = {
      success: false,
      error: 'pull model manifest: 412: The model you are attempting to pull requires a newer version of Ollama.',
      errorKey: 'pullNeedsNewerOllama',
      errorParams: { detail: 'pull model manifest: 412: The model you are attempting to pull requires a newer version of Ollama. (exit code: 1)' },
    };

    it('Ollama 를 업데이트하라고 알리고, 디스크 · 네트워크 힌트는 내지 않는다', async () => {
      ollamaMock.pullModel.mockResolvedValueOnce(outdated);
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Ollama');
      expect(alert.textContent).toContain('업데이트');
      expect(alert.textContent).not.toContain('requires a newer version');
      expect(screen.queryByText(t('setup.hint.pullFail'))).toBeNull();
      expect(screen.getByText(t('setup.hint.ollamaOutdated'))).toBeTruthy();
      expect(t('setup.hint.ollamaOutdated')).toContain('ollama.com/download');
    });

    it('최신 Ollama 를 받는 길을 연다 — 누르면 Ollama 내려받기 쪽이 열린다', async () => {
      ollamaMock.pullModel.mockResolvedValueOnce(outdated);
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));
      await user.click(await screen.findByRole('button', { name: t('setup.updateOllama') }));

      expect(window.electronAPI.openExternal).toHaveBeenCalledWith('https://ollama.com/download');
    });

    it('다른 받기 실패에는 종전 힌트 그대로, 업데이트 버튼은 없다', async () => {
      ollamaMock.pullModel.mockResolvedValueOnce({
        success: false, error: '모델 다운로드 실패 (exit code: 1)', errorKey: 'pullFailed', errorParams: { detail: 'exit code: 1' },
      });
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));

      await screen.findByRole('alert');
      expect(screen.getByText(t('setup.hint.pullFail'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: t('setup.updateOllama') })).toBeNull();
    });

    it('다시 시도가 다른 단계에서 실패하면 업데이트 안내를 남기지 않는다', async () => {
      ollamaMock.pullModel.mockResolvedValueOnce(outdated);
      const user = userEvent.setup();
      render(<OllamaSetupWizard />);

      await user.click(screen.getByText(t('setup.start')));
      await screen.findByRole('button', { name: t('setup.updateOllama') });
      // 업데이트하다 Ollama 가 꺼진 채로 다시 시도한 경우 — 이번 실패의 처방은 "Ollama 시작" 이다
      ollamaMock.getStatus.mockResolvedValue({ installed: true, running: false, models: [] });
      await user.click(screen.getByText(t('common.retry')));

      await waitFor(() => expect(screen.getByText(t('setup.hint.notRunning'))).toBeTruthy());
      expect(screen.queryByText(t('setup.hint.ollamaOutdated'))).toBeNull();
      expect(screen.queryByRole('button', { name: t('setup.updateOllama') })).toBeNull();
    });
  });

  it('R43 F4: 최종 listModels 일시 실패(빈 배열) 시 1회 재조회로 거짓 실패를 거른다', async () => {
    // 1차(설치 전 검사) [], pull 후 최종 검증 1차 [] → 재조회에서 정상 목록
    ollamaMock.listModels.mockReset();
    ollamaMock.listModels
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([DEFAULT_OLLAMA_MODEL, 'nomic-embed-text']);
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));

    await waitFor(() => expect(screen.getByText(t('setup.done'))).toBeTruthy());
    expect(screen.queryByText(t('setup.noModels'))).toBeNull();
  });

  it('R43: 진행 중 취소 → 설정 화면 이동 + 이후 모델 pull 미진행', async () => {
    // 첫 pull 을 pending 으로 잡아두고 취소 — cancelledRef 가드가 다음 단계를 차단해야 함
    let resolvePull: (v: { success: boolean }) => void = () => {};
    ollamaMock.pullModel.mockReset();
    ollamaMock.pullModel.mockImplementationOnce(
      () => new Promise((res) => { resolvePull = res; }),
    );
    const user = userEvent.setup();
    render(<OllamaSetupWizard />);

    await user.click(screen.getByText(t('setup.start')));
    await waitFor(() => expect(ollamaMock.pullModel).toHaveBeenCalledTimes(1));

    await user.click(screen.getByText(t('setup.cancel')));
    expect(useAppStore.getState().view).toBe('settings');
    // R44 F9: 취소가 진행 중 다운로드를 실제로 중단 (orphan pull 차단 문제 해소)
    expect(ollamaMock.cancelPull).toHaveBeenCalledTimes(1);

    // 잡아둔 pull 이 완료돼도 취소 가드로 두 번째 모델 pull 은 시작되지 않는다
    resolvePull({ success: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(ollamaMock.pullModel).toHaveBeenCalledTimes(1);
  });
});
