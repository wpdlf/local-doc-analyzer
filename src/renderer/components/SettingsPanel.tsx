import { useEffect, useRef, useState } from 'react';
import { isValidOllamaUrl } from '../../shared/constants';
import { useAppStore } from '../lib/store';
import { useT, translateMainProgress, translateMainError } from '../lib/i18n';
import type { MainProgressEvent } from '../lib/i18n';
import type { AppSettings, AiProviderType, SummaryTemplate, SummaryStrategy } from '../types';
import type { UpdateState } from '../../shared/update-types';
import { PROVIDER_MODELS, UI_LANGUAGES, DEFAULT_SETTINGS, DEFAULT_OLLAMA_MODEL, LEGACY_DEFAULT_OLLAMA_MODEL, PROVIDER_LABELS, matchesModel, MAX_CUSTOM_TEMPLATES, MAX_TEMPLATE_NAME_LEN, MAX_TEMPLATE_PROMPT_LEN } from '../types';
import { applyTheme } from '../lib/theme';

/** 바이트를 사람이 읽기 쉬운 단위로 (session-persistence 용량 표시) */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function SettingsPanel() {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const ollamaStatus = useAppStore((s) => s.ollamaStatus);
  const setOllamaStatus = useAppStore((s) => s.setOllamaStatus);
  const setView = useAppStore((s) => s.setView);
  // M2(UX): 생성 중에도 설정 진입을 허용하되(테마/언어 즉시 변경), AI 백엔드 정의 항목
  // (provider/model/URL/청크)은 진행 중 변경을 막는다 — in-flight 요청은 config 를 이미 캡처해
  // 영향이 없지만, 진행 중 백엔드 스왑은 다음 요청에서 RAG 재빌드/임베딩 모델 불일치 혼란을 부른다.
  const isGenerating = useAppStore((s) => s.isGenerating);
  const isQaGenerating = useAppStore((s) => s.isQaGenerating);
  // QA post-v0.31.15: isCollectionBusy(교차 요약 gather)도 포함 — gather 단계는 isQaGenerating
  // 세팅 전이라, 누락 시 provider/model 변경이 열려 useRagBuilder 재빌드가 진행 중 인덱스를 churn.
  const isCollectionBusy = useAppStore((s) => s.isCollectionBusy);
  const isParsing = useAppStore((s) => s.isParsing);
  const ragIndexing = useAppStore((s) => s.ragState.isIndexing);
  // QA21(B-LOW): ragIndexing 을 aiBusy 에 포함 — QA20 이 installBusy 에는 넣었으면서 aiBusy 는
  // 그대로 둔 비대칭이었다. 인덱싱 중에 Ollama 재시작·모델 pull·세션 전체삭제가 열려 있었고,
  // 재시작은 in-flight `ai:embed` 를 끊어 error:'embedFailed' 로 수렴시킨다 — 파괴적이지는
  // 않지만 사용자에게는 **원인 불명의 인덱싱 실패**로 보인다(자기가 누른 버튼이 원인임을 알 수 없다).
  const aiBusy = isGenerating || isQaGenerating || isCollectionBusy || ragIndexing;
  // QA20(A·C 수렴): 업데이트 설치는 **앱을 종료시키므로** aiBusy 보다 넓은 게이트가 필요하다 —
  // PDF 파싱/OCR 중이면 수 분 작업이 소멸한다(인덱싱은 이제 aiBusy 가 커버).
  const installBusy = aiBusy || isParsing;
  const t = useT();

  const [draft, setDraft] = useState<AppSettings>({ ...settings });
  // 사용자가 직접 편집했는지 추적 — 외부(store) 변경을 draft에 반영할 때 in-progress 편집 보호용.
  const userEditedRef = useRef(false);
  const [ollamaModels, setOllamaModels] = useState<string[]>(ollamaStatus.models);
  const [pullModelName, setPullModelName] = useState('');
  const [isPulling, setIsPulling] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false); // L3: 재시작 진행 표시 + 연타 가드
  // QA9(D-MED): Ollama 재시작 결과는 전역 notice/error 로 보냈으나 설정 화면(early-return)은
  // 그 배너를 렌더하지 않아 성공은 안 보이고 실패는 메인 복귀 시 stale 로 떴다 → 패널-로컬 피드백으로.
  const [restartMessage, setRestartMessage] = useState<{ text: string; ok: boolean } | null>(null);
  // R45(R44 후속): 진행 메시지를 이벤트로 보관하고 렌더 시점에 번역 — pull 중 언어 토글이
  // 다음 진행 이벤트를 기다리지 않고 즉시 반영 (위자드 F8 패턴과 통일)
  const [pullProgress, setPullProgress] = useState<
    { kind: 'local'; key: 'setup.downloadReady' } | { kind: 'main'; ev: MainProgressEvent } | null
  >(null);
  // v0.18.4 H2 fix: 모델 pull 실패 시 기존에는 `setPullProgress(error)` 후 같은 batch 에서
  // `setIsPulling(false)` 가 실행되어 렌더 조건 `{isPulling && pullProgress}` 가 false 가 되므로
  // 에러가 0 프레임 보임 (유저가 원인을 절대 알 수 없었음). 에러만 별도 state 로 승격해
  // isPulling 과 무관하게 표시하고, 재시도 진입 시에만 명시적으로 클리어.
  const [pullError, setPullError] = useState('');
  const pullUnsubRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const [saved, setSaved] = useState(false);

  const [claudeKey, setClaudeKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  // QA30(C-6): `null` = 확인 불가(디스크에 있으나 일시 잠금). 부재(false)와 구분해야 키가
  // 멀쩡한데 "키를 설정해주세요" 가 뜨고 저장까지 막히는 덫에 빠지지 않는다.
  const [claudeKeyStored, setClaudeKeyStored] = useState<boolean | null>(false);
  const [openaiKeyStored, setOpenaiKeyStored] = useState<boolean | null>(false);
  const [geminiKeyStored, setGeminiKeyStored] = useState<boolean | null>(false);
  const [keyMessage, setKeyMessage] = useState('');
  // 청크 크기는 로컬 string state 로 관리 — 한 글자씩 타이핑 중 범위 벗어난 중간값 허용.
  // onChange 에서 즉시 거부하면 "2000" 타이핑 중 "2" 가 거부되어 입력 불가. blur 시 clamp + 커밋.
  const [chunkSizeInput, setChunkSizeInput] = useState(String(draft.maxChunkSize));
  const [chunkSizeError, setChunkSizeError] = useState(false);
  // QA22(C-MED): main settings:set 과 **같은 규칙**(http/https + localhost 호스트). 두 곳이
  // 어긋나면 UI 는 통과시키고 main 이 조용히 드롭하는 원래 결함이 재현되므로 규칙을 공유한다.
  const urlInvalid = draft.ollamaBaseUrl.trim().length > 0 && !isValidOllamaUrl(draft.ollamaBaseUrl);
  // session-persistence(module-4): 저장 용량/위치 표시 + 전체 비우기.
  const [sessionStats, setSessionStats] = useState<{ count: number; totalBytes: number; dir: string } | null>(null);
  const refreshSessionStats = async () => {
    // R41 fix: stats() await 동안 패널이 닫혀(언마운트) 있을 수 있으므로 mountedRef 가드.
    try { const s = await window.electronAPI.session.stats(); if (mountedRef.current) setSessionStats(s); }
    catch { if (mountedRef.current) setSessionStats(null); }
  };
  useEffect(() => { void refreshSessionStats(); }, []);
  const handleClearSessions = async () => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(t('settings.clearConfirm'))) return;
    try { await window.electronAPI.session.clear(); } finally { void refreshSessionStats(); }
  };

  // ─── 자동 업데이트 ───
  // main 이 상태 머신을 소유하므로 패널은 (1) 진입 시 현재 상태 조회 (2) 이후 push 구독만 한다.
  // 조작 가능 여부도 main 의 status 로만 판정 — 로컬 낙관적 상태를 두면 두 상태가 어긋난다.
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const updateUnsupported = updateState?.status === 'unsupported';
  // 상태 전이로 언마운트되는 다운로드/설치 버튼에서 포커스를 되돌릴 앵커(QA19 D-MED).
  const updateCheckBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    window.electronAPI.update.getState()
      .then((s) => { if (mountedRef.current) setUpdateState(s); })
      .catch(() => {});
    // 구독 해제는 언마운트 시 — check/download 는 수 초~수 분 걸리므로 패널을 닫았다 다시 열어도
    // main 의 상태가 진실 원천이라 진행 상황이 그대로 이어진다.
    const unsub = window.electronAPI.update.onStatus((s) => {
      if (mountedRef.current) setUpdateState(s);
    });
    return unsub;
  }, []);

  const handleUpdateCheck = async () => {
    try { const s = await window.electronAPI.update.check(); if (mountedRef.current) setUpdateState(s); }
    catch { /* 실패는 main 이 errorKey 상태로 push 한다 */ }
  };
  const handleUpdateDownload = async () => {
    // 이 버튼은 다운로드 시작과 동시에 언마운트된다 — 클릭 직후 포커스를 확인 버튼으로 옮겨
    // body 표류를 막는다(포커스가 사라지면 키보드 사용자는 패널 맨 위부터 다시 Tab 해야 한다).
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => updateCheckBtnRef.current?.focus());
    }
    try { const s = await window.electronAPI.update.download(); if (mountedRef.current) setUpdateState(s); }
    catch { /* 상동 */ }
  };
  const handleUpdateInstall = async () => {
    // 반환 전에 앱이 종료될 수 있다(quitAndInstall) — 결과를 기다려 setState 하지 않는다.
    // 설치가 무산되면 main 이 errorKey 를 실은 상태를 push 하므로 여기서 처리할 것은 없다.
    try { await window.electronAPI.update.install(); } catch { /* 상동 */ }
  };

  useEffect(() => {
    if (!keyMessage) return;
    const timer = setTimeout(() => setKeyMessage(''), 2000);
    return () => clearTimeout(timer);
  }, [keyMessage]);

  // QA9(D-MED): 성공 피드백은 3초 후 자동 소멸(과알림 방지), 실패는 사용자가 원인을 볼 수 있도록
  // 다음 재시작 시도(setRestartMessage(null))까지 유지.
  useEffect(() => {
    if (!restartMessage?.ok) return;
    const timer = setTimeout(() => setRestartMessage(null), 3000);
    return () => clearTimeout(timer);
  }, [restartMessage]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved]);

  // draft와 settings 양쪽 키를 모두 비교 — 새 설정 키가 나중에 추가되어도 포착.
  const hasChanges = (() => {
    const allKeys = new Set<keyof AppSettings>([
      ...(Object.keys(draft) as (keyof AppSettings)[]),
      ...(Object.keys(settings) as (keyof AppSettings)[]),
    ]);
    for (const key of allKeys) {
      // QA12(LOW): customSummaryTemplates 는 mutateTemplates 가 매번 새 배열을 할당해 참조비교로는
      // 내용이 동일해도(추가→삭제, 이름 원복 등) 항상 변경으로 잡혀 Save 가 불필요하게 활성화됐다.
      // 작고 상한(MAX_CUSTOM_TEMPLATES) 있는 배열이라 값 비교로 net-zero 편집을 정확히 판정.
      if (key === 'customSummaryTemplates') {
        if (JSON.stringify(draft.customSummaryTemplates) !== JSON.stringify(settings.customSummaryTemplates)) return true;
        continue;
      }
      if (draft[key] !== settings[key]) return true;
    }
    return false;
  })();

  // settings가 외부(loadSettings 지연 완료, 다른 컴포넌트의 저장)에서 변경된 경우,
  // 사용자가 편집하지 않은 상태라면 draft를 새 settings로 동기화.
  // 사용자 편집 중이라면 덮어쓰지 않고 유지 (데이터 손실 방지).
  useEffect(() => {
    if (!userEditedRef.current) {
      setDraft({ ...settings });
      setChunkSizeInput(String(settings.maxChunkSize));
    }
  }, [settings]);

  useEffect(() => {
    // StrictMode(dev) 더블 마운트 가드: 재마운트 시 true 리셋(동일 패턴 회귀 방지)
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pullUnsubRef.current?.();
    };
  }, []);

  useEffect(() => {
    // mountedRef 체크 — 사용자가 결과 도착 전 설정 패널을 닫으면 unmounted setState 방지
    window.electronAPI.ollama.listModels()
      .then((models) => { if (mountedRef.current) setOllamaModels(models); })
      .catch(() => {});
    window.electronAPI.apiKey.has('claude')
      .then((has) => { if (mountedRef.current) setClaudeKeyStored(has); })
      .catch(() => {});
    window.electronAPI.apiKey.has('openai')
      .then((has) => { if (mountedRef.current) setOpenaiKeyStored(has); })
      .catch(() => {});
    window.electronAPI.apiKey.has('gemini')
      .then((has) => { if (mountedRef.current) setGeminiKeyStored(has); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    // v0.18.19 patch R32 P2: SettingsPanel 의 라이브 preview 는 localStorage 에 쓰지 않는다.
    // 이전에는 사용자가 라디오만 만져보고 "취소" 가 아닌 X(창 닫기) 로 종료하면 dirty 값이
    // localStorage 에 영구 저장되어 settings.json 과 drift 가 발생했다. 본 저장 경로는
    // App.tsx 의 `settings.theme` 구독 effect 가 담당한다.
    return applyTheme(draft.theme, { persist: false });
  }, [draft.theme]);

  const prevProviderRef = useRef(draft.provider);
  useEffect(() => {
    const providerChanged = prevProviderRef.current !== draft.provider;
    prevProviderRef.current = draft.provider;
    if (!providerChanged) return;

    // noUncheckedIndexedAccess: 인덱싱 결과가 T|undefined 라 fallback 처리.
    // PROVIDER_MODELS 는 const 정의로 항상 ≥1 이지만 컴파일러는 좁히지 못함.
    const claudeFirst = PROVIDER_MODELS.claude[0]?.value ?? '';
    const openaiFirst = PROVIDER_MODELS.openai[0]?.value ?? '';
    const geminiFirst = PROVIDER_MODELS.gemini[0]?.value ?? '';
    if (draft.provider === 'claude') {
      setDraft((d) => ({ ...d, model: claudeFirst }));
    } else if (draft.provider === 'openai') {
      setDraft((d) => ({ ...d, model: openaiFirst }));
    } else if (draft.provider === 'gemini') {
      setDraft((d) => ({ ...d, model: geminiFirst }));
    } else if (draft.provider === 'ollama' && ollamaModels.length > 0) {
      const first = ollamaModels[0];
      if (first) setDraft((d) => ({ ...d, model: first }));
    }
  }, [draft.provider, ollamaModels]);

  const updateDraft = (partial: Partial<AppSettings>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
    setSaved(false);
    userEditedRef.current = true;
  };

  // 커스텀 요약 템플릿 편집 — 함수형 setDraft 로 stale 방지, 저장 시 draft 전체가 updateSettings 됨.
  // main settings:set 이 개수·길이·빈값을 다시 검증(sanitize)하므로 UI 는 최대치 힌트만 담당.
  const mutateTemplates = (fn: (list: SummaryTemplate[]) => SummaryTemplate[]) => {
    setDraft((prev) => ({ ...prev, customSummaryTemplates: fn(prev.customSummaryTemplates) }));
    setSaved(false);
    userEditedRef.current = true;
  };
  const addTemplate = () => mutateTemplates((list) =>
    list.length >= MAX_CUSTOM_TEMPLATES ? list : [...list, { id: crypto.randomUUID(), name: '', prompt: '' }]);
  const updateTemplate = (id: string, patch: Partial<SummaryTemplate>) => mutateTemplates((list) =>
    list.map((tpl) => (tpl.id === id ? { ...tpl, ...patch } : tpl)));
  const addTemplateBtnRef = useRef<HTMLButtonElement>(null);
  const removeTemplate = (id: string) => {
    mutateTemplates((list) => list.filter((tpl) => tpl.id !== id));
    // QA12(LOW a11y): 삭제된 행의 🗑 버튼이 언마운트되며 포커스가 <body>로 유실 → 키보드/AT
    // 사용자가 목록 내 위치를 잃는다. 재렌더 후 "+ 템플릿 추가" 버튼으로 포커스 이동(삭제 직후엔
    // 항상 최대치 미만이라 해당 버튼이 노출됨). QA10 포커스-반환 백로그 라인과 정합.
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => addTemplateBtnRef.current?.focus());
    }
  };

  const handleSaveApiKey = async (provider: 'claude' | 'openai' | 'gemini') => {
    const key = provider === 'claude' ? claudeKey : provider === 'openai' ? openaiKey : geminiKey;
    if (!key.trim()) {
      // 공백만 입력한 경우 무음 실패 대신 명시적 피드백 — 사용자가 "저장" 버튼 반응 없음으로 혼란
      setKeyMessage(t('settings.keyEmpty'));
      return;
    }
    try {
      const result = await window.electronAPI.apiKey.save(provider, key.trim());
      if (!result.success) {
        // C5-L(QA cycle5): error 원문 대신 code→i18n 매핑 — 원문은 한국어 고정(영어 UI 한글
        // 노출) 또는 Node fs 에러(절대경로 포함)일 수 있어 표시하지 않는다.
        setKeyMessage(result.code === 'KEYCHAIN_UNAVAILABLE'
          ? t('settings.keychainUnavailable')
          : t('settings.keySaveFail'));
        return;
      }
      if (provider === 'claude') {
        setClaudeKeyStored(true);
        setClaudeKey('');
      } else if (provider === 'openai') {
        setOpenaiKeyStored(true);
        setOpenaiKey('');
      } else {
        setGeminiKeyStored(true);
        setGeminiKey('');
      }
      setKeyMessage(t('settings.keySaved', { provider: PROVIDER_LABELS[provider] }));
    } catch {
      setKeyMessage(t('settings.keySaveFail'));
    }
  };

  const handleDeleteApiKey = async (provider: 'claude' | 'openai' | 'gemini') => {
    try {
      const result = await window.electronAPI.apiKey.delete(provider);
      if (!result.success) {
        // C5-L: save 와 동일 — code→i18n 매핑(원문/경로 비노출).
        setKeyMessage(result.code === 'KEYCHAIN_UNAVAILABLE'
          ? t('settings.keychainUnavailable')
          : t('settings.keyDeleteFail'));
        return;
      }
      // 키 삭제 후 해당 provider 가 선택되어 있으면 Ollama 로 강제 전환 + 모델 명시 리셋.
      // provider-change 훅은 ollamaModels 가 비어 있으면 모델을 건드리지 않기 때문에
      // Claude/OpenAI 모델 id 가 draft 에 남아 저장 시 "Ollama + claude-sonnet-4" 같은
      // 잘못된 조합이 StatusBar/AI client 로 전파되는 문제를 사전에 방지.
      const needsProviderFlip = draft.provider === provider;
      if (provider === 'claude') {
        setClaudeKeyStored(false);
      } else if (provider === 'openai') {
        setOpenaiKeyStored(false);
      } else {
        setGeminiKeyStored(false);
      }
      if (needsProviderFlip) {
        const fallbackModel = ollamaModels.length > 0 ? ollamaModels[0] : DEFAULT_SETTINGS.model;
        updateDraft({ provider: 'ollama', model: fallbackModel });
      }
      setKeyMessage(t('settings.keyDeleted'));
    } catch {
      setKeyMessage(t('settings.keyDeleteFail'));
    }
  };

  const handleSave = async () => {
    if (draft.provider === 'claude' && claudeKeyStored === false) {
      setKeyMessage(t('settings.saveKeyFirst', { provider: 'Claude' }));
      return;
    }
    if (draft.provider === 'openai' && openaiKeyStored === false) {
      setKeyMessage(t('settings.saveKeyFirst', { provider: 'OpenAI' }));
      return;
    }
    if (draft.provider === 'gemini' && geminiKeyStored === false) {
      setKeyMessage(t('settings.saveKeyFirst', { provider: 'Gemini' }));
      return;
    }
    // QA12(MED): 이름/프롬프트 중 한쪽만 채운 불완전 템플릿은 main sanitize 가 조용히 드롭하고
    // draft 리싱크로 편집기에서도 사라져, "저장됨" 표시와 달리 입력이 소실됐다(A축·D축 수렴).
    // API 키 공란(keyEmpty)과 대칭으로 저장 전 차단하고 명시적 안내. (양쪽 공란 행은 사용자가
    // 채우지 않은 신규 행이므로 조용히 드롭 유지 — 소실될 입력이 없다.)
    const hasIncompleteTemplate = draft.customSummaryTemplates.some((tpl) => {
      const hasName = tpl.name.trim().length > 0;
      const hasPrompt = tpl.prompt.trim().length > 0;
      return hasName !== hasPrompt;
    });
    if (hasIncompleteTemplate) {
      setKeyMessage(t('settings.templateIncomplete'));
      return;
    }
    // QA22(C-MED): Ollama URL 은 main 의 settings:set 이 **조용히 드롭**한다(비-localhost/파싱
    // 실패 시 filtered 에 담지 않고 에러도 반환하지 않음). 그런데 렌더러 updateSettings 는 store 를
    // 낙관적으로 먼저 갱신하고 IPC 반환값을 버리므로, store 엔 거부된 값이 / settings.json 엔 구값이
    // 남아 **분기**한다. 그 뒤 ai:generate 는 렌더러가 실어 보낸 URL 을 검증해 매 호출 실패하는데
    // (미번역 내부 문자열 `Invalid ollamaBaseUrl: localhost only` 노출) ai:check-available 은
    // settings.json 의 정규 URL 을 쓰므로 StatusBar 는 "연결됨" 을 표시한다 — 두 경로가 서로 다른
    // 진실을 본다. 스킴 누락 오타(`localhost:11434`)로 평범하게 도달한다.
    // → 저장 전 차단(불완전 템플릿과 동일 정책). 로컬 전용 제약은 SSRF 방어라 유지한다.
    if (!isValidOllamaUrl(draft.ollamaBaseUrl)) {
      setKeyMessage(t('settings.invalidOllamaUrl'));
      return;
    }
    updateSettings(draft);
    setSaved(true);
    // 저장 후 편집 플래그 해제 — 이후의 외부 변경은 draft에 재동기화됨.
    userEditedRef.current = false;
  };

  const handleCancel = () => {
    // QA28(B-Low): 커스텀 템플릿 프롬프트(수백 자) 등 미저장 편집이 ✕/Escape 로 무경고 소실됐다.
    // hasChanges 를 이미 정확히 계산해 두고도 묻지 않았다 — tabs 의 confirmDiscardIfNotPersisted
    // 와 대칭으로 확인 게이트. confirm 이 없는 환경(테스트)은 차단하지 않는다.
    if (hasChanges) {
      let ok = true;
      try { ok = window.confirm(t('settings.discardConfirm')); } catch { ok = true; }
      if (!ok) return;
    }
    // draft.theme가 settings.theme와 다르면 동기적으로 저장된 테마를 직접 적용.
    // setDraft + setView('main')으로는 언마운트 중 새 useEffect가 실행되지 않아
    // 프리뷰 테마가 DOM에 남는 문제 방지.
    if (draft.theme !== settings.theme) {
      applyTheme(settings.theme);
    }
    setView('main');
  };

  // a11y L2: Escape 로 설정 패널 닫기(✕ 버튼 외 키보드 경로). 최신 handleCancel 을 ref 로 참조해
  // 재구독 없이 stale 클로저 방지.
  const handleCancelRef = useRef(handleCancel);
  handleCancelRef.current = handleCancel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // QA10(A-MED): 입력/IME 조합 중 Escape 는 필드 롤백·조합 취소 관례라 가로채면 draft(API키·
      // URL·모델명·청크크기) 손실 + IME 조합 취소가 패널 전체를 닫는다. PdfViewer(v0.18.5 L1) 와
      // 동일하게 editable 포커스·IME 조합 중이면 흘려보낸다(shadow DOM 은 재귀로 실제 포커스 추적).
      if (e.isComposing) return;
      let active = document.activeElement as Element | null;
      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      if (active) {
        const tag = active.tagName;
        const editable = (active as HTMLElement).isContentEditable;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || editable) return;
      }
      handleCancelRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handlePullModel = async () => {
    const targetModel = pullModelName.trim();
    if (!targetModel) return;
    setIsPulling(true);
    setPullProgress({ kind: 'local', key: 'setup.downloadReady' });
    // v0.18.4 H2: 이전 실패의 잔존 에러가 새 시도 중에 혼란을 주지 않도록 진입 시 클리어.
    setPullError('');
    // R45(R44 후속 F4): 자기 pull 의 이벤트만 반영 — 위자드 취소 후 계속 진행되는 install
    // 이벤트나 백그라운드 보정 pull 이벤트가 이 진행줄에 섞이던 cross-talk 차단.
    const unsubscribe = window.electronAPI.onSetupProgress((ev) => {
      if (ev.source !== 'pull' || ev.model !== targetModel) return;
      if (mountedRef.current) setPullProgress({ kind: 'main', ev });
    });
    pullUnsubRef.current = unsubscribe;
    try {
      const result = await window.electronAPI.ollama.pullModel(targetModel);
      if (!mountedRef.current) return;
      if (result.success) {
        const updated = await window.electronAPI.ollama.listModels();
        if (!mountedRef.current) return;
        setOllamaModels(updated);
        const status = await window.electronAPI.ollama.getStatus();
        if (!mountedRef.current) return;
        setOllamaStatus(status);
        setPullModelName('');
        setPullProgress(null);
      } else if (result.errorKey === 'pullCancelled') {
        // R44 I-1: 사용자가 직접 취소한 경우 — 에러 배너 없이 조용히 정리
        setPullProgress(null);
      } else {
        // v0.18.4 H2: 에러는 isPulling 과 독립된 pullError 로 표시해 finally 의
        // setIsPulling(false) 후에도 사용자에게 계속 보이도록 함.
        setPullError(translateMainError(result, t('setup.modelDownloadFail', { model: pullModelName })));
        setPullProgress(null);
      }
    } finally {
      unsubscribe();
      pullUnsubRef.current = null;
      if (mountedRef.current) setIsPulling(false);
    }
  };

  const handleRestartOllama = async () => {
    if (isRestarting || isPulling) return; // 연타 가드 + QA18(C-MED): pull 중 재시작 차단
    setIsRestarting(true);
    setRestartMessage(null);
    try {
      // QA18(C-MED): 앱이 spawn 하지 않은(=외부에서 실행 중인) Ollama 는 stop/start 가 둘 다
      // 즉시 no-op 이라 아무것도 재시작되지 않는다. Windows 표준 설치는 로그인 시 `ollama
      // app.exe` 가 자동 실행되므로 이 경우가 오히려 흔하고, 기존엔 그때도 "재시작했습니다"
      // 성공 배너가 떠서 버튼의 존재 이유(먹통 Ollama 복구)가 조용히 무효였다.
      const before = await window.electronAPI.ollama.getStatus();
      if (!mountedRef.current) return;
      if (before.running && before.managed === false) {
        setOllamaStatus(before);
        setRestartMessage({ text: t('settings.restartUnmanaged'), ok: false });
        return;
      }
      await window.electronAPI.ollama.stop();
      if (!mountedRef.current) return;
      await window.electronAPI.ollama.start();
      if (!mountedRef.current) return;
      const status = await window.electronAPI.ollama.getStatus();
      if (!mountedRef.current) return;
      setOllamaStatus(status);
      // QA18(C-MED): start() 는 실패를 throw 하지 않고 false 를 반환한다 — 반환값을 무시하면
      // Ollama 가 삭제·손상돼 기동에 실패해도 성공 배너가 떴다(바로 위 상태표시는 "중지됨"인데
      // 배너는 "재시작했습니다"인 자기모순). 실제 running 으로 판정한다.
      if (!status.running) {
        setRestartMessage({ text: t('settings.restartFail'), ok: false });
        return;
      }
      // QA9(D-MED): 패널-로컬 피드백 — 설정 화면에서 바로 보이는 sticky 헤더 배너로.
      setRestartMessage({ text: t('settings.restartOk'), ok: true });
    } catch {
      if (!mountedRef.current) return;
      setRestartMessage({ text: t('settings.restartFail'), ok: false });
    } finally {
      if (mountedRef.current) setIsRestarting(false);
    }
  };

  const modelOptions = (() => {
    if (draft.provider !== 'ollama') return PROVIDER_MODELS[draft.provider];
    const models = ollamaModels.map((m) => ({ label: m, value: m }));
    // R43 F10: 정확 일치 대신 콜론 경계 매칭 — 첫 설치 직후 settings.model='gemma3' 와
    // listModels 의 'gemma3:latest' 가 불일치해 "(설치 안 됨)" 오표시되던 문제 해소.
    // R44 I-3: 단, controlled <select> 는 value('gemma3')와 일치하는 <option> 이 없으면
    // 빈칸으로 표시되므로, 콜론 매칭 히트 시에도 설치본 라벨의 alias 옵션을 추가해
    // value 일치를 보장한다 (정확 일치면 기존 옵션이 이미 매칭되므로 불필요).
    if (draft.model && !ollamaModels.includes(draft.model)) {
      const installedMatch = ollamaModels.find((m) => matchesModel(m, draft.model));
      models.unshift(installedMatch
        ? { label: installedMatch, value: draft.model }
        : { label: `${draft.model} (${t('settings.notInstalled')})`, value: draft.model });
    }
    return models;
  })();

  return (
    <div className="p-6 max-w-lg mx-auto">
      {/* sticky 헤더 — 저장 버튼을 하단에서 이동(R43 UX): 긴 설정 페이지를 스크롤한 상태에서도
          저장/닫기가 항상 보이도록 한다. 음수 마진으로 컨테이너 패딩을 상쇄해 전폭 배경 유지. */}
      <div className="sticky top-0 z-10 -mt-6 -mx-6 px-6 py-4 mb-6 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-800 dark:text-white">{t('settings.title')}</h2>
          <div className="flex items-center gap-3">
            <button
              onClick={handleSave}
              disabled={!hasChanges && !saved}
              className={`px-4 py-1.5 text-sm rounded-lg font-medium transition-colors ${
                saved ? 'bg-green-500 text-white'
                  : hasChanges ? 'bg-blue-500 text-white hover:bg-blue-600'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-400 cursor-not-allowed'
              }`}
            >
              {saved ? t('settings.savedBtn') : hasChanges ? t('settings.saveBtn') : t('settings.noChanges')}
            </button>
            <button
              onClick={handleCancel}
              aria-label={t('settings.closePanel')}
              className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              ✕ {t('common.close')}
            </button>
          </div>
        </div>
        {/* R43 F7: keyMessage 를 sticky 헤더 내부로 — 페이지 하단에서 헤더의 저장을 눌러
            검증에 실패하면("API 키를 먼저 저장하세요") 배너가 뷰포트 밖에서 2초 만에
            소멸해 저장이 무반응으로 보이던 문제. 헤더 안이면 어느 스크롤 위치에서나 보임. */}
        {keyMessage && (
          <div role="status" className="mt-3 p-2 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded text-sm text-blue-700 dark:text-blue-400 text-center">
            {keyMessage}
          </div>
        )}
        {/* QA9(D-MED): Ollama 재시작 결과 — sticky 헤더 내부라 설정 화면 어느 스크롤에서도 보임.
            성공=초록/status, 실패=빨강/alert. */}
        {restartMessage && (
          <div
            role={restartMessage.ok ? 'status' : 'alert'}
            className={`mt-3 p-2 border rounded text-sm text-center ${
              restartMessage.ok
                ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-700 dark:text-green-400'
                : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-700 dark:text-red-400'
            }`}
          >
            {restartMessage.text}
          </div>
        )}
      </div>

      {/* M2(UX): 생성 중 안내 — 백엔드 정의 항목이 잠겨 있음을 알린다. */}
      {aiBusy && (
        // QA33(I3): 조건부로 나타났다 사라지는 안내인데 role 이 없어 통지되지 않았다 —
        // 감사 M1 이 App 의 배너에서 고친 것과 같은 클래스의 형제(가드가 App.tsx 만 봐서 남았다).
        <div role="status" className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-amber-700 dark:text-amber-400">
          {t('settings.aiBusyNotice')}
        </div>
      )}

      {/* v0.18.5 M1 fix: pullError 배너는 provider-무관 위치로 리프트.
          이전에는 Ollama 섹션 내부에 있어, 사용자가 실패 후 provider 를 Claude/OpenAI 로
          전환하면 섹션 언마운트 + pullError state 소실로 원인을 영구 확인 불가했다. */}
      {pullError && (
        <div
          className="mb-4 p-2 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded"
          role="alert"
        >
          <div className="flex items-start gap-2">
            <p
              className="flex-1 text-xs text-red-700 dark:text-red-400 break-words"
              title={pullError}
            >
              {pullError}
            </p>
            <button
              onClick={() => setPullError('')}
              aria-label={t('settings.dismissPullError')}
              className="shrink-0 text-red-500 hover:text-red-700 dark:hover:text-red-300 text-sm leading-none"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* M2: AI Provider + 모델은 생성 중 변경 게이트 — fieldset disabled 가 내부 폼 컨트롤을 일괄 비활성화 */}
      <fieldset disabled={aiBusy} className={`min-w-0 border-0 p-0 m-0 ${aiBusy ? 'opacity-60' : ''}`}>
      {/* AI Provider */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.provider')}</h3>
        <div className="space-y-2">
          {([
            { value: 'ollama' as AiProviderType, label: t('settings.ollamaLabel'), desc: t('settings.ollamaDesc') },
            { value: 'claude' as AiProviderType, label: t('settings.claudeLabel'), desc: t('settings.claudeDesc') },
            { value: 'openai' as AiProviderType, label: t('settings.openaiLabel'), desc: t('settings.openaiDesc') },
            { value: 'gemini' as AiProviderType, label: t('settings.geminiLabel'), desc: t('settings.geminiDesc') },
          ]).map((opt) => {
            const needsKey = opt.value !== 'ollama';
            const hasKey = opt.value === 'claude' ? claudeKeyStored
              : opt.value === 'openai' ? openaiKeyStored
              : opt.value === 'gemini' ? geminiKeyStored
              : true;
            return (
              <label key={opt.value} className={`flex items-start gap-3 p-3 rounded-lg cursor-pointer border transition-colors ${
                draft.provider === opt.value
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                  : 'border-transparent hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}>
                <input type="radio" name="provider" checked={draft.provider === opt.value} onChange={() => updateDraft({ provider: opt.value })} className="accent-blue-500 mt-0.5" />
                <div>
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">{opt.label}</span>
                  {needsKey && hasKey === false && <span className="ml-2 text-xs text-orange-500">{t('settings.enterApiKey')}</span>}
                  {needsKey && hasKey === true && <span className="ml-2 text-xs text-green-500">{t('settings.keyRegistered')}</span>}
                  {needsKey && hasKey === null && <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">{t('settings.keyUnknown')}</span>}
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{opt.desc}</p>
                </div>
              </label>
            );
          })}
        </div>
      </section>

      {/* 모델 */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.model')}</h3>
        <select value={draft.model} onChange={(e) => updateDraft({ model: e.target.value })} aria-label={t('settings.model')} className="w-full px-3 py-2 border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white">
          {modelOptions.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        {draft.provider !== 'ollama' && <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">{t('settings.apiBilling')}</p>}
        {draft.provider === 'ollama' && ollamaModels.length === 0 && <p className="text-xs text-amber-600 dark:text-amber-400 mt-2">{t('settings.noModels')}</p>}
        {draft.provider === 'ollama' && ollamaModels.length > 0 && <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">{t('settings.modelRecommend')}</p>}
      </section>
      </fieldset>

      {/* API 키 관리 */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.apiKeyMgmt')}</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">{t('settings.apiKeyEncrypted')}</p>

        <div className="mb-4">
          <label htmlFor="settings-claude-key" className="block text-sm text-gray-600 dark:text-gray-400 mb-1">
            Claude API {claudeKeyStored && <span className="text-green-500 ml-1">{t('common.saved')}</span>}
          </label>
          <div className="flex gap-2">
            <input id="settings-claude-key" type="password" autoComplete="off" spellCheck={false} maxLength={200} placeholder={claudeKeyStored ? t('settings.apiKeyMasked') : t('settings.apiKeyPlaceholder')} value={claudeKey} onChange={(e) => setClaudeKey(e.target.value)} className="flex-1 px-3 py-1.5 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
            {claudeKey ? (
              <button onClick={() => handleSaveApiKey('claude')} className="px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 transition-colors">{t('common.save')}</button>
            ) : claudeKeyStored ? (
              <button onClick={() => handleDeleteApiKey('claude')} className="px-3 py-1.5 text-sm bg-red-500 text-white rounded hover:bg-red-600 transition-colors">{t('common.delete')}</button>
            ) : null}
          </div>
        </div>

        <div className="mb-4">
          <label htmlFor="settings-openai-key" className="block text-sm text-gray-600 dark:text-gray-400 mb-1">
            OpenAI API {openaiKeyStored && <span className="text-green-500 ml-1">{t('common.saved')}</span>}
          </label>
          <div className="flex gap-2">
            <input id="settings-openai-key" type="password" autoComplete="off" spellCheck={false} maxLength={200} placeholder={openaiKeyStored ? t('settings.apiKeyMasked') : t('settings.apiKeyPlaceholder')} value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} className="flex-1 px-3 py-1.5 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
            {openaiKey ? (
              <button onClick={() => handleSaveApiKey('openai')} className="px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 transition-colors">{t('common.save')}</button>
            ) : openaiKeyStored ? (
              <button onClick={() => handleDeleteApiKey('openai')} className="px-3 py-1.5 text-sm bg-red-500 text-white rounded hover:bg-red-600 transition-colors">{t('common.delete')}</button>
            ) : null}
          </div>
        </div>

        <div>
          <label htmlFor="settings-gemini-key" className="block text-sm text-gray-600 dark:text-gray-400 mb-1">
            Gemini API {geminiKeyStored && <span className="text-green-500 ml-1">{t('common.saved')}</span>}
          </label>
          <div className="flex gap-2">
            <input id="settings-gemini-key" type="password" autoComplete="off" spellCheck={false} maxLength={200} placeholder={geminiKeyStored ? t('settings.apiKeyMasked') : t('settings.apiKeyPlaceholder')} value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} className="flex-1 px-3 py-1.5 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
            {geminiKey ? (
              <button onClick={() => handleSaveApiKey('gemini')} className="px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 transition-colors">{t('common.save')}</button>
            ) : geminiKeyStored ? (
              <button onClick={() => handleDeleteApiKey('gemini')} className="px-3 py-1.5 text-sm bg-red-500 text-white rounded hover:bg-red-600 transition-colors">{t('common.delete')}</button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Ollama 관리 (M2: 생성 중 게이트) */}
      {draft.provider === 'ollama' && (
        <fieldset disabled={aiBusy} className={`min-w-0 border-0 p-0 m-0 ${aiBusy ? 'opacity-60' : ''}`}>
        <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
          <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.ollamaMgmt')}</h3>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
            {t('settings.ollamaStatus')}: {ollamaStatus.running ? t('settings.ollamaRunning') : t('settings.ollamaStopped')}
            {ollamaStatus.version && ` (${ollamaStatus.version})`}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
            {t('settings.installedModels')}: {ollamaModels.join(', ') || t('common.none')}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">{t('settings.recommendedModels')}</p>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {[
              { name: DEFAULT_OLLAMA_MODEL, desc: t('settings.defaultModelDesc') },
              { name: LEGACY_DEFAULT_OLLAMA_MODEL, desc: t('settings.koreanGood') },
              { name: 'qwen3.5:4b', desc: t('settings.multilingual') },
              { name: 'exaone3.5', desc: t('settings.koreanSpecial') },
              { name: 'llama3.2', desc: t('settings.generalLight') },
              { name: 'phi3', desc: t('settings.ultraLight') },
            // QA28(B2-Low): R43 F1 이 503행·위저드는 matchesModel(콜론 경계)로 바꿨는데 이 줄만
            // startsWith 로 남아 `gemma3n:e4b` 만 설치된 사용자에게 `gemma3` 칩이 사라졌다.
            ].filter((m) => !ollamaModels.some((om) => matchesModel(om, m.name))).map((m) => (
              <button
                key={m.name}
                onClick={() => { setPullModelName(m.name); }}
                disabled={isPulling}
                className="px-2 py-1 text-xs bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800 rounded hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 transition-colors"
              >
                {m.name} <span className="text-gray-600 dark:text-gray-400">({m.desc})</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2 mb-3">
            <input type="text" placeholder={t('settings.modelPlaceholder')} value={pullModelName} onChange={(e) => setPullModelName(e.target.value)} className="flex-1 px-3 py-1.5 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
            <button onClick={handlePullModel} disabled={isPulling || !pullModelName.trim()} className="px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-50 transition-colors">
              {isPulling ? t('settings.downloading') : t('settings.addModel')}
            </button>
          </div>
          {isPulling && pullProgress && (() => {
            // 렌더 시점 번역 — 언어 토글 즉시 반영 (R45)
            const progressText = pullProgress.kind === 'local'
              ? t(pullProgress.key)
              : translateMainProgress(pullProgress.ev);
            return (
            <div className="mb-3">
              <div className="flex items-center gap-2 mb-1">
                <svg aria-hidden="true" className="animate-spin h-4 w-4 text-blue-500" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <p className="flex-1 text-xs text-blue-600 dark:text-blue-400 truncate" title={progressText}>{progressText}</p>
                {/* R44 F9: 수동 pull 도 취소 가능 — cancelPull 이 자식 프로세스를 중단하면
                    in-flight pullModel 이 실패로 resolve 되어 handlePullModel 의 finally 가 정리 */}
                <button
                  // QA28(B2-Low): 취소 실패가 무음이면 스피너와 이 버튼이 그대로 남아 클릭이
                  // 반영됐는지 알 수 없다 — pullError 채널로 수렴(위저드는 즉시 화면 전환이라 무해).
                  onClick={() => {
                    void window.electronAPI.ollama.cancelPull().catch(() => {
                      setPullError(t('settings.cancelPullFail'));
                    });
                  }}
                  className="shrink-0 px-2 py-0.5 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
            );
          })()}
          <div className="flex gap-2">
            <button onClick={handleRestartOllama} disabled={isRestarting || isPulling} className="px-3 py-1.5 text-sm bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
              {isRestarting ? t('settings.restarting') : t('settings.restartOllama')}
            </button>
          </div>
          <div className="mt-3">
            <label htmlFor="settings-ollama-url" className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Ollama URL</label>
            <input
              id="settings-ollama-url"
              type="text"
              value={draft.ollamaBaseUrl}
              onChange={(e) => updateDraft({ ollamaBaseUrl: e.target.value })}
              aria-invalid={urlInvalid}
              aria-describedby={urlInvalid ? 'settings-ollama-url-error' : undefined}
              className={`w-full px-3 py-1.5 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white ${urlInvalid ? 'border-red-500' : ''}`}
            />
            {urlInvalid && (
              <p id="settings-ollama-url-error" role="alert" className="mt-1 text-xs text-red-500">
                {t('settings.invalidOllamaUrl')}
              </p>
            )}
          </div>
        </section>
        </fieldset>
      )}

      {/* 테마 */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.theme')}</h3>
        <div className="flex gap-4">
          {(['light', 'dark', 'system'] as const).map((theme) => (
            <label key={theme} className="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="theme" checked={draft.theme === theme} onChange={() => updateDraft({ theme })} className="accent-blue-500" />
              <span className="text-sm text-gray-700 dark:text-gray-200">
                {theme === 'light' ? t('settings.themeLight') : theme === 'dark' ? t('settings.themeDark') : t('settings.themeSystem')}
              </span>
            </label>
          ))}
        </div>
      </section>

      {/* 언어 */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.language')}</h3>
        <div className="flex gap-4">
          {UI_LANGUAGES.map((lang) => (
            <label key={lang.value} className="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="uiLanguage" checked={draft.uiLanguage === lang.value} onChange={() => updateDraft({ uiLanguage: lang.value })} className="accent-blue-500" />
              <span className="text-sm text-gray-700 dark:text-gray-200">{lang.label}</span>
            </label>
          ))}
        </div>
      </section>

      {/* 청크 크기 (M2: 생성 중 게이트 — RAG 청킹에 영향) */}
      <fieldset disabled={aiBusy} className={`min-w-0 border-0 p-0 m-0 ${aiBusy ? 'opacity-60' : ''}`}>
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.chunkSize')}</h3>
        <div className="flex items-center gap-2">
          <input
            type="number"
            value={chunkSizeInput}
            onChange={(e) => {
              setChunkSizeInput(e.target.value);
              const v = Number(e.target.value);
              const valid = Number.isFinite(v) && v >= 1000 && v <= 16000;
              setChunkSizeError(!valid && e.target.value !== '');
              if (valid) updateDraft({ maxChunkSize: v });
            }}
            onBlur={(e) => {
              // blur 시 범위 바깥이면 clamp 후 commit — 사용자가 잘못된 값을 남기지 않도록 보정.
              const v = Number(e.target.value);
              if (!Number.isFinite(v)) {
                setChunkSizeInput(String(draft.maxChunkSize));
                setChunkSizeError(false);
                return;
              }
              const clamped = Math.min(16000, Math.max(1000, Math.round(v)));
              setChunkSizeInput(String(clamped));
              setChunkSizeError(false);
              updateDraft({ maxChunkSize: clamped });
            }}
            min={1000}
            max={16000}
            step={500}
            className={`w-24 px-3 py-2 border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white ${chunkSizeError ? 'border-red-500' : ''}`}
            aria-label={t('settings.chunkSize')}
            aria-invalid={chunkSizeError}
            aria-describedby={chunkSizeError ? 'settings-chunk-error' : undefined}
          />
          <span className="text-sm text-gray-500 dark:text-gray-400">tokens</span>
          {chunkSizeError && (
            <span id="settings-chunk-error" className="text-xs text-red-500">1000–16000</span>
          )}
        </div>
      </section>
      </fieldset>

      {/* 커스텀 요약 템플릿 — 사용자 정의 프롬프트. 요약 유형 선택기에 기본 3종과 함께 노출된다. */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-1 text-gray-700 dark:text-gray-200">{t('settings.customTemplates')}</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">{t('settings.customTemplatesDesc')}</p>
        <div className="flex flex-col gap-3">
          {draft.customSummaryTemplates.map((tpl) => (
            <div key={tpl.id} className="p-3 border rounded dark:border-gray-600 flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={tpl.name}
                  onChange={(e) => updateTemplate(tpl.id, { name: e.target.value })}
                  placeholder={t('settings.templateNamePlaceholder')}
                  maxLength={MAX_TEMPLATE_NAME_LEN}
                  aria-label={t('settings.templateName')}
                  className="flex-1 px-3 py-1.5 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => removeTemplate(tpl.id)}
                  aria-label={t('settings.templateDelete')}
                  className="shrink-0 px-2 py-1.5 text-sm text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                >🗑</button>
              </div>
              <textarea
                value={tpl.prompt}
                onChange={(e) => updateTemplate(tpl.id, { prompt: e.target.value })}
                placeholder={t('settings.templatePromptPlaceholder')}
                maxLength={MAX_TEMPLATE_PROMPT_LEN}
                rows={3}
                aria-label={t('settings.templatePrompt')}
                className="w-full px-3 py-2 text-sm border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white resize-y"
              />
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">{t('settings.templateStrategy')}</span>
                <select
                  value={tpl.strategy ?? 'single'}
                  onChange={(e) => updateTemplate(tpl.id, { strategy: e.target.value as SummaryStrategy })}
                  aria-label={t('settings.templateStrategy')}
                  className="px-2 py-1 text-xs border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                >
                  <option value="single">{t('settings.templateStrategySingle')}</option>
                  <option value="chunked">{t('settings.templateStrategyChunked')}</option>
                </select>
              </div>
            </div>
          ))}
          {draft.customSummaryTemplates.length < MAX_CUSTOM_TEMPLATES && (
            <button
              ref={addTemplateBtnRef}
              type="button"
              onClick={addTemplate}
              className="self-start px-3 py-1.5 text-sm bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
            >+ {t('settings.templateAdd')}</button>
          )}
        </div>
      </section>

      {/* 이미지 분석 */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.imageAnalysis')}</h3>
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={draft.enableImageAnalysis} onChange={(e) => updateDraft({ enableImageAnalysis: e.target.checked })} className="w-4 h-4 rounded" />
          <div>
            <span className="text-sm text-gray-700 dark:text-gray-200">{t('settings.imageAnalysisLabel')}</span>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{t('settings.imageAnalysisDesc')}</p>
          </div>
        </label>
      </section>

      {/* 스캔 PDF OCR */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.ocrTitle')}</h3>
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={draft.enableOcrFallback} onChange={(e) => updateDraft({ enableOcrFallback: e.target.checked })} className="w-4 h-4 rounded" />
          <div>
            <span className="text-sm text-gray-700 dark:text-gray-200">{t('settings.ocrLabel')}</span>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{t('settings.ocrDesc')}</p>
          </div>
        </label>
      </section>

      {/* Q&A 답변 검증 (v0.18.0) */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.answerVerificationTitle')}</h3>
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={draft.enableAnswerVerification} onChange={(e) => updateDraft({ enableAnswerVerification: e.target.checked })} className="w-4 h-4 rounded" />
          <div>
            <span className="text-sm text-gray-700 dark:text-gray-200">{t('settings.answerVerificationLabel')}</span>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{t('settings.answerVerificationDesc')}</p>
          </div>
        </label>
      </section>

      {/* 세션 데이터 (session-persistence module-4) */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        {/* C5-L(QA cycle5): AI 필드들과 동일하게 aiBusy 게이트 — 컬렉션 gather 중 세션 삭제는
            멤버 load 를 null 로 만들어 무음 skip("문서 부족")을 유발하고, persist 토글도
            in-flight 작업과의 상호작용이 불명확해 게이트 대칭화. (파괴적 상호작용은 main 의
            serializeSessionWrite 가 이미 차단 — 표시 일관성/혼란 방지 목적) */}
        <fieldset disabled={aiBusy} className={`min-w-0 border-0 p-0 m-0 ${aiBusy ? 'opacity-60' : ''}`}>
        <h3 className="font-medium mb-3 text-gray-700 dark:text-gray-200">{t('settings.dataSection')}</h3>
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={draft.persistSessions} onChange={(e) => updateDraft({ persistSessions: e.target.checked })} className="w-4 h-4 rounded" />
          <div>
            <span className="text-sm text-gray-700 dark:text-gray-200">{t('settings.persistToggle')}</span>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{t('settings.persistDesc')}</p>
          </div>
        </label>
        {sessionStats && (
          <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700">
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {t('settings.storageUsage', { count: sessionStats.count, size: formatBytes(sessionStats.totalBytes) })}
            </p>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5 truncate" title={sessionStats.dir}>
              {t('settings.storageLocation', { dir: sessionStats.dir })}
            </p>
            <button
              onClick={handleClearSessions}
              disabled={sessionStats.count === 0}
              className="mt-2 px-3 py-1.5 text-sm bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 rounded hover:bg-red-100 dark:hover:bg-red-900/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {t('settings.clearSessions')}
            </button>
          </div>
        )}
        </fieldset>
      </section>

      {/* 앱 업데이트 (electron-updater) — 상태/조작 가능 여부는 전적으로 main 의 status 를 따른다.
          unsupported(개발 실행/비-Windows)면 조작 없이 안내만 표시. */}
      <section className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <h3 className="font-medium mb-1 text-gray-700 dark:text-gray-200">{t('update.section')}</h3>
        {updateState && (
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">
            {t('update.currentVersion', { version: updateState.currentVersion })}
          </p>
        )}

        <label className={`flex items-center gap-3 ${updateUnsupported ? 'opacity-60' : 'cursor-pointer'}`}>
          <input
            type="checkbox"
            checked={draft.autoCheckUpdates}
            onChange={(e) => updateDraft({ autoCheckUpdates: e.target.checked })}
            // QA19(A-LOW): 미지원 환경(dev/비-Windows)에서는 켜도 shouldAutoCheck 이 무조건
            // false 라 아무 효과가 없다 — 동작하는 것처럼 보이지 않도록 비활성화한다.
            disabled={updateUnsupported}
            className="w-4 h-4 rounded"
          />
          <div>
            <span className="text-sm text-gray-700 dark:text-gray-200">{t('update.autoCheckLabel')}</span>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{t('update.autoCheckDesc')}</p>
          </div>
        </label>

        {updateUnsupported ? (
          <p className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-400">
            {t('update.unsupported')}
          </p>
        ) : updateState && (
          <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700">
            {/* QA19(D-MED): 진행/결과는 polite(status), 실패는 assertive(alert)+빨강으로 분리.
                이전엔 실패까지 같은 회색 status 라 사용자가 실패를 인지하지 못했다 — 앱 전반의
                관례(Ollama 재시작 배너·pullError)와 정합. 다운로드 퍼센트는 라이브 영역에서
                제외한다(정수 1단위 갱신 → SR 이 최대 100회 낭독). */}
            <p role="status" className="text-sm text-gray-700 dark:text-gray-200 min-h-5">
              {updateState.status === 'checking' && t('update.checking')}
              {updateState.status === 'not-available' && t('update.upToDate')}
              {updateState.status === 'available' && (updateState.newVersion
                ? t('update.available', { version: updateState.newVersion })
                : t('update.availableNoVersion'))}
              {updateState.status === 'downloading' && t('update.downloadingLive')}
              {updateState.status === 'downloaded' && (updateState.newVersion
                ? t('update.downloaded', { version: updateState.newVersion })
                : t('update.bannerReadyNoVersion'))}
              {/* QA23: 설치 요청 ~ 종료 사이 구간. 이 표시가 없으면 버튼이 사라진 채 아무 설명이
                  없어 사용자가 무슨 일이 일어났는지 알 수 없다. */}
              {updateState.status === 'installing' && t('update.installing')}
            </p>

            {/* 설치 대기 중에도 직전 실패(설치 시작 실패 등)를 함께 보여준다 — main 이 downloaded
                상태를 유지한 채 errorKey 만 실어 보내므로 설치 자격은 유지된다. */}
            {(updateState.status === 'error' || updateState.errorKey)
              && updateState.status !== 'checking' && updateState.status !== 'downloading' && (
              <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
                {translateMainError({ errorKey: updateState.errorKey ?? undefined }, t('mainerr.updateUnknown'))}
              </p>
            )}

            {updateState.status === 'downloading' && (
              <>
                <p aria-hidden="true" className="mt-1 text-sm text-gray-700 dark:text-gray-200">
                  {t('update.downloading', { percent: updateState.percent })}
                </p>
                <div
                  role="progressbar"
                  aria-label={t('update.downloadProgressAria')}
                  aria-valuenow={updateState.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="mt-2 h-2 w-full bg-gray-200 dark:bg-gray-700 rounded overflow-hidden"
                >
                  <div className="h-full bg-blue-500 transition-all" style={{ width: `${updateState.percent}%` }} />
                </div>
              </>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {/* QA19(D-MED, 포커스): 확인 버튼은 항상 렌더하고 ref 를 유지한다 — 다운로드/설치
                  버튼은 상태 전이로 언마운트되므로, 클릭 후 포커스를 이 버튼으로 되돌려
                  body 표류를 막는다(RecentDocuments 삭제 후 포커스 반환과 동형). */}
              <button
                ref={updateCheckBtnRef}
                onClick={handleUpdateCheck}
                // QA24(B-L3): 'installing' 누락 — main 의 canCheck 는 설치 중 확인을 막으므로
                // 클릭이 IPC 를 타고 가서 **조용히 폐기**됐다(눌러도 아무 일도 안 일어난다).
                // QA23 이 installing 상태를 도입해 없애려던 바로 그 클래스의 잔여다.
                // ⚠️ 이 조건은 update-policy 의 canCheck 를 손으로 옮겨 적은 것이다 — 렌더러가
                // main/ 을 import 하지 않는 구조라 단일 출처화하려면 게이트를 shared/ 로 옮겨야
                // 한다(별도 작업). 그때까지는 두 곳이 함께 바뀌어야 한다.
                disabled={updateState.status === 'checking' || updateState.status === 'downloading'
                  || updateState.status === 'downloaded' || updateState.status === 'installing'}
                className="px-3 py-1.5 text-sm bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {t('update.checkBtn')}
              </button>
              {/* error 에서도 확인된 버전이 남아 있으면 재다운로드를 허용(canDownload 와 정합) */}
              {(updateState.status === 'available' || (updateState.status === 'error' && updateState.newVersion)) && (
                <button
                  onClick={handleUpdateDownload}
                  className="px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 transition-colors"
                >
                  {t('update.downloadBtn')}
                </button>
              )}
              {updateState.status === 'downloaded' && (
                <button
                  onClick={handleUpdateInstall}
                  // QA19(A-MED): 설치는 앱을 종료시킨다 — 생성 중이면 진행분이 폐기되므로
                  // 세션 삭제와 동일하게 aiBusy 로 막는다(이전엔 이 조작만 게이트 밖이었다).
                  disabled={installBusy}
                  title={installBusy ? t('update.installBlockedBusy') : undefined}
                  className="px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  {t('update.installBtn')}
                </button>
              )}
            </div>

            {updateState.status === 'downloaded' && (
              <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                {installBusy ? t('update.installBlockedBusy') : t('update.installNotice')}
              </p>
            )}
          </div>
        )}
      </section>

    </div>
  );
}
