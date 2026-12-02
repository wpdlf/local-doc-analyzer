import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from './lib/store';
import { KOREAN_RECOMMENDED_MODELS, missingInitialModels } from './types';
import { keepLegacyDefaultModel, switchToInstalledDefaultModel, modelSwitchedMessage } from './lib/default-model';
import { t, useT, translateMainError } from './lib/i18n';
import { PdfUploader } from './components/PdfUploader';
import { RecentDocuments } from './components/RecentDocuments';
import { GlobalSearch } from './components/GlobalSearch';
import { CollectionsList } from './components/CollectionsList';
import { TabBar } from './components/TabBar';
import { closeTab } from './lib/tabs';
import { formatUnitCount } from './lib/citation';
import { SummaryViewer } from './components/SummaryViewer';
import { SummaryTypeSelector } from './components/SummaryTypeSelector';
import { StatusBar } from './components/StatusBar';
import { SettingsPanel } from './components/SettingsPanel';
import { OllamaSetupWizard } from './components/OllamaSetupWizard';
import { openDocumentData, cancelDocumentParse } from './lib/document-open';
import { applyTheme } from './lib/theme';
import { useSummarize } from './lib/use-summarize';
import { useRagBuilder } from './lib/use-qa';
import { useSessionPersistence } from './lib/use-session';
import { prefetchMarkdownRenderer } from './lib/safe-markdown';
import { MAX_PDF_SIZE_BYTES } from '../shared/constants';
// Task 9: 확장자·매직바이트 판별을 document-formats.ts 단일 출처로 모은다.
import { isSupportedExtension, hasPdfMagic, hasZipMagic, hasCfbMagic, hasHwp3Magic, SUPPORTED_LABEL } from '../shared/document-formats';
import { selectUpdateBanner, shouldResetDismiss, type UpdateBanner } from './lib/update-banner';
import type { UpdateState } from '../shared/update-types';
import logoImg from './assets/logo.png';

export default function App() {
  const view = useAppStore((s) => s.view);
  const setView = useAppStore((s) => s.setView);
  const document = useAppStore((s) => s.document);
  const setDocument = useAppStore((s) => s.setDocument);
  // 성능: 내용 전체가 아니라 존재 여부만 구독 — 요약 스트리밍 중 50ms flush 마다 App 전체
  // (header·TabBar·StatusBar 포함)가 재조정되던 것을 empty↔non-empty 전이 1회로 제한.
  // (실제 스트림 문자열은 SummaryViewer 가 자체 구독)
  const hasSummary = useAppStore((s) => s.summaryStream.length > 0);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const setProgress = useAppStore((s) => s.setProgress);
  const clearStream = useAppStore((s) => s.clearStream);
  const setSummary = useAppStore((s) => s.setSummary);
  // 필드별 구독 — settings 전체를 구독하면 무관한 설정 변경(OCR/요약옵션/임베딩 등)에도 새
  // settings 객체 참조로 App(루트) 전체가 리렌더된다. App 이 실제 쓰는 4개만 개별 구독한다.
  const theme = useAppStore((s) => s.settings.theme);
  const uiLanguage = useAppStore((s) => s.settings.uiLanguage);
  const provider = useAppStore((s) => s.settings.provider);
  const model = useAppStore((s) => s.settings.model);
  const setOllamaStatus = useAppStore((s) => s.setOllamaStatus);
  const error = useAppStore((s) => s.error);
  const setError = useAppStore((s) => s.setError);
  const notice = useAppStore((s) => s.notice);
  const setNotice = useAppStore((s) => s.setNotice);
  const isParsing = useAppStore((s) => s.isParsing);
  // QA18(D-MED): 문서가 열린 상태의 재파싱 진행 배너용(PdfUploader 는 이때 마운트되지 않음).
  const ocrProgress = useAppStore((s) => s.ocrProgress);
  const isQaGenerating = useAppStore((s) => s.isQaGenerating);
  const ollamaStatus = useAppStore((s) => s.ollamaStatus);
  const summaryCollapsed = useAppStore((s) => s.summaryCollapsed);
  const setSummaryCollapsed = useAppStore((s) => s.setSummaryCollapsed);
  const [modelHint, setModelHint] = useState<string | null>(null);
  // M1(UX): 닫은 모델 힌트의 (document.id:model) 키 집합 — 영속 dismiss.
  const dismissedModelHintRef = useRef<Set<string>>(new Set());
  // a11y M5: 뷰 전환 포커스 관리용 refs.
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const altViewRef = useRef<HTMLElement>(null);
  // QA18(D-LOW): main 뷰의 <main> — 포커스를 넘길 버튼이 없을 때의 최종 폴백.
  const mainViewRef = useRef<HTMLElement>(null);
  const prevViewRef = useRef(useAppStore.getState().view);
  // QA10(A-LOW): 요약 뷰어 접기(✕) 시 포커스가 사라진 ✕ 버튼에서 body 로 표류하지 않도록,
  // 재진입("요약 보기") 버튼으로 이동시키기 위한 ref/전이 추적.
  const viewSummaryBtnRef = useRef<HTMLButtonElement>(null);
  const prevCollapsedRef = useRef(useAppStore.getState().summaryCollapsed);
  const [bgModelSync, setBgModelSync] = useState<string | null>(null);
  const [bgModelLoading, setBgModelLoading] = useState(false);
  // 자동 업데이트 배너 — 어떤 상태에서 무엇을 띄울지는 update-banner.ts(순수)가 정한다.
  // 이전에는 'downloaded' 일 때만 떴는데, 다운로드는 사용자 승인이 있어야 시작되므로
  // **새 버전이 나왔다는 사실 자체를 설정 화면을 열어야만 알 수 있었다**(체인이 첫 칸에서 끊김).
  const [updateBanner, setUpdateBanner] = useState<UpdateBanner | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  // 설치는 앱을 종료시키므로 진행 중 작업이 있으면 막는다(SettingsPanel 과 동일 기준).
  // QA20(A·C 수렴): RAG 인덱싱·PDF 파싱도 포함해야 한다 — 부분 인덱스는 설계상 영속되지 않아
  // 이미 지불한 클라우드 임베딩 비용이 통째로 버려지고, 스캔 PDF 의 OCR 은 수 분 작업이 소멸한다.
  // "앱을 종료시키는 조작"의 게이트는 세션 삭제보다 넓어야 한다.
  const isCollectionBusy = useAppStore((s) => s.isCollectionBusy);
  const ragIndexing = useAppStore((s) => s.ragState.isIndexing);
  const updateInstallBusy = isGenerating || isQaGenerating || isCollectionBusy || isParsing || ragIndexing;
  // Ctrl+O / 파일 다이얼로그 재진입 가드. 진행 중이면 연타 Ctrl+O 를 무시한다.
  // 기존의 "setIsParsing(true) 만 올리는" 힌트 방식은 실제 재진입을 막지 못했음.
  const dialogOpenRef = useRef(false);
  // 렌더 내 번역은 useT() 훅 사용 — uiLanguage 변경 시 즉시 리렌더.
  // (전역 t()는 호출 시점 snapshot만 반환하므로 JSX 내부 사용 시 stale 가능)
  const tr = useT();

  const { handleSummarize, handleAbort, getPartialRecovery } = useSummarize();

  // H2(UX): 파일 열기 다이얼로그 단일 진입점 — Ctrl+O 와 헤더 "문서 열기" 버튼이 공유.
  // dialogOpenRef 재진입 가드 + async throw 의 setError 수렴은 기존 Ctrl+O 경로와 동일.
  const openPdfDialog = useCallback(async () => {
    if (dialogOpenRef.current) return;
    dialogOpenRef.current = true;
    try {
      const result = await window.electronAPI.file.openPdf();
      if (!result) return;
      if ('error' in result) {
        useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: translateMainError(result, t('uploader.cannotRead')) });
        return;
      }
      await openDocumentData(result.data, result.name, result.path);
      // QA18(D-LOW): 설정/설치 화면에서 열어도 문서가 보이지 않아 "먹통"으로 오인됐다
      // (파싱은 수행되지만 화면은 그대로 → 사용자가 재드롭 → abort-replace 재파싱).
      useAppStore.getState().setView('main');
    } catch (err) {
      // async 핸들러 내 throw 는 unhandledrejection 이 되어 ErrorBoundary 도 못 잡으므로 setError 로 수렴.
      useAppStore.getState().setError({
        code: 'PDF_PARSE_FAIL',
        message: (err as Error)?.message || t('uploader.cannotRead'),
      });
    } finally {
      dialogOpenRef.current = false;
    }
  }, []);

  // 문서 로드 시 RAG 인덱스를 요약과 병렬로 빌드 (요약 완료까지 기다리지 않음).
  // 이전에는 QaChat이 마운트되는 시점(요약 완료 후)에야 빌드가 시작되어,
  // 사용자가 Q&A를 할 수 있을 때까지 "요약 시간 + 인덱싱 시간"을 모두 대기해야 했음.
  useRagBuilder();

  // session-persistence(module-3): 요약·Q&A·인덱스 변경이 settle 되면 자동 저장.
  useSessionPersistence();

  // 유휴 시점에 markdown 렌더러 지연 청크를 warm — 세션 복원/최초 요약 렌더 시 Suspense fallback
  // 깜빡임(재오픈 첫 화면이 잠깐 원본 텍스트로 보이던 현상) 방지. 초기 페인트 이후에 로드하므로
  // cold-start 부담 없음. requestIdleCallback 미지원 환경은 짧은 setTimeout 으로 폴백.
  useEffect(() => {
    const ric = window.requestIdleCallback;
    if (typeof ric === 'function') {
      const id = ric(() => prefetchMarkdownRenderer());
      return () => window.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(prefetchMarkdownRenderer, 1500);
    return () => clearTimeout(timer);
  }, []);

  // 초기화: 설정 로드 + Ollama 상태 확인
  useEffect(() => {
    let aborted = false;

    const ensureDefaultModels = async (installedModels: string[]) => {
      // R43 F1: 콜론 경계 매칭 — startsWith 는 'gemma3' 가 'gemma3n:e4b' 와 오매칭되어
      // 기본 모델 미설치 상태가 영구히 보정되지 않던 결함.
      // 종전 기본 모델(gemma3)이 깔린 기기는 새 기본 모델을 받지 않는다 — missingInitialModels 참조.
      const missing = missingInitialModels(installedModels);
      if (missing.length === 0) return;

      setBgModelLoading(true);
      // 실패 시에도 직전까지 성공한 모델 목록을 메시지에 포함해 "부분 성공이 실패 토스트에 가려지는"
      // UX 문제를 해결. 예: gemma3 설치 성공 후 nomic-embed-text 실패 시
      // "모델 다운로드 실패: nomic-embed-text — ... (설치 완료: gemma3)"
      // 주의: 선택 설치 모델(OPTIONAL_KOREAN_MODEL)은 INITIAL_INSTALL_MODELS 에 없으므로
      // 여기서 재설치되지 않는다 — 사용자의 첫 설치 선택(미설치)을 존중.
      const succeeded: string[] = [];
      for (const model of missing) {
        if (aborted) return;
        setBgModelSync(t('app.downloadingModel', { model }));
        const result = await window.electronAPI.ollama.pullModel(model);
        if (aborted) return;
        if (result.errorKey === 'pullCancelled') {
          // R44 I-1: 사용자 취소(설치 화면/설정의 취소 버튼이 백그라운드 보정 pull 을 죽인 경우
          // 포함) — 실패 토스트 없이 조용히 중단. 다음 실행 시 ensureDefaultModels 가 재보정.
          setBgModelLoading(false);
          setBgModelSync(null);
          return;
        }
        if (!result.success) {
          if (aborted) return;
          setBgModelLoading(false);
          // 이전 모델이 성공적으로 설치되었을 수 있으므로 store 갱신
          try {
            const partialStatus = await window.electronAPI.ollama.getStatus();
            if (!aborted) setOllamaStatus(partialStatus);
          } catch { /* 무시 */ }
          if (aborted) return;
          // QA36: mainerr.pullFailed 는 "모델 다운로드 실패: {detail}" 로 혼자 서는 문구다 — 아래 문구가 같은 접두를
          // 이미 달므로 사유만 넣는다(통째로 넣으면 "모델 다운로드 실패: … — 모델 다운로드 실패: …").
          const errorMsg = result.errorKey === 'pullFailed' && result.errorParams?.detail
            ? result.errorParams.detail
            : translateMainError(result, t('app.modelDownloadFailDefault'));
          const message = succeeded.length > 0
            ? t('app.modelDownloadFailPartial', { model, error: errorMsg, succeeded: succeeded.join(', ') })
            : t('app.modelDownloadFail', { model, error: errorMsg });
          setBgModelSync(message);
          setTimeout(() => { if (!aborted) setBgModelSync(null); }, 5000);
          return;
        }
        succeeded.push(model);
      }
      if (aborted) return;
      setBgModelLoading(false);
      const updatedStatus = await window.electronAPI.ollama.getStatus();
      if (aborted) return;
      setOllamaStatus(updatedStatus);
      // 받은 기본 모델이 생겼으니, 깔려 있지 않던 설정 모델을 그것으로 맞춘다(아래 init 의 같은 호출 참조).
      const switchedAfterPull = switchToInstalledDefaultModel(updatedStatus.models);
      if (switchedAfterPull) useAppStore.getState().setNotice({ message: modelSwitchedMessage(switchedAfterPull) });
      setBgModelSync(t('app.modelInstallDone'));
      setTimeout(() => { if (!aborted) setBgModelSync(null); }, 3000);
    };

    const init = async () => {
      try {
        // 성능(콜드스타트): 설정 로드와 ollama 상태 조회는 독립적이므로 병렬 — 직렬 워터폴 1왕복 단축.
        const [, status] = await Promise.all([
          useAppStore.getState().loadSettings(),
          window.electronAPI.ollama.getStatus(),
        ]);
        if (aborted) return;
        setOllamaStatus(status);
        const currentSettings = useAppStore.getState().settings;
        if (currentSettings.provider === 'ollama' && (!status.installed || !status.running || status.models.length === 0)) {
          setView('setup');
        } else if (status.running) {
          // 기존 설치는 쓰던 모델(gemma3)을 그대로 쓴다 — 설정을 저장한 적 없는 사용자는 업데이트 뒤
          // 모델이 새 기본값으로 읽히는데 그 모델은 깔려 있지 않다. 받기 전에 먼저 고정한다.
          keepLegacyDefaultModel(status.models);
          // QA36: 설치 마법사는 모델이 하나도 없을 때만 뜬다 — 설정의 모델을 지웠지만 다른 모델은 남은 기기는
          // 여기서 맞추지 않으면 첫 요약이 "모델 미설치" 로 실패한다. 기본 모델이 아직 없으면 null(아래에서 받은 뒤 다시 본다).
          const switchedFrom = switchToInstalledDefaultModel(status.models);
          if (switchedFrom) useAppStore.getState().setNotice({ message: modelSwitchedMessage(switchedFrom) });
          ensureDefaultModels(status.models).catch(() => {
            if (!aborted) setBgModelSync(null);
          });
        }
      } catch {
        if (aborted) return;
        const currentSettings = useAppStore.getState().settings;
        if (currentSettings.provider === 'ollama') {
          setView('setup');
        }
      }
    };
    init();

    return () => { aborted = true; };
  }, [setOllamaStatus, setView]);

  // H3(UX) follow-up: 초기화 시 1회 받은 ollamaStatus 가 갱신되지 않아, 앱 기동 뒤 외부에서
  // Ollama 를 시작/모델 설치하면 요약 버튼이 비활성으로 고착됐다(설정 재진입이 유일 복구).
  // 창이 포커스를 되찾을 때, provider 가 ollama 이고 아직 미준비면 status 를 재조회해 자동 복구한다.
  // 이미 준비됐거나 다른 provider 면 불필요한 IPC 를 피하려 skip. (read-only getStatus)
  useEffect(() => {
    const handleFocus = async () => {
      const { settings: s, ollamaStatus: st } = useAppStore.getState();
      if (s.provider !== 'ollama') return;
      if (st.running && st.models.length > 0) return; // 이미 준비됨 — 재조회 불요
      try {
        const status = await window.electronAPI.ollama.getStatus();
        setOllamaStatus(status);
      } catch { /* 무시 — 다음 focus 에서 재시도 */ }
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [setOllamaStatus]);

  // Main process에서 파일 드롭 수신 (IPC)
  useEffect(() => {
    const unsubscribe = window.electronAPI.onFileDropped(async (file) => {
      // R42 fix: OS 레벨 드래그-드롭(프로덕션 경로)에서 handlePdfData 가 throw 하면 async 콜백의
      // 거부가 unhandledrejection 이 되어 ErrorBoundary 도 못 잡고 배너도 안 뜬다.
      // 글로벌 drop / Ctrl+O 와 동일하게 setError 로 수렴.
      try {
        await openDocumentData(file.data, file.name, file.path);
        // QA18(D-LOW): 설정/설치 화면에서 열어도 문서가 보이지 않아 "먹통"으로 오인됐다
        // (파싱은 수행되지만 화면은 그대로 → 사용자가 재드롭 → abort-replace 재파싱).
        useAppStore.getState().setView('main');
      } catch (err) {
        useAppStore.getState().setError({
          code: 'PDF_PARSE_FAIL',
          message: (err as Error)?.message || t('uploader.cannotRead'),
        });
      }
    });
    return unsubscribe;
  }, []);

  // 자동 업데이트 상태 수신 — main 이 상태 머신을 소유하므로 여기서는 표시용 최소 정보만 보관한다.
  useEffect(() => {
    const applyState = (state: UpdateState): void => {
      setUpdateBanner((prev) => {
        const next = selectUpdateBanner(state);
        // 단계가 바뀌거나 새 버전이 도착하면 "닫아둠"을 해제한다 — 사용자가 available 을 닫은 건
        // 지금 다운로드하지 않겠다는 뜻이지 설치 준비 알림까지 버리겠다는 뜻이 아니다.
        if (shouldResetDismiss(prev, next)) setUpdateBannerDismissed(false);
        return next;
      });
    };
    const unsubscribe = window.electronAPI.update.onStatus(applyState);
    // 설정 패널을 거치지 않고 첫 렌더에서도 현재 상태를 반영(예: 창을 다시 연 경우).
    window.electronAPI.update.getState().then(applyState).catch(() => {});
    return unsubscribe;
  }, []);

  // 글로벌 드래그 앤 드롭: 앱 어디서든 PDF 파일 드롭 가능 (프로덕션 빌드에서 동작)
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const handleDrop = async (e: DragEvent) => {
      e.preventDefault();
      // capture-phase 에서 stopPropagation 해 PdfUploader 의 React onDrop 중복 발화를 차단.
      // (과거: 동일 드롭 이벤트가 글로벌 핸들러 + PdfUploader 에서 두 번 처리되어
      //  100MB arrayBuffer() 중복 할당 + 첫 파싱이 abort-replace 로 즉시 취소됨)
      e.stopPropagation();
      // isParsing 중에도 handlePdfData 가 abort-replace 패턴으로 새 파일을 받도록 허용.
      // isGenerating/isQaGenerating 은 handlePdfData 내부에서 에러 메시지로 차단됨.
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const file = files[0];
      // noUncheckedIndexedAccess: files[0] 은 length 검사 후에도 T|undefined 로 좁혀지지 않음.
      if (!file) return;
      // QA33/Task9: MIME(file.type) 검사는 뺐다 — 드롭된 DOCX 는 브라우저·OS 에 따라 file.type
      // 이 빈 문자열이 되기도 해 오탐 소지가 있다. 내용 기반 판별(§Task 10 sniff)이 진짜
      // 게이트이고, 여기서는 확장자만 본다.
      const isSupported = isSupportedExtension(file.name);
      if (!isSupported) {
        useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: t('uploader.notPdf', { list: SUPPORTED_LABEL }) });
        return;
      }
      // 파일 전체를 arrayBuffer() 로 materialize 하기 전에 크기 + 매직바이트 선검증.
      // 과거: 확장자가 .pdf 로 위장된 100MB 임의 바이너리가 renderer 힙에 전량 로드된 뒤에야
      // pdfjs 에서 거부됐음 — 공격/오조작 모두에서 불필요한 메모리 스파이크 발생.
      if (file.size > MAX_PDF_SIZE_BYTES) {
        useAppStore.getState().setError({
          code: 'PDF_PARSE_FAIL',
          message: t('uploader.fileTooLarge', { size: Math.round(file.size / 1024 / 1024) }),
        });
        return;
      }
      try {
        // Task10 fix round1(Critical 1): 이 검사가 hasPdfMagic 만 봐서, 확장자 검사(:311)를
        // 통과한 .docx 가 여기서 죽어 openDocumentData 에 도달하지 못했다 — "DOCX 개통"이
        // 드래그드롭 경로에서는 거짓이었다. zip 매직도 받아들여 실제 포맷 판별(CFB 포함,
        // 추출기 sniff 포함)은 openDocumentData 의 단일 dispatch 에 맡긴다 — 여긴 순수 쓰레기
        // 바이너리를 전체 materialize 전에 조기 거부하는 것만 목적이다. 32바이트를 읽는다
        // (HWP 3.x 서명 19바이트까지 — CFB 매직은 앞 8바이트).
        // QA34(Medium): CFB 매직도 통과시킨다 — 암호 걸린 OOXML 은 zip 이 아니라 CFB 컨테이너라,
        // 여기서 쓰레기로 보고 "PDF · Word 파일만 지원됩니다" 로 거부하면 document-open.ts 의
        // DOC_ENCRYPTED("암호로 보호된 문서입니다") 안내에 영영 닿지 못했다. 판별(암호 안내)은
        // 여전히 document-open.ts 의 단일 dispatch 가 갖고, 여기는 통과만 시킨다.
        const headerBuf = await file.slice(0, 32).arrayBuffer();
        const header = new Uint8Array(headerBuf);
        // Task9/10: 매직바이트 판정도 document-formats.ts 단일 출처를 쓴다. HWP 3.x 는 document-open 의
        // 미지원 안내(DOC_UNSUPPORTED)로 보내려고 통과시킨다 — 여기서 거부하면 "PDF·… 만 지원" 으로 뭉개진다.
        // ⚠️ App.drop.test.tsx 가 이 조건의 갈래를 실제 DOM 드롭으로 걷는다(E2E 는 IPC 주입이라 못 본다).
        if (!hasPdfMagic(header) && !hasZipMagic(header) && !hasCfbMagic(header) && !hasHwp3Magic(header)) {
          useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: t('uploader.notPdf', { list: SUPPORTED_LABEL }) });
          return;
        }
      } catch {
        useAppStore.getState().setError({ code: 'PDF_PARSE_FAIL', message: t('uploader.cannotRead') });
        return;
      }
      // 다중 파일 드롭 시 첫 번째만 처리함을 알림 (silent drop 방지).
      // v0.18.6 D1 fix: 정보성 notice 로 분리. setError 채널로 보내면 후속 파싱 성공 시
      // pdf-parser 의 setError(null) 이 경고를 즉시 지워 사용자가 못 봤다.
      if (files.length > 1) {
        useAppStore.getState().setNotice({
          message: t('uploader.multipleFiles', { name: file.name }),
        });
      }
      // file.arrayBuffer() 가 실패(OOM, revoked blob 등)할 수 있으므로 try/catch 로 감싼다.
      // isParsing 선제 마킹은 제거 — handlePdfData 가 내부에서 올리고, 실패 시에도 유출 없음.
      try {
        const buffer = await file.arrayBuffer();
        // multi-doc Phase 1 fix: 드롭 File 의 실제 절대경로 사용 (webUtils.getPathForFile).
        // 이전엔 파일명만 전달돼 탭 전환/최근 문서 재오픈 시 원본을 찾지 못했다.
        // 합성 File(경로 없음)은 기존처럼 파일명 fallback — 전환 시 명확한 에러로 안내됨.
        const realPath = window.electronAPI.getPathForFile?.(file) || file.name;
        if (realPath === file.name) {
          console.warn('[tabs] 드롭 파일의 실경로 획득 실패 — 파일명 fallback (전환 시 세션 복원 의존)', file.name);
        }
        await openDocumentData(buffer, file.name, realPath);
        // QA18(D-LOW): 설정/설치 화면에서 열어도 문서가 보이지 않아 "먹통"으로 오인됐다
        // (파싱은 수행되지만 화면은 그대로 → 사용자가 재드롭 → abort-replace 재파싱).
        useAppStore.getState().setView('main');
      } catch (err) {
        useAppStore.getState().setError({
          code: 'PDF_PARSE_FAIL',
          message: (err as Error)?.message || t('uploader.cannotRead'),
        });
      }
    };
    window.addEventListener('dragover', handleDragOver, true);
    window.addEventListener('drop', handleDrop, true);
    return () => {
      window.removeEventListener('dragover', handleDragOver, true);
      window.removeEventListener('drop', handleDrop, true);
    };
  }, []);

  // Ctrl+O: 파일 열기 단축키 — 공유 openPdfDialog 호출(헤더 버튼과 동일 경로).
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'o') {
        e.preventDefault();
        void openPdfDialog();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openPdfDialog]);

  // 테마 적용
  useEffect(() => {
    return applyTheme(theme);
  }, [theme]);

  // <html lang>과 document.title을 UI 언어에 동기화.
  // 접근성(스크린 리더), 브라우저 번역/맞춤법 검사, 창 제목/Alt-Tab 일관성 확보.
  // App.tsx 내에서 store의 `document`가 전역 document를 섀도잉하므로 window.document 사용.
  useEffect(() => {
    window.document.documentElement.lang = uiLanguage;
    window.document.title = tr('app.title');
  }, [uiLanguage, tr]);

  // 한국어 비율은 문서별로 1회만 계산 — 모델 스왑 시 재계산 방지 (3000자 샘플은 저렴하지만
  // 이 값이 effect deps 에 포함되면 불필요한 재실행이 발생)
  const koreanRatio = useMemo(() => {
    if (!document) return 0;
    const sample = document.extractedText.slice(0, 3000);
    const koreanChars = (sample.match(/[\uAC00-\uD7AF]/g) || []).length;
    return koreanChars / Math.max(sample.length, 1);
  }, [document]);

  // PDF 업로드 후 한국어 감지 → 모델 추천
  useEffect(() => {
    if (!document || provider !== 'ollama') {
      setModelHint(null);
      return;
    }

    if (koreanRatio > 0.15) {
      // split(':')[0] 은 input 이 빈 문자열이어도 빈 문자열 한 개 원소를 가진 배열을 반환하지만,
      // noUncheckedIndexedAccess 는 인덱싱 후 string|undefined 로 본다. fallback ''.
      const currentModel = model.split(':')[0] ?? '';
      // R43 F1 동류: startsWith 는 'gemma3n' 이 'gemma3' 추천에 오매칭 — 베이스명 정확 일치로 판정.
      // R45: 추천 목록이 태그 포함 항목('qwen3.5:4b')을 가지므로 양쪽 모두 베이스명으로 비교.
      const isKoreanModel = KOREAN_RECOMMENDED_MODELS.some(
        (m) => currentModel === (m.split(':')[0] ?? m),
      );
      // M1(UX): dismiss 영속화 — 이전엔 deps 변경으로 effect 가 재실행되면 닫은 배너가 다시
      // 떠서 의도적으로 비한글 모델을 고른 사용자에게 반복 노출됐다. (document, model) 조합별로
      // 닫음을 기록해 같은 조합에선 재출현하지 않도록 한다(모델/문서 변경 시엔 다시 평가).
      const hintKey = `${document.id}:${model}`;
      if (!isKoreanModel && !dismissedModelHintRef.current.has(hintKey)) {
        setModelHint(
          tr('app.modelHint', { model, recommended: KOREAN_RECOMMENDED_MODELS.join(', ') }),
        );
      } else {
        setModelHint(null);
      }
    } else {
      setModelHint(null);
    }
  }, [document, provider, model, uiLanguage, tr, koreanRatio]);

  // a11y M5: 설정/설치 뷰로 전환 시 포커스를 새 뷰 컨테이너로 이동(키보드/SR 사용자가 body 에
  // 표류하지 않도록), 메인으로 복귀 시 트리거(⚙️)로 포커스 반환.
  useEffect(() => {
    const prev = prevViewRef.current;
    if (view === 'settings' || view === 'setup') {
      altViewRef.current?.focus();
    } else if (prev === 'settings' || prev === 'setup') {
      settingsBtnRef.current?.focus();
    }
    prevViewRef.current = view;
  }, [view]);

  // QA10(A-LOW): 요약 뷰어 접기(false→true) 시 포커스 표류 방지. SummaryViewer(✕ 버튼 포함)가
  // 언마운트되며 block-2 가 렌더되므로, 재진입("요약 보기") 버튼으로 포커스를 넘긴다(없으면 메인
  // 컨테이너). 접힘 상태의 매 렌더가 아니라 전이 시점에만 이동(M5 뷰 전환 패턴과 대칭).
  useEffect(() => {
    const prev = prevCollapsedRef.current;
    prevCollapsedRef.current = summaryCollapsed;
    if (!prev && summaryCollapsed && document) {
      // QA18(D-LOW): altViewRef 는 setup/settings 의 <main> 에만 붙어 main 뷰에서는 항상
      // null 이라 폴백이 죽어 있었다 — 첫 토큰 도착 전 ✕ 로 접으면(hasSummary=false 라
      // "요약 보기" 버튼 미렌더) 두 ref 모두 null 이 되어 포커스가 body 로 유실됐다.
      // 실제 메인 컨테이너를 최종 폴백으로 사용한다.
      (viewSummaryBtnRef.current ?? altViewRef.current ?? mainViewRef.current)?.focus();
    }
  }, [summaryCollapsed, document]);

  // H3(UX): 요약 시작 전 백엔드 사전 체크 — ollama provider 인데 미실행이거나 설치된 모델이
  // 없으면 요약 버튼을 비활성화하고 "설정 열기" 경로를 제시한다. 클릭→실패→재설정의 헛수고를 방지.
  // (claude/openai/gemini 키 확인은 비동기라 여기선 제외 — 클릭 시점 에러가 backstop)
  const ollamaNotReady = provider === 'ollama'
    && (!ollamaStatus.running || ollamaStatus.models.length === 0);

  if (view === 'setup') {
    return (
      // a11y L4/M5: 랜드마크 + 전환 시 포커스 수신(tabIndex={-1}).
      <main ref={altViewRef} tabIndex={-1} className="h-screen bg-white dark:bg-gray-900 outline-none">
        <OllamaSetupWizard />
      </main>
    );
  }

  if (view === 'settings') {
    return (
      <main ref={altViewRef} tabIndex={-1} className="h-screen bg-white dark:bg-gray-900 overflow-y-auto outline-none">
        <SettingsPanel />
      </main>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-white dark:bg-gray-900">
      {/* Header */}
      <header className="flex items-center justify-between px-4 py-3 border-b dark:border-gray-700">
        <h1 className="flex items-center gap-2 text-lg font-bold text-gray-800 dark:text-white">
          <img src={logoImg} alt={tr('app.logo')} className="w-6 h-6 rounded" />
          {tr('app.title')}
        </h1>
        <div className="flex items-center gap-2">
          {/* H2(UX): 헤더에 상시 노출되는 문서 열기 버튼 — 기존엔 전역 열기 진입점이 Ctrl+O(비가시)뿐이었다. */}
          <button
            onClick={() => void openPdfDialog()}
            className="px-2.5 py-1.5 text-sm rounded border dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors text-gray-700 dark:text-gray-200"
            title={tr('app.openPdfHint')}
            aria-label={tr('app.openPdf')}
          >
            📂 {tr('app.openPdf')}
          </button>
          {/* M2(UX): 생성 중에도 설정을 열 수 있다 — 테마/언어 등 렌더러 전용 변경은 즉시 안전.
              AI 백엔드 정의 항목(provider/model/URL/청크)은 SettingsPanel 이 생성 중 게이트한다.
              파싱 중에는 문서 전환 전이라 잠시 차단. */}
          <button
            ref={settingsBtnRef}
            onClick={() => setView('settings')}
            disabled={isParsing}
            className="p-2 rounded hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            title={tr('app.settings')}
            aria-label={tr('app.settings')}
          >
            {/* aria-label 이 접근성 이름을 대체하므로 아이콘은 장식이다 — 의도를 명시한다. */}
            <span aria-hidden="true">⚙️</span>
          </button>
        </div>
      </header>

      {/* multi-doc Phase 1: 열린 문서 탭바 (열린 문서 없으면 자체적으로 숨김) */}
      <TabBar />

      {/* 자동 업데이트 알림 — 설정 패널에 들어가지 않아도 새 버전을 인지하고 처리할 수 있게.
          role="status": 사용자가 요청하지 않은 알림이므로 polite(다른 배너들과 동형).
          available(승인 대기) / downloading(진행) / downloaded(설치 대기) 세 단계를 모두 띄운다.
          다운로드는 여전히 버튼을 눌러야 시작되고(종량제 보호), 설치도 승인이 필요하다. */}
      {/* QA19(D-LOW): 버전 문자열이 비어도(피드 이상) 알림 자체는 떠야 한다 — 문구만 폴백. */}
      {updateBanner && !updateBannerDismissed && (
        <div
          role="status"
          className={updateBanner.kind === 'downloaded'
            ? 'flex items-center gap-3 px-4 py-2 bg-green-50 dark:bg-green-900/20 border-b border-green-200 dark:border-green-800 text-sm text-green-700 dark:text-green-400'
            : 'flex items-center gap-3 px-4 py-2 bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 text-sm text-blue-700 dark:text-blue-300'}
        >
          <span className="flex-1 min-w-0 truncate">
            {updateBanner.kind === 'available' && (updateBanner.version
              ? tr('update.available', { version: updateBanner.version })
              : tr('update.availableNoVersion'))}
            {updateBanner.kind === 'downloading' && tr('update.downloading', { percent: updateBanner.percent })}
            {updateBanner.kind === 'installing' && tr('update.installing')}
            {/* QA23: 설치 시도가 실패해도 status 는 downloaded 라 배너 문구가 그대로였다 —
                실패가 완전 무음이 되지 않도록 사유를 앞에 붙인다. */}
            {updateBanner.kind === 'downloaded' && (updateBanner.errorKey
              ? translateMainError({ errorKey: updateBanner.errorKey }, tr('update.errorGeneric'))
              : (updateBanner.version
                ? tr('update.bannerReady', { version: updateBanner.version })
                : tr('update.bannerReadyNoVersion')))}
            {updateBanner.kind === 'error'
              && translateMainError({ errorKey: updateBanner.errorKey ?? undefined }, tr('update.errorGeneric'))}
          </span>
          {(updateBanner.kind === 'available'
            // QA23(A-MED): 실패 상태에서도 재시도 버튼을 남긴다 — canDownload 가 일부러 열어둔
            // 재시도 경로의 유일한 메인 화면 진입점이 사라지면 다시 설정을 열어야 한다.
            || (updateBanner.kind === 'error' && updateBanner.canRetryDownload)) && (
            <button
              type="button"
              // 다운로드는 앱을 종료시키지 않고 백그라운드로 받기만 하므로 작업 중에도 허용한다
              // (설치만 파괴적 조작이라 게이트 대상).
              onClick={() => { void window.electronAPI.update.download(); }}
              className="shrink-0 px-3 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors"
            >
              {updateBanner.kind === 'error' ? tr('update.retryBtn') : tr('update.downloadBtn')}
            </button>
          )}
          {updateBanner.kind === 'downloaded' && (
            <button
              type="button"
              onClick={() => { void window.electronAPI.update.install(); }}
              // QA19(A-MED): 설치는 앱을 종료시켜 진행 중인 요약·Q&A 를 폐기한다. 설정의 세션
              // 삭제와 동일 등급의 파괴적 조작이므로 생성 중에는 막는다(이전엔 무게이트라
              // 요약 도중 클릭 한 번으로 무경고 소실됐다).
              disabled={updateInstallBusy}
              title={updateInstallBusy ? tr('update.installBlockedBusy') : undefined}
              className="shrink-0 px-3 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {tr('update.installBtn')}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setUpdateBannerDismissed(true);
              // 배너가 사라지면 포커스가 body 로 표류한다 — 헤더의 설정 버튼으로 되돌린다.
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => settingsBtnRef.current?.focus());
              }
            }}
            aria-label={tr('update.bannerDismiss')}
            // QA19(D-LOW): green-500 on green-50 은 2.2:1 로 대비 미달 — 본문과 같은 농도로.
            className={updateBanner.kind === 'downloaded'
              ? 'shrink-0 text-green-700 dark:text-green-400 hover:text-green-900 dark:hover:text-green-200'
              : 'shrink-0 text-blue-700 dark:text-blue-300 hover:text-blue-900 dark:hover:text-blue-100'}
          >
            ✕
          </button>
        </div>
      )}

      {/* 백그라운드 모델 다운로드 알림 — role="status": 진행/완료를 SR 에 polite 통지(a11y M1) */}
      {bgModelSync && (
        <div role="status" className="flex items-center gap-2 px-4 py-2 bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 text-sm text-blue-700 dark:text-blue-400">
          {bgModelLoading && (
            <svg aria-hidden="true" className="animate-spin h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          )}
          <span>{bgModelSync}</span>
        </div>
      )}

      {/* QA18(D-MED): 문서가 이미 열린 상태에서 새 PDF 를 열면(헤더 📂 / Ctrl+O / 드래그드롭,
          또는 세션 없는 탭 전환의 재파싱) PdfUploader 가 마운트돼 있지 않아 진행 표시도 취소
          버튼도 전혀 없었다. 화면은 이전 문서 그대로인데 ⚙️·탭·＋ 가 모두 비활성이라 "앱이
          멈춘 것"처럼 보였고, 스캔 PDF 의 OCR 이면 수 분간 취소조차 불가능했다.
          role="status" — 진행 상황을 SR 에 polite 통지(bgModelSync 배너와 동형). */}
      {isParsing && (document || hasSummary) && (
        <div role="status" className="flex items-center gap-3 px-4 py-2 bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 text-sm text-blue-700 dark:text-blue-400">
          <svg aria-hidden="true" className="animate-spin h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <span className="flex-1 min-w-0 truncate">
            {ocrProgress
              ? `${t('uploader.ocrProgress')} (${ocrProgress.current} / ${ocrProgress.total})`
              : t('uploader.reading')}
          </span>
          <button
            type="button"
            onClick={() => cancelDocumentParse()}
            className="shrink-0 px-3 py-1 text-xs bg-red-500 text-white rounded hover:bg-red-600 transition-colors"
            aria-label={t('uploader.cancelParse')}
          >
            {t('uploader.cancelBtn')}
          </button>
        </div>
      )}

      {/* Main Content — tabIndex={-1}: 프로그램적 포커스 폴백 대상(QA18 D-LOW), 탭 순서엔 미포함 */}
      {/* QA32(A-4): flex 컬럼 + min-h-0. 종전에는 블록 컨테이너였고 SummaryViewer 가 `h-full`
          (=이 박스의 100%)이라, 위의 error/notice 배너가 뜨면 콘텐츠가 `배너 + 100%` 가 되어
          패널 하단이 가시 영역 **아래**로 내려갔다. 그 상태에서 패널 기준으로 뜨는 복사 토스트는
          접힌 영역에 그려져 보이지 않는다(배너 ≈76px > 토스트 ≈36px). 토스트는 증상이고, 선행
          문제는 배너가 있을 때 문서 뷰가 화면 밖으로 밀리는 것 자체다 — 여기서 함께 닫는다. */}
      <main ref={mainViewRef} tabIndex={-1} className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col focus:outline-none">
        {/* 에러 표시 — role="alert"(assertive): 모든 작업 실패의 단일 채널이므로 SR 즉시 통지(a11y H1) */}
        {error && (
          <div role="alert" className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg flex items-start justify-between">
            <p className="text-red-700 dark:text-red-400 text-sm">{error.message}</p>
            <div className="flex items-start gap-2 ml-2 shrink-0">
              {/* QA29(C-3): 스트림이 환경 이유로 끊기면 이미 받은 본문이 화면에만 남고 디스크에
                  닿지 못했다(setSummary 미호출 → summaryStreamComplete false → 자동저장 게이트 차단).
                  자동 커밋은 QA12 의 "생성 중 skip 과 구분" 원칙을 깨므로 **사용자 승인 경로**만 연다.
                  제안이 유효하지 않으면(새 run 진행·문서 교체) 훅이 null 을 반환해 버튼이 사라진다. */}
              {(() => {
                const recovery = getPartialRecovery();
                if (!recovery) return null;
                return (
                  <button
                    onClick={() => { if (recovery.commit()) setError(null); }}
                    className="px-2 py-1 text-xs rounded bg-red-600 text-white hover:bg-red-700 transition-colors"
                  >
                    {recovery.label}
                  </button>
                );
              })()}
              <button
                onClick={() => setError(null)}
                className="text-red-400 hover:text-red-600 dark:hover:text-red-300"
                aria-label={tr('app.closeError')}
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* v0.18.6 D1: 정보성 notice (에러와 분리). 다중 파일 드롭 등 silent-drop 알림용. */}
        {notice && (
          <div role="status" className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg flex items-start justify-between">
            <p className="text-amber-700 dark:text-amber-400 text-sm">{notice.message}</p>
            <button
              onClick={() => setNotice(null)}
              className="text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 ml-2 shrink-0"
              aria-label={tr('common.close')}
            >
              ✕
            </button>
          </div>
        )}

        {/* 1) PDF 미업로드: 업로드 영역 + 최근 문서 목록 */}
        {!document && !hasSummary && (
          <>
            <PdfUploader />
            <GlobalSearch />
            <CollectionsList />
            <RecentDocuments />
          </>
        )}

        {/* 모델 추천 알림 */}
        {modelHint && !isGenerating && (
          <div role="status" className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg flex items-start justify-between">
            <p className="text-amber-700 dark:text-amber-400 text-sm">{modelHint}</p>
            <button
              onClick={() => {
                // M1: 닫음을 (document, model) 조합으로 기록해 같은 조합 재출현 차단.
                if (document) dismissedModelHintRef.current.add(`${document.id}:${model}`);
                setModelHint(null);
              }}
              className="text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 ml-2 shrink-0"
              aria-label={tr('common.close')}
            >
              ✕
            </button>
          </div>
        )}

        {/* 2) PDF 업로드 완료, 요약 대기(또는 요약 접힘): 파일 정보 + 재진입/요약 유형 + 시작 버튼.
            H1: summaryCollapsed 시에도 이 화면을 보여 접힌 요약+Q&A 로 재진입하게 한다. */}
        {document && !isGenerating && (!hasSummary || summaryCollapsed) && (
          <div className="flex flex-col items-center gap-6">
            <div className="w-full flex items-center justify-between px-4 py-3 bg-gray-100 dark:bg-gray-800 rounded-lg">
              <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
                📎 {document.fileName} ({formatUnitCount(document.pageCount, document.unitKind ?? 'page', 'short')})
                {document.isOcr && (
                  <span className="ml-2 px-1.5 py-0.5 text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 rounded">
                    OCR
                  </span>
                )}
              </span>
              <button
                onClick={() => {
                  // multi-doc Phase 1: 탭 닫기와 일원화 — 탭 목록에서도 제거하고
                  // 이웃 탭 전환/업로드 화면 복귀를 closeTab 이 일관되게 처리.
                  if (document) void closeTab(document.filePath);
                }}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-sm"
                aria-label={tr('app.removeFile')}
              >
                {tr('app.otherFile')}
              </button>
            </div>

            {/* H1: 접힌 요약(완료/부분)이 있으면 재진입을 1순위로. 뷰어 복귀는 백엔드 불필요. */}
            {hasSummary && (
              <button
                ref={viewSummaryBtnRef}
                onClick={() => setSummaryCollapsed(false)}
                className="px-6 py-3 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-lg font-medium transition-colors"
              >
                {tr('app.viewSummary')}
              </button>
            )}

            <SummaryTypeSelector />

            {/* H3: ollama 미가용 사전 경고 + 설정 진입 링크 */}
            {ollamaNotReady && (
              <div className="w-full p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-amber-700 dark:text-amber-400 flex items-center justify-between gap-2">
                <span><span aria-hidden="true">⚠️</span> {tr('app.ollamaNotReady')}</span>
                <button
                  onClick={() => setView('settings')}
                  className="underline shrink-0 hover:text-amber-900 dark:hover:text-amber-200"
                >
                  {tr('app.openSettings')}
                </button>
              </div>
            )}

            {/* QA20(C-MED, 데이터손실): isParsing 중 비활성 — 새 PDF 파싱(재파싱 포함)이 끝나면
                store 의 document 가 교체되면서 그 사이 시작된 요약이 저장 없이 폐기된다. 훅
                (useSummarize)의 진입 가드가 진실의 원천이고 여기는 그 상태를 시각화한다
                (TabBar/⚙️ 가 이미 isParsing 을 비활성 조건에 포함하는 것과 대칭). */}
            <button
              onClick={() => { setSummaryCollapsed(false); handleSummarize(); }}
              disabled={ollamaNotReady || isParsing}
              className={hasSummary
                ? 'px-4 py-2 text-sm bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
                : 'px-6 py-3 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed'}
            >
              {hasSummary ? tr('app.reSummarize') : tr('app.startSummary')}
            </button>
          </div>
        )}

        {/* 3) 요약 진행 중 또는 완료: 결과 뷰어 (H1: 접힌 상태면 숨김) */}
        {(isGenerating || hasSummary) && !summaryCollapsed && (
          // flex-1 min-h-0: 남는 공간만 차지한다(배너가 있으면 그만큼 줄어든다). `h-full` 이면
          // 배너 높이만큼 넘쳐 패널 하단이 가시 영역 밖으로 나간다 — 위 <main> 주석 참조.
          <div className="flex-1 min-h-0">
            <SummaryViewer onAbort={handleAbort} />
          </div>
        )}
      </main>

      {/* Status Bar */}
      <StatusBar />
    </div>
  );
}
