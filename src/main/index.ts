import { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, screen, session, Menu } from 'electron';
// 자동 업데이트: electron-updater 는 main 전용(production dependency 로 asar 에 동봉된다 —
// electron-builder 는 files 패턴과 무관하게 production 의존성을 수집한다).
import { autoUpdater } from 'electron-updater';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
// R38 P1-2: sync `fs` 는 API 키 저장 로직과 함께 api-keys-store.ts 로 이동. 본 파일은 fsp 만 사용.
import fsp from 'fs/promises';
// 동기 확인이 필요한 유일한 지점 — updater 의 설치 직전 인스톨러 실재 확인(deps 로 주입).
import { existsSync, readFileSync, rmSync } from 'fs';
import { randomUUID } from 'crypto';
import { OllamaManager } from './ollama-manager';
import { isOllamaVisionModel, pickOllamaVisionModel } from './vision-model';
import { decideCloseAction, selectFlushTargets } from './window-flush-policy';
import { computeDefaultWindowSize, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT } from './window-size';
import { createUpdaterService, type UpdaterService } from './updater';
import { AUTO_CHECK_STARTUP_DELAY_MS, isInstallerUsable, type PendingUpdateLike } from './update-policy';
// QA29(D-1): 인스톨러 관측(크기 + 선두 매직)은 fs 를 주입받는 별도 모듈로 분리됐다. 여기 인라인
// 함수로 두었을 때는 export 조차 되지 않아 소스 토큰 스캔 외에는 어떤 테스트도 볼 수 없었다.
import { probeInstaller } from './installer-probe';
import type { UpdateState } from '../shared/update-types';
import { generate, abortGenerate, abortAllRequests, checkAvailability, analyzeImage, analyzeImageForOcr, generateEmbeddings, checkEmbeddingAvailability, cleanupAiService, registerEmbedRequest, unregisterEmbedRequest, GEMINI_EMBED_MODEL } from './ai-service';
import { MAX_PDF_SIZE_BYTES, isLocalhostHost, isValidOllamaUrl, UPDATER_CACHE_DIR_NAME } from '../shared/constants';
// Task 9: 진입 게이트(드롭 URL·다이얼로그 필터·재읽기)가 확장자를 각자 알고 있던 것을
// document-formats.ts 단일 출처로 모은다.
import { isSupportedExtension, DIALOG_FILTERS, SUPPORTED_LABEL } from '../shared/document-formats';
import { validateSettingValue } from './settings-validate';
// v0.18.19 patch R34 P2: settings 키 단일 출처. 이전엔 본 파일 두 곳에 별도 리터럴이 있었고
// R33 Surface 4 P3 가 drift 가드 부재를 지적. settings-keys.ts 가 양쪽을 derive 함.
import { VALID_SETTINGS_KEYS, VALID_SETTINGS_KEYS_SET } from './settings-keys';
// v0.18.22 Top5 #3: loadSettings/saveSettings 를 순수 파일 I/O 모듈로 분리하여 단위 테스트
// 가능성 확보. 동일 로직을 electron 의존성 없이 fs 모킹 기반으로 검증한다.
import { loadSettings as _loadSettings, saveSettings as _saveSettings } from './settings-store';
// R38 P1: IPC 입력 검증 로직을 순수 모듈로 분리 (ps-quote/settings-store 와 동일 패턴).
// 이전엔 핸들러 클로저에 인라인돼 electron 의존 때문에 행위 검증이 불가했고 ipc-contract.test 가
// 소스 텍스트 정규식으로만 가드했다. 본 import 로 ipc-validators.test 가 행위를 직접 검증한다.
import {
  VALID_PROVIDERS,
  isValidProvider,
  isValidModelName,
  isValidRequestId,
  isValidOllamaBaseUrl,
  validateImageBase64,
  validateEmbedTexts,
  validateEmbeddings,
  validateGenerateRequest,
} from './ipc-validators';
// R38 P1-2: API 키 암호화 저장/캐시/prototype-pollution 가드를 순수 모듈로 분리.
// safeStorage 를 주입받아 electron-free 가 되어 api-keys-store.test 가 fs 모킹으로 검증한다.
import { ApiKeyStore } from './api-keys-store';
// session-persistence (module-2): 세션·인덱스 캐싱 영속화. sessionsDir 주입으로 electron-free.
import {
  readSession,
  readSessionMeta,
  writeSession,
  patchSession,
  mergeSessionSummary,
  touchSession,
  deleteSession,
  clearAll as clearAllSessions,
  listSessions,
  sessionStats,
  isValidDocHash,
  reconcileSessions,
} from './session-store';
// 전체 문서 키워드 검색(순수). session:search 핸들러가 각 세션 본문을 읽어 위임한다.
import { searchPersistedSession, rankSearchResults, toSearchableMeta, MIN_QUERY_LENGTH } from './session-search';
// QA29(C-4): 전체 검색의 세션 팬아웃 캡 + 세션 사이 이벤트 루프 양보.
import { mapWithConcurrency, SESSION_FANOUT_LIMIT } from './async-pool';
import type { SessionSaveMeta, GlobalSearchResult, SemanticSearchResponse } from '../shared/session-types';
import { runSemanticSearch } from './semantic-search';
// multi-doc Phase 3 (module-1): 컬렉션 영속화. collectionsFile 주입으로 electron-free.
import { listCollections, saveCollection, deleteCollection, touchCollection } from './collections-store';
// QA34(High): 개명 이전 userData 의 1회성 이전 + 옛 업데이터 캐시 정리.
import { migrateLegacyUserData, removeLegacyUpdaterCache, LEGACY_APP_DIR_NAME } from './userdata-migration';

// 전역 에러 핸들러: unhandled rejection/exception으로 인한 무음 크래시 방지
process.on('unhandledRejection', (reason) => {
  console.error('[Main] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[Main] Uncaught Exception:', error);
});

// R45(E2E): Playwright 스모크 테스트 격리용 userData 오버라이드 — 테스트 러너가 임시
// 디렉토리를 주입해 실사용자의 settings.json/sessions/api-keys.enc 를 오염시키지 않는다.
// 아래 settingsPath/sessionsDir 등 모듈 상수가 userData 를 읽기 전에 실행돼야 하므로 최상단 배치.
// 일반 실행에는 영향 없음(env 미설정 시 no-op).
if (process.env.DOC_ANALYZER_USER_DATA) {
  app.setPath('userData', process.env.DOC_ANALYZER_USER_DATA);
}

const ollamaManager = new OllamaManager();

// electron-store는 ESM 전용이므로 JSON 파일로 직접 관리
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
// session-persistence: 세션 저장 루트. docHash 화이트리스트로 traversal 차단(session-store).
const sessionsDir = path.join(app.getPath('userData'), 'sessions');
// multi-doc Phase 3: 컬렉션 영속화 단일 파일(멤버 docHash 참조 목록).
const collectionsFile = path.join(app.getPath('userData'), 'collections.json');
// 기본 설정값 (src/renderer/types/index.ts의 DEFAULT_SETTINGS와 동기화 필요)
const defaultSettings = {
  provider: 'ollama',
  model: 'gemma4:e2b',
  ollamaBaseUrl: 'http://localhost:11434',
  theme: 'system',
  uiLanguage: 'ko',
  defaultSummaryType: 'full',
  maxChunkSize: 4000,
  enableImageAnalysis: true,
  enableOcrFallback: true,
  summaryLanguage: 'ko',
  customSummaryTemplates: [],
  enableAnswerVerification: true,
  persistSessions: true,
  autoCheckUpdates: true,
} as const;

// R34 P2: VALID_SETTINGS_KEYS_SET 은 settings-keys.ts 에서 import (단일 출처).

// 첫 실행(설정 파일 부재 또는 해당 키 미저장) 시 OS 로캘 기반 언어 기본값 — ko 계열 로캘이
// 아니면 UI/요약 언어 모두 en. 기존 사용자의 저장된 설정은 _loadSettings 의 spread 순서상
// 항상 우선하므로 영향 없음. app.getLocale() 은 ready 이후에만 유효하나 loadSettings 는
// IPC 핸들러 경유로만 호출되므로 안전. 실패 시 기존 기본값(ko) 유지.
function localeAwareDefaults(): Record<string, unknown> {
  let lang: 'ko' | 'en' = 'ko';
  try {
    // R43 F6: prefix 'ko' 는 'kok'(콘칸어) 로캘과 오매칭 — 정확히 ko 또는 ko-* 만 한국어 판정
    const loc = app.getLocale().toLowerCase();
    lang = (loc === 'ko' || loc.startsWith('ko-')) ? 'ko' : 'en';
  } catch { /* getLocale 실패 시 ko 유지 */ }
  return { ...defaultSettings, uiLanguage: lang, summaryLanguage: lang };
}

async function loadSettings(): Promise<Record<string, unknown>> {
  // R43 F5: 레거시 가드 — uiLanguage 는 저장돼 있지만 summaryLanguage 키가 도입 전이라 파일에
  // 없는 사용자(v0.16 이전 마지막 저장)가 비-ko 로캘 OS 에서 요약 언어만 묵시적으로 en 으로
  // 바뀌는 회귀 차단. 저장된 UI 언어를 따른다.
  //
  // QA30(C-10): 종전에는 이 판정을 위해 **settings.json 을 한 번 더 읽었다**(merge 결과로는 키
  // 출처를 구분할 수 없어서). 그런데 loadSettings 는 요약 청크마다·임베딩 배치마다·Vision/OCR
  // 페이지마다 호출되는 핫패스라, 파일 하나를 매 호출 두 번 읽고 있었다(실측: ai:generate 1회당
  // readFile 2회 → 20청크 요약 40회, 200페이지 OCR 400회 이상). 성능보다 중요한 것은 **EBUSY
  // 노출 창을 정확히 2배로 넓힌다**는 점이다 — C-5·C-6 이 고치는 "AV 가 순간 잠그면 요약이 fs
  // 에러로 죽는다" 의 도달 확률을 이 중복 읽기가 직접 키웠다. settings-store 가 파싱하면서 원본
  // 키 목록을 넘겨주므로(onRawKeys) 재독이 필요 없다 — 읽기는 호출당 1회다.
  const raw = { keys: null as string[] | null };
  const settings = await _loadSettings(
    settingsPath, localeAwareDefaults(), VALID_SETTINGS_KEYS_SET, validateSettingValue,
    (keys) => { raw.keys = keys; },
  );
  // keys 가 null 이면 파일 부재/손상/일시 I/O 오류 — 판단 불가이므로 로캘 기본값 유지(종전 동일).
  if (raw.keys && raw.keys.includes('uiLanguage') && !raw.keys.includes('summaryLanguage')) {
    // R44: 값 검증 — 손으로 망가진 파일의 임의 uiLanguage 가 summaryLanguage 로 전파되지 않도록
    const ui = settings.uiLanguage;
    if (ui === 'ko' || ui === 'en') settings.summaryLanguage = ui;
  }
  return settings;
}

async function saveSettings(settings: Record<string, unknown>): Promise<void> {
  return _saveSettings(settingsPath, settings);
}

/**
 * 메인 창 생성 + 수명주기 배선(close 인터셉트·권한·네비게이션 가드·드롭 처리).
 *
 * QA23: `export` 는 **테스트를 위해서다**. QA16→17→18 세 사이클 연속으로 데이터 손실이 난 곳이
 * 바로 이 합성 층(순수 판정 → 부작용 매핑)인데, 순수 모듈(window-flush-policy)은 100% 커버돼도
 * "그 판정을 preventDefault/destroy/표식에 올바르게 연결했는가" 는 어떤 테스트도 보지 않았다.
 */
export function createWindow(): BrowserWindow {
  // 기본 크기는 화면 작업영역에서 산출한다(window-size.ts). 고정 1000×1200 은 큰 모니터에서
  // 지나치게 좁고, 노트북(작업영역 높이 816 등)에서는 화면 밖으로 나가 아래쪽이 잘렸다.
  const { width, height } = computeDefaultWindowSize(screen.getPrimaryDisplay().workAreaSize);
  const win = new BrowserWindow({
    width,
    height,
    center: true,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
    title: '',
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // 권한 요청 — 기본 거부(카메라/마이크/지오로케이션 등).
  // 예외: clipboard write — SummaryViewer 의 "복사" 버튼이 navigator.clipboard.writeText 를
  // 사용하므로 차단되면 회귀가 발생한다. read 는 불필요 → 거부.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => {
    if (permission === 'clipboard-sanitized-write') {
      cb(true);
      return;
    }
    cb(false);
  });
  // v0.17.7 (Hardening 3): permission.query() 를 통한 capability probing 차단
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'clipboard-sanitized-write';
  });

  // 비패키징(dev/preview) 한정: 렌더러 콘솔(warning/error)을 터미널로 포워딩 —
  // DevTools 없이도 [tabs] 등 진단 로그를 실행 터미널에서 바로 확인할 수 있게 한다.
  // Electron 41 신 시그니처: 단일 이벤트 객체(event.level 은 문자열 'warning'|'error'…).
  // 구 `(event, level:number, message)` 콜백은 deprecation 경고를 띄우므로 사용 안 함.
  if (!app.isPackaged) {
    win.webContents.on('console-message', (event) => {
      if (event.level === 'warning' || event.level === 'error') {
        console.log(`[renderer:${event.level}] ${event.message}`);
      }
    });
  }

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
    // 패키징 빌드에서만 DevTools 접근 차단 — preview(비패키징 loadFile)는 진단을 위해 허용
    if (app.isPackaged) {
      win.webContents.on('devtools-opened', () => {
        win.webContents.closeDevTools();
      });
    }
  }

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error('Failed to load:', errorCode, errorDescription);
  });

  // QA7(B-MED): 렌더러 새로고침(Ctrl+R)/크래시 시 in-flight AI 요청을 abort — 그러지 않으면
  // main 의 generate/embed/vision HTTP 가 끝까지 진행돼 클라우드 토큰이 낭비되고(safeSend 는
  // win.isDestroyed() 만 보는데 새로고침 시 win 은 유지됨), activeRequests 가 10분 TTL 까지 잔존한다.
  // 새 렌더러는 fresh store 라 이 요청들을 재개할 수 없는 orphan 이므로 전량 취소가 정확.
  let renderCrashReloads = 0;
  win.webContents.on('render-process-gone', (_event, details) => {
    const n = abortAllRequests();
    if (n > 0) console.log(`[ai] render-process-gone → aborted ${n} in-flight request(s)`);
    // QA16(C-LOW): 크래시(OOM·GPU 결함 등)는 abort 만 하면 빈 화면 dead-end 라 사용자가 앱을
    // 강제종료해야 했다. clean-exit(정상 teardown)이 아니면 창을 리로드해 복구하되, 크래시 루프
    // 폭주는 창당 상한(3회)으로 차단.
    if (details.reason !== 'clean-exit' && !win.isDestroyed() && renderCrashReloads < 3) {
      renderCrashReloads++;
      win.webContents.reload();
    }
  });
  // 메인 프레임 네비게이션(새로고침 포함) 시작 시 abort. 최초 로드도 발화하나 그 시점엔
  // activeRequests 가 비어 no-op — did-start-navigation 은 same-document(앵커 등)에선 안 끊도록 가드.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) abortAllRequests();
  });

  // will-navigate 와 별개로 will-redirect 도 차단 — 서버측 HTTP 리다이렉트로 인한
  // 원치 않는 네비게이션 방지.
  // 프로덕션 빌드에서는 ELECTRON_RENDERER_URL 가 undefined → 기존 코드의
  // `url.startsWith('')` 이 항상 true 가 되어 방어가 무력화되던 버그를 수정.
  const devRendererUrl = process.env['ELECTRON_RENDERER_URL'];
  // v0.18.19 patch R32 P3: file:// re-navigation 을 무조건 허용하지 않는다. 패키지 빌드의
  // 정상 진입점은 단일 index.html 이라, 정확히 그 URL 만 통과시키고 임의의 file:// 타겟은
  // 차단한다 (Surface 2 P4). 현재 외부 URL 을 로드하는 경로는 없어 reachability 가 낮지만
  // defense-in-depth.
  //
  // R34 P1 (R33 회귀 fix): 이전 구현은 `file://${path}` (2 슬래시) 로 만들었는데 Electron 의
  // 실제 loadFile() URL 은 `file:///${path}` (3 슬래시, RFC 8089) 라 `===` 비교가 항상 false.
  // `pathToFileURL().href` 로 정확한 표준 file URL 을 만들어 비교. Windows 의 소문자 드라이브,
  // UNC, 백슬래시 정규화도 함께 처리됨.
  const packagedRendererUrl = app.isPackaged
    ? pathToFileURL(path.join(__dirname, '../renderer/index.html')).href
    : null;
  win.webContents.on('will-redirect', (event, url) => {
    if (!app.isPackaged && devRendererUrl && url.startsWith(devRendererUrl)) return;
    if (packagedRendererUrl && url === packagedRendererUrl) return;
    event.preventDefault();
  });

  // 파일 드롭 시 file:// 탐색 차단 → 대신 IPC로 파일 데이터 전달 (비동기)
  let dropAbortController: AbortController | null = null;
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    // fix-round1(item5): decodeURIComponent 는 손상된 퍼센트 인코딩(예: `%.pdf`)에 URIError 를
    // 던진다 — try 밖에 있으면 동기 Electron 리스너 밖으로 던져져 process 의 uncaughtException
    // 이 삼키고, 드롭은 사용자 피드백 없이 조용히 무시된다. 손상돼 있으면 아래 게이트를
    // 통과할 수 없도록 null 로 처리해 드롭을 무시한다.
    let decodedUrl: string | null = null;
    try { decodedUrl = decodeURIComponent(url); } catch { /* 손상된 이스케이프 — 드롭 무시 */ }
    if (decodedUrl !== null && url.startsWith('file://') && isSupportedExtension(decodedUrl)) {
      // UNC 경로 차단: file://remote-server/share/file.pdf 등 네트워크 읽기 방지
      try { if (new URL(url).hostname !== '') return; } catch { return; }
      const filePath = fileURLToPath(url);
      const MAX_PDF_SIZE = MAX_PDF_SIZE_BYTES;
      // 이전 드롭 읽기 취소
      dropAbortController?.abort();
      const ac = new AbortController();
      dropAbortController = ac;
      (async () => {
        try {
          // 심볼릭 링크/junction 차단: 악의적 .pdf 링크가 시스템 파일을 가리키는 것 방지
          const lstat = await fsp.lstat(filePath);
          if (lstat.isSymbolicLink()) {
            console.error('Dropped file is a symlink, rejected:', filePath);
            return;
          }
          const stat = await fsp.stat(filePath);
          if (!stat.isFile()) {
            console.error('Dropped path is not a regular file:', filePath);
            return;
          }
          if (stat.size > MAX_PDF_SIZE) {
            console.error('Dropped file too large:', stat.size);
            return;
          }
          const data = await fsp.readFile(filePath, { signal: ac.signal });
          if (!win.isDestroyed()) {
            // byteOffset === 0 이면 불필요한 복사 회피 (100MB PDF → 200MB 방지)
            const arrayBuf = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
              ? data.buffer
              : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
            win.webContents.send('file:dropped', {
              path: filePath,
              name: path.basename(filePath),
              data: arrayBuf,
            });
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ABORT_ERR') return;
          console.error('Failed to read dropped file:', err);
        }
      })();
    }
  });

  // QA16(C-MED, 데이터손실): 창 X 닫기(Windows 주 종료 제스처)는 window-all-closed→app.quit()
  // →before-quit 순서라, before-quit 시점엔 창이 이미 파괴돼 flushRenderersBeforeQuit 가 살아있는
  // 창 0개로 no-op 이 된다 → QA10 종료 flush handshake 가 우회되고 마지막 델타(요약·Q&A·인덱스)가
  // 렌더러 pagehide(async, teardown 에 잘릴 수 있음)에만 의존해 소실됐다. 창이 살아있는 close 시점에
  // 1회 가로채 flush 를 완주시킨 뒤 파괴한다. before-quit 경로(macOS Cmd+Q·프로그램적 quit,
  // isQuitting)에서는 이미 flush 되므로 재flush 하지 않는다(flushedWindows + isQuitting 가드).
  win.on('close', (e) => {
    if (win.isDestroyed()) return;
    // QA17(A-MED/B-LOW 수렴, 데이터손실): flush 진행 중인 창에 close 가 재진입하면(창 X 빠른
    // 이중 클릭, 또는 before-quit flush 도중 수동 X) 네이티브 close 가 flush 를 도중에 끊어
    // 마지막 델타를 잃는다 — v0.31.27 이 막으려던 손실이 인터셉션 자체로 재현됐다. 진행 중이면
    // 재차 가로채 무시하고, flush 완주 후 소유자(단일: flushOneWindow.finally / 종료:
    // before-quit→app.quit)가 파괴한다(destroy 는 'close' 를 발화하지 않아 재가로채기 없음).
    // QA18: 결정 로직은 window-flush-policy.ts 로 분리(단위 테스트 가능). 여기서는 부작용만.
    const action = decideCloseAction({
      isDestroyed: false, // 위에서 이미 걸러짐
      isFlushing: flushingWindows.has(win),
      hasFlushed: flushedWindows.has(win),
      isQuitting,
      // QA23(B-MED): 설치를 요청했는데 아직 종료되지 않은 구간에서는 flush 표식을 신뢰하지
      // 않는다(설치가 무산되면 표식만 남아 이 close 가 종료 flush 를 통째로 우회했다).
      // QA27(A/C-Important): 판정 근거를 상태(`status === 'installing'`)에서 **내부 잠금**으로
      // 바꾼다. 상태는 리듀서 전이가 성공해야 세워지므로, 전이가 빗나가면(예: 복원 설치 경로가
      // 'downloading' 에 머무는 경우) 표식만 남고 그 표식을 무시하라는 신호는 사라졌다.
      isInstallPending: updaterService?.isInstalling() === true,
    });
    if (action === 'intercept-wait') { e.preventDefault(); return; }
    if (action === 'allow') return;
    e.preventDefault();
    flushedWindows.add(win);
    void flushOneWindow(win).finally(() => { if (!win.isDestroyed()) win.destroy(); });
  });

  // 창 닫힐 때 진행 중인 파일 읽기 취소
  win.on('closed', () => {
    dropAbortController?.abort();
  });

  return win;
}

// v0.17.7 (Hardening 5): 이중 인스턴스 방지 — 두 번째 실행은 첫 번째에 포커스 위임.
// settingsWriteChain 은 프로세스 내부 직렬화만 보장하므로, 이중 실행 시 settings.json
// 및 api-keys.enc 의 경쟁적 쓰기를 원천 차단.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const windows = BrowserWindow.getAllWindows();
    if (windows[0]) {
      if (windows[0].isMinimized()) windows[0].restore();
      windows[0].focus();
    }
  });
}

// QA34(High): 개명(summary-lecture-material → local-doc-analyzer) 이전 userData 의 1회성 자동 이전.
// v1.7.x 의 앱 내 업데이트가 v1.8.x 를 새 appId 로 나란히 설치해 빈 userData 로 기동시키는 경로의
// 복구다(상세·판정 규칙은 userdata-migration.ts 머리 주석).
//
// ⚠️ 위치가 계약이다 — **최상위·동기**, `app.whenReady()` 보다 앞. Chromium 은 이 스크립트의
// 동기 실행이 끝난 직후 userData 의 `Local State` 를 메모리에 올리는데, API 키(api-keys.enc)는
// 그 안의 os_crypt 키로만 풀린다. 그 뒤에 Local State 를 복사하면 이번 실행에 반영되지 않고
// 종료 시 메모리 사본이 되덮는다. 단일 인스턴스 잠금 뒤에 두는 것은 두 번째 인스턴스가 동시에
// 복사하지 않게 하기 위해서다(잠금 파일 `lockfile` 은 판정·복사 모두에서 제외된다).
//
// E2E 가 userData 를 임시 폴더로 돌린 실행에서는 **개발자 PC 의 실제 옛 폴더를 끌어오면 안 되므로**
// 건너뛴다. 단 이전 자체를 검증하는 스펙은 원본 경로를 DOC_ANALYZER_LEGACY_USER_DATA 로 명시해
// 켠다(userData 오버라이드와 함께일 때만 유효 — 일반 실행에서는 이 env 를 보지 않는다).
if (gotSingleInstanceLock) {
  const userDataOverridden = !!process.env.DOC_ANALYZER_USER_DATA;
  const legacyForTest = userDataOverridden ? process.env.DOC_ANALYZER_LEGACY_USER_DATA : undefined;
  if (!userDataOverridden || legacyForTest) {
    const result = migrateLegacyUserData({
      legacyDir: legacyForTest || path.join(app.getPath('appData'), LEGACY_APP_DIR_NAME),
      targetDir: app.getPath('userData'),
      defaults: defaultSettings,
    });
    if (!(result.action === 'skipped' && (result.reason === 'no-source' || result.reason === 'marker'))) {
      console.log('[migration] 옛 userData 이전 판정:', JSON.stringify(result));
    }
  }
}

app.whenReady().then(async () => {
  // QA33(M): 기본 메뉴를 내린다.
  //
  // 이 앱은 메뉴를 한 번도 정의한 적이 없어 Electron 의 기본 메뉴가 그대로 붙어 있었고, 거기에는
  // View → Zoom In/Out/Actual Size 가 **CmdOrCtrl + '+'/'-'/'0'** 로 들어 있다. v1.6.0 이 같은
  // 조합을 원문 뷰어 배율에 배정하면서 두 기능이 한 키를 두고 겹쳤다 — 특히 입력 요소에 포커스가
  // 있을 때 렌더러 핸들러는 (입력 단축키를 가로채지 않으려고) 그대로 흘려보내므로 앱 전체 줌만
  // 발동한다. 메뉴 액셀러레이터는 브라우저 프로세스가 먼저 처리해 렌더러의 preventDefault 로는
  // 막을 수 없으므로, 겹침을 없애려면 메뉴 쪽을 내리는 것이 유일한 방법이다.
  //
  // 입력창의 복사·붙여넣기·전체선택은 Chromium 이 자체 처리하므로 메뉴 없이도 그대로 동작한다.
  // darwin 은 앱 메뉴가 창 닫기·종료의 기본 경로라 제외한다(배포 대상도 Windows 다).
  //
  // ⚠️ E2E 로는 검증할 수 없다 — Playwright 의 키 입력은 CDP 로 렌더러에 직행해 메뉴
  // 액셀러레이터를 거치지 않는다(v1.6.0 에서 확인). 실기기 확인 항목이다.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

  registerIpcHandlers();
  createWindow();

  // QA34: v1.7.x 업데이터 캐시(`%LOCALAPPDATA%\summary-lecture-material-updater`, 받아 둔 인스톨러
  // ~113MB)는 새 앱이 다시 쓰지 않아 영구 고아가 된다 — 정확히 그 폴더만 best-effort 로 지운다.
  // E2E(userData 오버라이드)에서는 개발자 PC 의 실제 폴더를 건드리지 않도록 건너뛴다.
  if (process.platform === 'win32' && !process.env.DOC_ANALYZER_USER_DATA) {
    void removeLegacyUpdaterCache(
      process.env.LOCALAPPDATA || path.join(path.dirname(app.getPath('appData')), 'Local'),
    );
  }

  try {
    const running = await ollamaManager.healthCheck();
    if (!running) {
      await ollamaManager.start();
    }
  } catch {
    // 첫 실행 시 미설치 상태
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  // 자동 업데이트 확인 — 부팅 경합을 피해 지연 실행. 설정 OFF / 비패키징 / 비-Windows 는
  // 서비스 내부 게이트에서 즉시 no-op 이 된다(네트워크 호출 없음).
  const autoCheckTimer = setTimeout(() => {
    void getUpdaterService().check('auto');
  }, AUTO_CHECK_STARTUP_DELAY_MS);
  // 지연 구간에 사용자가 앱을 닫으면 타이머가 종료 시퀀스 뒤로 남지 않도록 정리.
  app.once('before-quit', () => clearTimeout(autoCheckTimer));
});

app.on('window-all-closed', () => {
  // macOS 에서는 창이 모두 닫혀도 앱이 계속 실행됨(dock 재활성화 가능). 이때 cleanupAiService
  // 를 호출하면 모듈 레벨 setInterval(ttlCleanupInterval) 이 파괴되어 다시 창을 열었을 때
  // TTL 스윕이 영구 정지되고, 진행 중이던 요약/Q&A 요청까지 abort 됨.
  // 비-darwin 에서는 `app.quit()` 이 `before-quit` 핸들러를 반드시 발화시키고, 거기서
  // `cleanupAiService()` 가 호출되므로 여기서 중복 호출하지 않는다. 과거엔 "safety net"
  // 의도였으나 실제로 before-quit 이 생략되는 경로가 없어 불필요.
  if (process.platform !== 'darwin') {
    app.quit();
  } else {
    // QA17(A-MED): darwin 은 창이 모두 닫혀도 앱이 살아있어 before-quit 이 발화하지 않는다.
    // main 프로세스에서 도는 in-flight 클라우드 요청(요약·Q&A·임베딩·Vision)은 렌더러가
    // 사라져도 계속 실행돼 과금되며 10분 TTL 까지 방치된다. cleanupAiService 는 TTL 스윕
    // 인터벌까지 파괴하므로 부적절 — 진행 중 요청만 abort 한다(다시 창을 열면 새 요청은 정상 등록).
    abortAllRequests();
  }
});

// QA10(C-MED, 실데이터 손실): 종료 시 렌더러 persist(요약·Q&A·RAG 인덱스)를 명시적으로 기다린다.
// 기존엔 ollamaManager.stop() 의 지연에 quit 착지를 의존했으나, 클라우드/외부 Ollama 사용자는
// stop() 이 즉시(this.process===null) 리턴해 async pagehide persist 가 디스크에 닿기 전에
// app.quit() 이 진행돼 마지막 델타(답변/요약/인덱스)가 소실됐다. 렌더러 ack 또는 하드 타임아웃
// (렌더러 무응답·크래시 방어) 중 먼저 오는 쪽까지만 보류하므로 앱이 종료에서 멈추지 않는다.
const FLUSH_BEFORE_QUIT_TIMEOUT_MS = 2000;
// QA16(C-MED): 한 창당 flush 는 1회만(창닫기 인터셉트와 before-quit 경로의 이중 flush 방지).
const flushedWindows = new WeakSet<BrowserWindow>();
// QA17(A-MED/B-LOW): flush 가 실제로 진행 중인 창. 이 동안 close 재진입을 가로채 네이티브
// 파괴가 flush 를 끊지 못하게 한다(flushedWindows 는 "flush 개시됨"이라 완료·파괴 후에도 남아
// 종료 경로의 재close 를 구분 못 함 → 진행 중 여부는 이 집합으로 판별).
// QA18(B-MED): WeakSet→Map 으로 승격. 종료 경로가 in-flight flush 를 "건너뛰는" 대신 그
// promise 를 await 해야 하기 때문(flushRenderersBeforeQuit 주석 참조).
const flushingWindows = new Map<BrowserWindow, Promise<void>>();

// 단일 창에 app:flush-before-quit 를 보내고 ack 또는 하드 타임아웃까지 대기.
function flushOneWindow(win: BrowserWindow): Promise<void> {
  let settled = false;
  const p = new Promise<void>((resolve) => {
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcMain.removeListener('app:flush-done', onDone);
      flushingWindows.delete(win);
      resolve();
    };
    const onDone = (event: Electron.IpcMainEvent) => {
      if (event.sender === win.webContents) finish();
    };
    const timer = setTimeout(finish, FLUSH_BEFORE_QUIT_TIMEOUT_MS);
    ipcMain.on('app:flush-done', onDone);
    try { win.webContents.send('app:flush-before-quit'); } catch { finish(); }
  });
  // send 가 동기 throw 해 이미 완료된 경우엔 등록하지 않는다(지워지지 않는 고아 엔트리 방지).
  if (!settled) flushingWindows.set(win, p);
  return p;
}

/**
 * 설치 무산 시 "flush 완료" 표식을 되돌린다(QA19 A-MED, 실데이터 손실).
 *
 * 표식이 남으면 decideCloseAction 이 창 X 닫기를 'allow' 로 판정해 종료 flush 인터셉트를
 * 건너뛰고 마지막 델타가 소실된다. 앱은 계속 살아있으므로 다음 종료를 위해 창들을 "아직 flush
 * 안 됨" 상태로 되돌려야 한다.
 *
 * QA23: 인라인 클로저였던 것을 이름 있는 함수로 분리 — updater.test 는 콜백이 **호출되는지**만
 * 검증할 수 있었고 이 본문(실제로 표식을 지우는가)은 어떤 테스트도 보지 않았다.
 */
export function revertFlushMarks(): void {
  for (const win of BrowserWindow.getAllWindows()) flushedWindows.delete(win);
}

export function flushRenderersBeforeQuit(): Promise<void> {
  // QA18(B-MED, 데이터손실 회귀): 창 X 인터셉트로 이미 flush 중인 창을 여기서 필터링해 버리면
  // (v0.31.28) 종료 경로가 즉시 resolve → app.quit() → 그 창의 close 가 다시 발화 → 'flush
  // 진행 중' 가드의 preventDefault 가 **종료 자체를 취소**한다. darwin 은 window-all-closed 가
  // app.quit() 을 하지 않으므로 창 없는 좀비 프로세스로 남고, isQuitting 이 true 로 고착돼
  // 이후 새로 연 창의 X 닫기가 flush 인터셉트를 건너뛴다(QA16 이 고친 데이터손실 부활).
  // → 진행 중인 flush 는 건너뛰지 말고 그 promise 를 await 한다.
  const wins = BrowserWindow.getAllWindows();
  const targets = selectFlushTargets(wins.map((w) => ({
    isDestroyed: w.isDestroyed(),
    isFlushing: flushingWindows.has(w),
    hasFlushed: flushedWindows.has(w),
    // QA29(A-2): decideCloseAction 이 받는 것과 **같은 식**이어야 한다. 두 술어가 같은 사실을
    // 다르게 읽으면 설치 무산 후의 델타가 한쪽 경로에서만 살아남는다.
    isInstallPending: updaterService?.isInstalling() === true,
  })));
  const pending: Promise<void>[] = [];
  wins.forEach((w, i) => {
    const target = targets[i];
    if (target === 'await-inflight') {
      const inFlight = flushingWindows.get(w);
      if (inFlight) pending.push(inFlight);
      return;
    }
    if (target !== 'start') return;
    flushedWindows.add(w);
    pending.push(flushOneWindow(w));
  });
  if (pending.length === 0) return Promise.resolve();
  return Promise.all(pending).then(() => undefined);
}

let isQuitting = false;
app.on('before-quit', (e) => {
  cleanupAiService();
  if (!isQuitting) {
    isQuitting = true;
    e.preventDefault();
    void (async () => {
      try { await flushRenderersBeforeQuit(); } catch { /* best-effort */ }
      try { await ollamaManager.stop(); } catch { /* ignore */ }
      app.quit();
    })();
  }
});

// ─── 자동 업데이트 (electron-updater) ───
// 결정 로직/상태 전이는 update-policy.ts, 배선·IPC 는 updater.ts. 여기서는 electron 의존
// 주입만 한다. 설치 경로가 flushRenderersBeforeQuit 를 재사용하는 것이 핵심 — 그러지 않으면
// quitAndInstall 의 즉시 종료가 QA10/16/17/18 이 반복해서 막아온 마지막 델타 소실을 재현한다.
let updaterService: UpdaterService | null = null;

/**
 * 테스트 전용 — 창 닫기 판정이 읽는 updater 를 주입한다.
 *
 * QA27(D-Important): `isInstallPending` 배선에 회귀 넷이 없었다. `isInstallPending: false` 로
 * 바꿔도 전 스위트가 초록이다 — window-flush-policy.test 는 플래그를 **리터럴로** 넘겨 검증하고
 * window-lifecycle.test 에는 updater 가 아예 없었기 때문이다. 그래서 QA23(B-MED)이 막은
 * "설치가 무산돼 표식만 남은 창의 X 닫기가 종료 flush 를 우회" 하는 데이터 손실 경로가
 * 무보호 상태였다. 순수 정책과 부작용 사이의 이 한 줄을 관측 가능하게 만든다.
 */
export function __setUpdaterServiceForTest(svc: UpdaterService | null): void {
  updaterService = svc;
}

/**
 * electron-updater 캐시 디렉터리를 비운다 — 다운로드 중 체크섬 실패 시에만 호출된다(updater.ts).
 *
 * 경로 규약: `%LOCALAPPDATA%\<updaterCacheDirName>`. electron-updater 가 이 경로를 API 로
 * 노출하지 않아 규약으로 계산한다 — 잘못 계산된 경로로 재귀 삭제하는 것이 이 함수의 유일한
 * 실질 위험이므로, 삭제 전에 우리 앱의 캐시가 맞는지 검증한다.
 *
 * QA24(A-L2/B-M2): 종전 가드 `dirName.endsWith('-updater')` 는 **항진명제**였다 — 바로 위에서
 * 자기가 `${app.getName()}-updater` 로 만든 문자열을 검사하므로 앱 이름이 빈 문자열이 아닌 한
 * 거짓이 될 수 없다. 정작 위험한 것은 계산된 이름이 electron-builder 가 실제로 쓰는 이름과
 * **어긋나는** 경우인데 그건 전혀 보지 않았다. 이름은 이제 UPDATER_CACHE_DIR_NAME(package.json
 * 의 name 파생, drift 테스트로 고정)에서 오고, 여기서는 그것이 실재하는 디렉터리인지만 본다.
 */
/**
 * 업데이터 캐시 루트 경로. 없으면 null(계산이 어긋난 경우 진단 로그를 남긴다).
 * clearUpdaterCache 가 쓰던 계산을 그대로 공유한다 — 두 벌로 두면 드리프트한다.
 */
function updaterCacheDir(): string | null {
  // QA24(B-M3): %LOCALAPPDATA% 는 electron-updater 와 **같은 출처**를 1순위로 쓴다. 종전의
  // `dirname(appData)/Local` 유추는 폴더 리디렉션(로밍 프로파일이 네트워크 공유인 사내 환경)
  // 에서 갈리고, 그 경우 결과는 무음 no-op 이었다.
  const local = process.env.LOCALAPPDATA
    || path.join(path.dirname(app.getPath('appData')), 'Local');
  const target = path.join(local, UPDATER_CACHE_DIR_NAME);
  if (!existsSync(target)) {
    console.warn('[update] 업데이터 캐시를 찾지 못했습니다(경로 계산 확인 필요):', target);
    return null;
  }
  return target;
}

/**
 * `pending/` 에 staged 된 인스톨러 정보를 읽는다(실기기 검증 2026-08-20).
 *
 * update-info.json 의 sha512 와 **파일 실재**를 함께 확인한다 — 정보만 남고 파일이 사라진
 * 경우(백신 격리 등)에 "이미 받아둠"으로 오판하면 설치 시점에야 실패한다.
 */
function readPendingUpdate(): PendingUpdateLike | null {
  const dir = updaterCacheDir();
  if (!dir) return null;
  const pendingDir = path.join(dir, 'pending');
  try {
    const info = JSON.parse(readFileSync(path.join(pendingDir, 'update-info.json'), 'utf8')) as {
      fileName?: unknown; sha512?: unknown;
    };
    if (typeof info.fileName !== 'string' || typeof info.sha512 !== 'string') return null;
    // electron-updater 자신도 같은 자리에서 basename 으로 봉인한다(AppUpdater.js:581-582) —
    // update-info.json 은 피드에서 온 값을 담으므로 `..\` 이스케이프를 막는다.
    const filePath = path.join(pendingDir, path.basename(info.fileName));
    if (!existsSync(filePath)) return null;
    return { sha512: info.sha512, filePath };
  } catch {
    // 없거나 손상 — staged 된 것이 없다고 본다(정상 경로다).
    return null;
  }
}

/**
 * `pending/` 만 비운다. 설치가 끝나 쓸모없어진 인스톨러를 다음 기동에서 치우는 용도다.
 *
 * ⚠️ 루트의 installer.exe / current.blockmap 은 **건드리지 않는다** — 차등 다운로드의 기준본이라
 * 지우면 다음 한 번이 아니라 그 뒤로 계속 전량(≈100MB) 다운로드가 된다(QA24 B-L1).
 */
function clearPendingUpdate(): void {
  const dir = updaterCacheDir();
  if (!dir) return;
  const pendingDir = path.join(dir, 'pending');
  if (!existsSync(pendingDir)) return;
  try {
    rmSync(pendingDir, { recursive: true, force: true });
    console.log('[update] 설치 완료된 staged 인스톨러를 정리했습니다(차등 기준본은 보존).');
  } catch (err) {
    console.error('[update] pending 정리 실패:', err);
  }
}

function clearUpdaterCache(): void {
  // QA24(B-M3): %LOCALAPPDATA% 는 electron-updater 와 **같은 출처**를 1순위로 쓴다. 종전의
  // `dirname(appData)/Local` 유추는 폴더 리디렉션(로밍 프로파일이 네트워크 공유인 사내 환경)
  // 에서 갈리고, 그 경우 결과는 무음 no-op(손상 캐시가 그대로 남아 원래 버그 재현)이었다.
  const local = process.env.LOCALAPPDATA
    || path.join(path.dirname(app.getPath('appData')), 'Local');
  const dirName = UPDATER_CACHE_DIR_NAME;
  const target = path.join(local, dirName);
  if (!existsSync(target)) {
    // 계산이 어긋나면 여기서 조용히 no-op 이 된다 — 그 경우를 진단할 수 있도록 경로를 남긴다.
    console.warn('[update] 업데이터 캐시를 찾지 못했습니다(경로 계산 확인 필요):', target);
    return;
  }
  // QA24(B-L1): 캐시 **루트 전체**를 지우면 차등 다운로드 기준본까지 날아간다. 루트의
  // `installer.exe` 는 NSIS 설치기가 남기는 현재 버전 인스톨러(electron-updater 의
  // CURRENT_APP_INSTALLER_FILE_NAME)로, 이것이 있어야 다음 업데이트가 blockmap 기반 차등
  // 다운로드를 한다. 지우면 **다음 한 번이 아니라 그 뒤로 계속** 전량(≈101MB) 다운로드가 된다 —
  // NSIS 설치가 다시 일어나기 전에는 복구되지 않기 때문이고, 이는 커밋 메시지가 설명한 동작과도
  // 다르다.
  //
  // 손상되는 것은 **재조립 결과물과 그 기준 blockmap** 이므로 그 둘만 지우면 회복에 충분하다:
  //   pending/          — 받다 만/체크섬 불일치 인스톨러
  //   current.blockmap  — 기준본과 버전이 어긋나 오조립을 유발한 blockmap
  // (참고: electron-updater 자신은 실패 시 pending/ 만 비우고 루트는 손대지 않는다. 그래서
  //  current.blockmap 이 남아 다음 시도를 계속 오염시켰고, 이 함수가 필요했던 것이다.)
  const targets = [path.join(target, 'pending'), path.join(target, 'current.blockmap')];
  for (const t of targets) {
    try {
      rmSync(t, { recursive: true, force: true });
    } catch (err) {
      // best-effort — 하나가 실패해도 나머지는 계속 시도한다.
      console.error('[update] 업데이터 캐시 정리 실패:', t, err);
    }
  }
  console.log('[update] 손상된 업데이터 캐시를 정리했습니다(차등 기준본은 보존):', target);
}

function broadcastUpdateState(state: UpdateState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    win.webContents.send('update:status', state);
  }
}

function getUpdaterService(): UpdaterService {
  if (!updaterService) {
    updaterService = createUpdaterService({
      autoUpdater,
      ipcMain,
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      platform: process.platform,
      broadcast: broadcastUpdateState,
      flushBeforeInstall: flushRenderersBeforeQuit,
      isAutoCheckEnabled: async () => {
        // QA24(C-H1): loadSettings 가 일시 I/O 오류를 throw 하게 됐다. 이 경로는 정책 조회일
        // 뿐이고 실패해도 파괴적 결과가 없으므로 종전 동작(기본값 ON)을 유지한다 — 여기서
        // 예외를 그대로 올리면 업데이트 확인 자체가 무산된다.
        try {
          const settings = await loadSettings();
          // 미저장(구버전에서 올라온 settings.json)은 기본값 ON.
          return settings.autoCheckUpdates !== false;
        } catch {
          return true;
        }
      },
      // QA19(A-MED, 실데이터 손실): 설치가 무산되면 flushBeforeInstall 이 남긴 "flush 완료"
      // 표식을 되돌린다. 표식이 남으면 decideCloseAction 이 창 X 닫기를 'allow' 로 판정해
      // 종료 flush 인터셉트를 건너뛰고 마지막 델타(요약·Q&A·인덱스)가 소실된다 —
      // QA16 이 고친 바로 그 경로가 부활한다. 앱은 계속 살아있으므로 다음 종료를 위해
      // 창들을 "아직 flush 안 됨" 상태로 되돌려야 한다.
      onInstallAborted: revertFlushMarks,
      // 설치 직전 인스톨러 실재 확인(2026-08-07 실기기 검증에서 발견한 무음 종료 차단).
      // 동기 확인이어야 한다 — quitAndInstall 호출 전에 결론이 나야 하기 때문.
      installerUsable: (filePath: string) => isInstallerUsable(probeInstaller(filePath)),
      // 체크섬 실패 = 디스크의 것을 믿을 수 없다 → 손상된 캐시를 비워 다음 시도가 전체
      // 다운로드로 깨끗하게 받게 한다(2026-08-07 실기기: 어긋난 차등 캐시가 손상본을 만들었다).
      clearUpdaterCache,
      readPendingUpdate,
      clearPendingUpdate,
    });
    updaterService.wire();
  }
  return updaterService;
}

/**
 * settings 읽기 실패의 사용자 메시지 — QA30(C-5). fs 에러 원문(EBUSY + userData 절대경로)을
 * IPC 페이로드에 싣지 않는다는 apikey:*(QA6-A) 정책을 AI 경로에도 적용하기 위한 대체 문구.
 *
 * `errorKey: 'settingsReadFailed'` 를 함께 실어 렌더러가 UI 언어로 번역한다(이 문구는 errorKey
 * 를 모르는 옛 렌더러를 위한 fallback 이다). 두 값은 errorKey↔i18n drift 가드가 묶는다.
 */
const SETTINGS_READ_FAILED_MSG = '설정을 읽을 수 없어 요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.';

const apiKeysPath = path.join(app.getPath('userData'), 'api-keys.enc');

// ─── API 키 암호화 저장소 ───
// R38 P1-2: 캐시/prototype-pollution 가드/원자적 쓰기/keychain-unavailable throw 로직을
// api-keys-store.ts 로 분리(행위 검증 가능). safeStorage 를 주입 — 캐시는 프로세스 메모리에만
// 존재하고 disk/IPC 로 유출되지 않으며 렌더러에 전달되지 않음(기존과 동일).
const apiKeyStore = new ApiKeyStore(apiKeysPath, safeStorage);

// R28 P2 (v0.18.12): ai:embed 동시성 캡 — 비용/리소스 amp DoS 차단용.
// 정상 RAG 인덱스 빌드 시 동시 in-flight 는 1~2이라 4 면 헤드룸 충분.
const MAX_CONCURRENT_EMBED_REQUESTS = 4;
let activeEmbedRequests = 0;

// R38 P2: export — electron 모킹 기반 핸들러 행위 검증(__tests__/ipc-handlers.test.ts)이
// 본 함수를 직접 호출해 ipcMain.handle 로 등록된 핸들러를 캡처·invoke 한다. 프로덕션 경로는
// 변함없이 app.whenReady().then 에서 1회 호출된다.
export function registerIpcHandlers(): void {
  // 자동 업데이트 update:get-state / check / download / install.
  // 서비스 생성 시 autoUpdater 이벤트도 함께 wire 된다(지원 환경이 아니면 no-op).
  getUpdaterService().registerHandlers();

  ipcMain.handle('settings:get', () => {
    // API 키는 Renderer에 전달하지 않음 — Main 프로세스에서만 사용
    return loadSettings();
  });

  // R38 P1: VALID_PROVIDERS 는 ipc-validators.ts 에서 import (단일 출처).
  // R34 P2: VALID_SETTINGS_KEYS 는 settings-keys.ts 에서 import (단일 출처).
  // 이전엔 본 함수 안과 모듈 상단에 같은 키 배열이 두 번 박혀 있어 drift 위험.

  ipcMain.handle('apikey:save', (_event, provider: string, key: string) => {
    if (!VALID_PROVIDERS.includes(provider as typeof VALID_PROVIDERS[number])) {
      return { success: false, error: 'Invalid provider' };
    }
    if (typeof key !== 'string' || key.trim().length === 0 || key.length > 512) {
      return { success: false, error: 'Invalid API key' };
    }
    try {
      apiKeyStore.save(provider, key.trim());
      return { success: true };
    } catch (err) {
      // C5-L(QA cycle5): code 를 함께 전파 — 렌더러가 code→i18n 매핑으로 표시한다. 이전엔
      // error 원문만 반환해 KEYCHAIN_UNAVAILABLE 의 한국어 메시지가 영어 UI 에 그대로 노출
      // 되고, fs rename 실패(EACCES/EBUSY) 시 Node 에러의 절대경로가 설정 패널에 노출됐다.
      // QA6-A: error 페이로드 자체도 generic 으로 — 렌더러는 code 만 사용하므로, fs 에러
      // 원문의 userData 절대경로(...\api-keys.enc)를 IPC 로 실어 보낼 이유가 없다(우발적
      // 로그/표시 노출 차단). 진단은 code 로 충분.
      return {
        success: false,
        error: 'API key save failed',
        code: (err as { code?: string }).code,
      };
    }
  });

  // QA30(C-6): 반환은 `boolean | null` — **`null` = "확인할 수 없음"**(api-keys.enc 가 존재할 수
  // 있으나 지금 못 읽었다: AV·인덱서의 share violation 등). 종전에는 이 경우도 false 였고, 그
  // false 가 설정 화면의 "키 미저장" 표시와 클라우드 사용 불가 안내("API 키를 설정해주세요")로
  // 이어져 사용자는 키가 사라진 줄 알았다 — 형제 listSessions(→null)·listCollections(→throw)는
  // 이미 둘을 구분한다. (덮어쓰기 손실은 readForWrite 가 이미 막고 있고 그 방어는 유지된다.)
  // 렌더러가 null 을 아직 구분하지 않아도 falsy 라 종전 표시와 동일하다(무해한 확장).
  ipcMain.handle('apikey:has', (_event, provider: string): boolean | null => {
    if (!VALID_PROVIDERS.includes(provider as typeof VALID_PROVIDERS[number])) {
      return false;
    }
    const { key, transient } = apiKeyStore.loadState(provider);
    if (transient) return null;
    return !!key && key.length > 0;
  });

  ipcMain.handle('apikey:delete', (_event, provider: string) => {
    if (!VALID_PROVIDERS.includes(provider as typeof VALID_PROVIDERS[number])) {
      return { success: false, error: 'Invalid provider' };
    }
    try {
      apiKeyStore.delete(provider);
      return { success: true };
    } catch (err) {
      // C5-L: apikey:save 와 동일 — code 전파(렌더러 i18n 매핑, 원문/경로 비노출).
      // QA6-A: error 페이로드도 generic (save 와 동일 — fs 에러 원문의 절대경로 비전송).
      return {
        success: false,
        error: 'API key delete failed',
        code: (err as { code?: string }).code,
      };
    }
  });

  const VALID_THEMES = ['light', 'dark', 'system'] as const;
  const VALID_UI_LANGUAGES = ['ko', 'en'] as const;
  const VALID_SUMMARY_TYPES = ['full', 'chapter', 'keywords'] as const;

  // settings:set 직렬화 mutex — 연속 호출 시 load→save 간 race 로 인한 lost update 방지.
  // store 의 300ms debounce 로 대부분 흡수되지만, 수동 외부 호출이나 burst 상황에도 견고하게.
  let settingsWriteChain: Promise<Record<string, unknown>> = Promise.resolve({});

  ipcMain.handle('settings:set', async (_event, partial: Record<string, unknown>) => {
    const task = async (): Promise<Record<string, unknown>> => {
      // QA24(C-H1): read-modify-write 의 read 가 실패하면 **저장하지 않는다**. loadSettings 가
      // 일시 I/O 오류에 defaults 를 반환하던 시절에는 여기서 `{...defaults, ...partial}` 이
      // 디스크를 덮어써 저장된 설정 전량(커스텀 요약 템플릿 포함, 유일 사본)이 소실됐다.
      // api-keys-store 의 readForWrite 가 이미 코드화해 둔 계약을 같은 구조인 이곳에 이식한다.
      // throw 는 IPC 를 통해 렌더러의 settings.set().catch 로 전달되어 저장 실패 배너가 뜬다.
      const current = await loadSettings();
      // QA30(C-8): **인자 shape 검증** — 43개 IPC 채널 중 이 채널만 없었다. 종전에는
      // `null`/`undefined`/문자열/숫자가 아래 `key in partial` 에서 raw TypeError 로 reject 되어
      // (렌더러엔 정제되지 않은 예외가 간다) 배열·빈 객체는 통과해 같은 내용을 무의미하게
      // 재기록했다(디스크 쓰기 + fsync). 어느 쪽도 저장할 것이 없으므로 현재 설정을 그대로 준다.
      if (!partial || typeof partial !== 'object' || Array.isArray(partial)) return current;
      const filtered: Record<string, unknown> = {};
      for (const key of VALID_SETTINGS_KEYS) {
        if (!(key in partial)) continue;
        const val = partial[key];
        // QA22(C-LOW): 검증을 settings-validate 모듈로 단일화 — loadSettings(읽기 경로)가
        // 같은 규칙을 쓰게 해, 수기 편집/손상 값이 렌더러로 유입되는 비대칭을 닫는다.
        const r = validateSettingValue(key, val);
        if (r.ok) filtered[key] = r.value;
      }
      const updated = { ...current, ...filtered };
      await saveSettings(updated);
      return updated;
    };
    // 이전 작업의 결과는 버리고 chain 연결만 — 실패 시에도 다음 task 실행되도록 catch 로 복구
    const next = settingsWriteChain.then(task, task);
    settingsWriteChain = next.catch(() => ({}));
    return next;
  });

  // ─── session-persistence: 세션·인덱스 캐싱 (module-2) ───
  // Design Ref: §4 — docHash 검증·LRU·원자적 저장은 session-store 에 위임. manifest load→save
  // 원자성을 위해 settings 와 동일한 직렬화 mutex 로 쓰기 race 를 차단한다.
  let sessionWriteChain: Promise<unknown> = Promise.resolve();
  function serializeSessionWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = sessionWriteChain.then(task, task);
    sessionWriteChain = next.catch(() => undefined);
    return next;
  }

  // QA6-B: 부팅 시 1회 자가치유 — manifest 손상 리셋/엔트리 폐기로 고아가 된 세션 디렉토리를
  // 재등록하고, 복원 불가능한 찌꺼기 디렉토리를 회수한다(디스크 누수 차단). 쓰기 mutex 로
  // 직렬화해 초기 자동저장과의 manifest read-modify-write 경합을 배제. 실패는 무해(best-effort,
  // reconcileSessions 는 throw 하지 않음).
  void serializeSessionWrite(() => reconcileSessions(sessionsDir, Date.now())).then((r) => {
    if (r.registered > 0 || r.removed > 0 || r.repaired > 0) {
      console.log(`[session] reconcile: ${r.registered} re-registered, ${r.removed} removed, ${r.repaired} index-claims repaired`);
    }
  });

  ipcMain.handle('session:load', async (_event, docHash: unknown) => {
    if (!isValidDocHash(docHash)) return null;
    const result = await readSession(sessionsDir, docHash);
    // 최근 사용 표시(lastAccessed) — load 를 블록하지 않도록 fire-and-forget + mutex 직렬화
    if (result) void serializeSessionWrite(() => touchSession(sessionsDir, docHash, Date.now()));
    return result;
  });

  // 본문만 로드(index.bin 생략) — 자동저장 summaries 머지 전용 경량 경로(성능). lastAccessed 미갱신.
  ipcMain.handle('session:loadMeta', async (_event, docHash: unknown) => {
    if (!isValidDocHash(docHash)) return null;
    return readSessionMeta(sessionsDir, docHash);
  });

  // C5-L(QA cycle5): blob 상한 — 실사용 index.bin 은 수 MB(멀티MB 문서 기준). 세션 LRU(사후
  // 200MB)는 기록 후에야 동작하므로, 상한 없이는 단건 초대형 blob 이 이를 우회해 기록됐다.
  const MAX_SESSION_BLOB_BYTES = 64 * 1024 * 1024;

  ipcMain.handle('session:save', async (_event, payload: unknown) => {
    const p = payload as { meta?: SessionSaveMeta; session?: unknown; blob?: ArrayBuffer | null; keepIndex?: boolean; openDocHashes?: unknown } | null;
    if (!p || !p.meta || !isValidDocHash(p.meta.docHash)) return { ok: false };
    let meta = p.meta;
    const session = p.session;
    // C5-L: blob 타입/크기 검증 — 이전엔 `p.blob ?? null` 무검증 통과라, 손상 렌더러가 숫자
    // (예: 2**31)를 보내면 writeSession 의 `new Uint8Array(blob)` 이 이를 **길이** 로 해석해
    // main 프로세스에서 GB 단위 할당을 시도했다(ai:embed 동시성 캡과 동일 위협 클래스인데
    // 이 채널만 방어가 없던 비대칭). ArrayBuffer 외 타입은 저장 거부.
    const rawBlob = p.blob ?? null;
    if (rawBlob !== null && !(rawBlob instanceof ArrayBuffer)) {
      return { ok: false };
    }
    // QA6-D: 상한 초과는 세션 전체 거부 대신 blob 만 강등 — 정당한 초대형 인덱스(고차원 클라우드
    // 임베딩 × 수천 청크)가 요약/Q&A/본문까지 영구 저장 불가로 만들던 것을 해소. 인덱스는
    // 미영속(재오픈 시 재임베딩)하고 manifest 인덱스 메타도 함께 비워 '인덱스 있음' 오표시
    // (컬렉션 ready 오판정)를 막는다. 타입 위반 거부(보안 가드)는 위에서 그대로 유지.
    let blob = rawBlob;
    if (blob !== null && blob.byteLength > MAX_SESSION_BLOB_BYTES) {
      blob = null;
      meta = { ...meta, embedModel: null, embedDim: null, chunkCount: 0 };
    }
    const keepIndex = p.keepIndex === true;
    // QA21(C-MED): 열린 탭 목록을 함께 넘겨 LRU evict 에서 제외(pin)한다 — 비활성 탭의 요약·Q&A 는
    // 메모리에 없고 디스크 세션에만 있어 evict 되면 영구 소실이다(session-store 의 pin 주석 참조).
    return serializeSessionWrite(() => writeSession(sessionsDir, {
      meta, session, blob, keepIndex, now: Date.now(), openDocHashes: p.openDocHashes,
    }));
  });

  // 부분 저장(serialize-skip 짝) — 인덱스 무변경 시 자동저장이 호출. qa/summary delta 만 받아
  // 디스크 session.json 을 패치(불변 본문·index.bin 재전송 회피). save/saveSummary 와 동일 mutex.
  ipcMain.handle('session:savePartial', async (_event, payload: unknown) => {
    const p = payload as {
      docHash?: unknown;
      summary?: { type?: unknown; content?: unknown; model?: unknown; provider?: unknown } | null;
      summaryType?: unknown;
      qaMessages?: unknown;
    } | null;
    if (!p || !isValidDocHash(p.docHash)) return { ok: false };
    const summary = (p.summary && typeof p.summary.type === 'string' && typeof p.summary.content === 'string')
      ? {
          type: p.summary.type,
          content: p.summary.content,
          model: typeof p.summary.model === 'string' ? p.summary.model : '',
          provider: typeof p.summary.provider === 'string' ? p.summary.provider : '',
        }
      : null;
    return serializeSessionWrite(() => patchSession(sessionsDir, {
      docHash: p.docHash as string,
      summary,
      summaryType: typeof p.summaryType === 'string' ? p.summaryType : '',
      qaMessages: p.qaMessages,
      now: Date.now(),
    }));
  });

  // 컬렉션 인라인 요약 영속화(multi-doc Phase 3): summaries[type] 한 칸만 병합. session:save 와
  // 동일 mutex 로 직렬화해 활성 문서 auto-persist 와 원자성 유지. 비활성 멤버 cross-write 안전.
  ipcMain.handle('session:saveSummary', async (_event, payload: unknown) => {
    const p = payload as { docHash?: unknown; type?: unknown; summary?: { content?: unknown; model?: unknown; provider?: unknown } } | null;
    if (!p || !isValidDocHash(p.docHash) || typeof p.type !== 'string') return { ok: false };
    const s = p.summary;
    if (!s || typeof s.content !== 'string') return { ok: false };
    return serializeSessionWrite(() => mergeSessionSummary(sessionsDir, p.docHash as string, p.type as string, {
      content: s.content as string,
      model: typeof s.model === 'string' ? s.model : '',
      provider: typeof s.provider === 'string' ? s.provider : '',
    }, Date.now()));
  });

  ipcMain.handle('session:list', async () => {
    return listSessions(sessionsDir);
  });

  ipcMain.handle('session:delete', async (_event, docHash: unknown) => {
    if (!isValidDocHash(docHash)) return { ok: false };
    return serializeSessionWrite(() => deleteSession(sessionsDir, docHash));
  });

  ipcMain.handle('session:clear', async () => {
    return serializeSessionWrite(() => clearAllSessions(sessionsDir));
  });

  ipcMain.handle('session:stats', async () => {
    return sessionStats(sessionsDir);
  });

  // 전체 문서 검색 — 저장된 모든 세션을 가로질러 키워드 매칭(pageTexts/summaries/파일명).
  // 제출 시점 1회 호출(라이브 아님): 세션 본문(≤30)을 읽어 순수 검색 후 점수순 상한.
  // QA30(C-9, 형제 누락): query 는 **상한이 없는 유일한 문자열 인자**였다(다른 채널은 전부 캡을
  // 갖는다 — apikey 512·shell:open-external 2048·requestId 256·embed 텍스트 32000). 검색어는
  // 세션 수만큼 매칭 루프를 도는 입력이므로, 손상/폭주 렌더러가 멀티MB 문자열을 보내면 main 이
  // 그만큼 붙잡힌다. 정상 검색어는 수십 자다.
  const MAX_SEARCH_QUERY_LEN = 512;

  ipcMain.handle('session:search', async (_event, query: unknown): Promise<GlobalSearchResult[]> => {
    if (typeof query !== 'string' || query.trim().length < MIN_QUERY_LENGTH) return [];
    if (query.length > MAX_SEARCH_QUERY_LEN) return [];
    // QA24(C-M2): listSessions 가 이제 일시 I/O 오류를 null 로 구분한다. 여기서는 **종전 동작을
    // 그대로 보존**한다(빈 결과) — 검색은 이전에도 흡수형이었으므로 이 변경으로 회귀시키지
    // 않는다. 다만 "못 읽어서 0건" 을 "정말 0건" 으로 보여주는 것은 남은 문제이고, 고치려면
    // GlobalSearchResult 계약에 실패 표현을 추가해야 한다(별도 작업으로 남긴다).
    const entries = (await listSessions(sessionsDir)) ?? [];
    // perf: 세션 본문 read 를 병렬화 — 이전엔 순차 await 로 디스크 I/O 레이턴시가 누적됐다.
    // 결과는 끝에서 rankSearchResults 로 점수 정렬하므로 수집 순서 무관(병렬 안전).
    //
    // QA29(C-4): 종전 주석은 "libuv fs 스레드풀(기본 4)이 자연 바운드" 라고 했지만 그것이 바운드
    // 하는 것은 **읽기**뿐이다. 그 뒤의 JSON.parse 와 searchPersistedSession 의 매칭 루프는 전부
    // main 스레드 동기 작업이라, 무캡 Promise.all 은 온디스크 상한(200MB)만큼을 한 덩어리로
    // 밀어넣는다. 그동안 창 닫기 flush handshake(2s 타임아웃)·업데이터 이벤트·모든 IPC 가 멈춘다.
    // 팬아웃을 캡하고 세션 사이마다 이벤트 루프에 양보한다(QA19 코사인 루프와 같은 처방).
    const perSession = await mapWithConcurrency(
      entries,
      SESSION_FANOUT_LIMIT,
      async (e) => {
        // QA: per-session fail-safe — readSessionMeta 는 실제 I/O 오류(EBUSY 등) 시 throw 한다.
        // 격리하지 않으면 세션 1개의 일시 잠금이 Promise.all 전체를 reject 시켜 검색이 통째로
        // 빈 결과가 된다(의미검색 runSemanticSearch 와 동일하게 해당 문서만 skip).
        // perf(QA post-v0.31.14): 키워드 검색은 session.json(pageTexts/summaries/fileName)만
        // 쓰고 벡터 blob(index.bin)은 안 쓴다. readSession 은 index.bin 까지 읽어 ArrayBuffer 를
        // 복사 할당(세션당 ~1–2MB) 후 즉시 버렸다 — 매 검색마다 전 문서의 blob 을 병렬로 읽어
        // 디스크 I/O + 힙 스파이크를 낭비. readSessionMeta 로 교체해 session.json 만 읽는다
        // (의미검색 경로가 이미 채택한 최적화). index.bin 일시 잠금이 결과 누락을 유발하지도 않음.
        try {
          const loaded = await readSessionMeta(sessionsDir, e.docHash);
          if (!loaded) return null;
          return searchPersistedSession(
            // QA35(W14): 매핑은 session-search.ts 의 테스트된 헬퍼로 — 이 파일은 커버리지 밖이다.
            toSearchableMeta(e),
            loaded.session,
            query,
          );
        } catch {
          return null;
        }
      },
    );
    const results = perSession.filter((r): r is GlobalSearchResult => r !== null);
    return rankSearchResults(results, 50);
  });

  // 전체 문서 의미(임베딩) 검색 — 코사인 계산을 main 에서 수행해 무거운 페이로드(세션 본문+벡터 blob)가
  // IPC 를 횡단하지 않게 한다. 렌더러는 질의 임베딩(checkEmbedModel 출처 model + dim)만 전달하고
  // 작은 결과(docHash/score/snippets)만 수신. 상세: semantic-search.ts.
  ipcMain.handle('session:searchSemantic', async (
    _event,
    queryEmbedding: unknown,
    model: unknown,
    dim: unknown,
  ): Promise<SemanticSearchResponse> => {
    const empty: SemanticSearchResponse = { results: [], excludedCount: 0 };
    // 입력 검증 — 손상/폭주 renderer 방어. 무효 입력은 빈 결과(렌더러가 키워드 모드로 안내).
    if (typeof model !== 'string' || model.length === 0) return empty;
    if (typeof dim !== 'number' || !Number.isInteger(dim) || dim <= 0 || dim > 8192) return empty;
    if (!Array.isArray(queryEmbedding) || queryEmbedding.length !== dim) return empty;
    for (const n of queryEmbedding) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return empty;
    }
    return runSemanticSearch(sessionsDir, queryEmbedding as number[], model, dim);
  });

  // ─── multi-doc Phase 3: 컬렉션 영속화 (module-1) ───
  // Design Ref: multi-doc-phase3.design.md §4. 검증·LRU·원자적 저장은 collections-store 에 위임.
  let collectionsWriteChain: Promise<unknown> = Promise.resolve();
  function serializeCollectionsWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = collectionsWriteChain.then(task, task);
    collectionsWriteChain = next.catch(() => undefined);
    return next;
  }

  ipcMain.handle('collections:list', async () => {
    return listCollections(collectionsFile);
  });

  ipcMain.handle('collections:save', async (_event, input: unknown) => {
    const p = input as { id?: unknown; name?: unknown; docHashes?: unknown } | null;
    if (!p || typeof p.name !== 'string' || !Array.isArray(p.docHashes)) return { ok: false };
    const saveInput = {
      id: typeof p.id === 'string' ? p.id : undefined,
      name: p.name,
      docHashes: p.docHashes as unknown[] as string[],
    };
    return serializeCollectionsWrite(() => saveCollection(collectionsFile, saveInput, Date.now()));
  });

  ipcMain.handle('collections:delete', async (_event, id: unknown) => {
    return serializeCollectionsWrite(() => deleteCollection(collectionsFile, id));
  });

  // 열기 시 최근 사용 표시 — 세션의 session:load 내 touchSession 과 같은 역할(collections-store
  // 주석 참조: 없으면 LRU 가 "최근 편집순" 으로 축출한다). 쓰기이므로 같은 체인에 직렬화한다.
  ipcMain.handle('collections:touch', async (_event, id: unknown) => {
    return serializeCollectionsWrite(() => touchCollection(collectionsFile, id, Date.now()));
  });

  ipcMain.handle('ollama:status', async () => {
    try {
      return await ollamaManager.getStatus();
    } catch (err) {
      console.error('[ollama:status] failed:', err);
      return { installed: false, running: false, models: [], managed: false };
    }
  });

  ipcMain.handle('ollama:install', async (_event) => {
    try {
      return await ollamaManager.install();
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Ollama 설치 실패' };
    }
  });

  ipcMain.handle('ollama:start', async () => {
    try {
      return await ollamaManager.start();
    } catch (err) {
      console.error('[ollama:start] failed:', err);
      return false;
    }
  });

  ipcMain.handle('ollama:stop', async () => {
    try {
      // ollamaManager.stop() 은 void 반환 → 성공 시 명시적으로 true 전달해 preload 타입과 일치
      await ollamaManager.stop();
      return true;
    } catch (err) {
      console.error('[ollama:stop] failed:', err);
      return false;
    }
  });

  ipcMain.handle('ollama:pull-model', async (_event, model: string) => {
    // R38 P1: ai:generate 와 동일한 model 안전 문자집합(MODEL_NAME_RE)을 공유 — 단일 출처.
    if (!isValidModelName(model)) {
      return { success: false, error: 'Invalid model name' };
    }
    try {
      return await ollamaManager.pullModel(model);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : '모델 다운로드 실패' };
    }
  });

  // R44(R43 후속 F9): 진행 중인 모델 다운로드 취소. Ollama 는 부분 다운로드 레이어를
  // 캐시하므로 중단해도 다음 pull 에서 이어받는다 — "취소" 의 멘탈 모델과 일치시키고,
  // orphan pull 이 후속 수동 pull 을 '이미 진행 중' 에러로 차단하던 문제를 해소.
  ipcMain.handle('ollama:cancel-pull', async () => {
    try {
      await ollamaManager.killPullProcess();
      return { success: true };
    } catch (err) {
      console.error('[ollama:cancel-pull] failed:', err);
      return { success: false };
    }
  });

  ipcMain.handle('ollama:list-models', async () => {
    try {
      return await ollamaManager.listModels();
    } catch (err) {
      console.error('[ollama:list-models] failed:', err);
      return [];
    }
  });

  // ─── AI 요약 (Main 프로세스에서 API 키를 사용하여 직접 호출) ───

  ipcMain.handle('ai:generate', async (event, requestId: string, request: {
    text: string;
    type: 'full' | 'chapter' | 'keywords' | 'qa' | 'custom';
    provider: 'ollama' | 'claude' | 'openai' | 'gemini';
    model: string;
    ollamaBaseUrl: string;
    temperature?: number;
    language?: string;
    customPrompt?: string;
  }) => {
    // R38 P1: 입력 검증 전체를 ipc-validators 의 순수 함수로 위임 (행위 검증 가능).
    // 검증 순서·거부 메시지는 ipc-validators.test.ts 가 회귀로 가드한다. SSRF(localhost)
    // 가드 · model 정규식 · 길이 캡 · provider/type/language 화이트리스트가 모두 포함됨.
    const valid = validateGenerateRequest(requestId, request);
    if (!valid.ok) {
      return { success: false, error: valid.error };
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { success: false, error: '윈도우를 찾을 수 없습니다.' };

    const apiKey = request.provider !== 'ollama'
      ? apiKeyStore.load(request.provider)
      : undefined;

    // QA28(C-Low): R39 가 ai:check-available 에서만 닫은 포트-스캔 오라클의 형제 경로 —
    // isLocalhostHost 는 포트를 보지 않고, ECONNREFUSED 와 그 외 에러가 서로 다른 errorKey 를
    // 갖는다. embeddings/vision/check-available 과 동일하게 저장된 설정의 정규 URL 만 쓴다.
    //
    // QA30(C-5): 이 `await loadSettings()` 는 **try 밖**에 있었다. QA24 가 loadSettings 를
    // throw 형으로 바꾼 뒤 호출자 스윕이 여기서 멈춘 것이다(같은 커밋이 :674 는 감쌌고
    // :1204·:1324·:1369 는 각자 try 안이다). settings.json 은 요약 청크마다 읽히는 핫패스라
    // 잠금이 한 번 겹치면 preflight 가 던지고, 바깥 catch 가 그것을 GENERATE_FAIL 로 뭉개
    // **"Ollama가 실행 중이 아닙니다" 같은 행동 가능한 안내 대신 `EBUSY: … settings.json`
    // 원문이 요약 실패 배너로** 떴다(실측). 저장된 URL 조회는 정책 조회일 뿐이므로, 실패하면
    // 요청측 URL 로 폴백한다 — 그 값은 validateGenerateRequest 의 SSRF 가드를 이미 통과했다.
    let effective = request;
    if (request.provider === 'ollama') {
      let storedUrl: string | undefined;
      try {
        storedUrl = (await loadSettings()).ollamaBaseUrl as string;
      } catch (err) {
        console.warn('[ai:generate] settings 조회 실패 — 요청 URL 로 폴백:', (err as Error)?.message);
      }
      effective = { ...request, ollamaBaseUrl: storedUrl || request.ollamaBaseUrl };
    }

    try {
      await generate(requestId, effective, apiKey, win);
      return { success: true };
    } catch (err) {
      const error = err as Error & { code?: string; errorKey?: string; errorParams?: Record<string, string> };
      // QA7: errorKey/errorParams 전파 — 렌더러가 translateMainError 로 UI 언어에 맞게 표시
      // (pull/install 경로와 동일 계약). errorKey 없는 에러는 종전대로 error 원문 fallback.
      return {
        success: false,
        error: error.message,
        code: error.code,
        errorKey: error.errorKey,
        errorParams: error.errorParams,
      };
    }
  });

  ipcMain.handle('ai:abort', (_event, requestId: string) => {
    if (!isValidRequestId(requestId, 256)) {
      return { success: false, error: 'Invalid requestId' };
    }
    abortGenerate(requestId);
    // R31 (v0.18.18 patch): Vision 측은 `vision:${rid}` 로 namespacing 됐으므로 prefix
    // 버전도 시도. renderer 는 bare id 만 알면 되도록 main 이 양쪽을 흡수.
    abortGenerate(`vision:${requestId}`);
    return { success: true };
  });

  // QA30(C-5): 이 핸들러에는 **try 가 아예 없었다**. QA24 가 loadSettings 를 throw 형으로 바꾼
  // 뒤로는 settings.json 잠금 한 번에 채널이 reject 되는데, preload 계약은 `Promise<boolean>` 이라
  // 렌더러 isAvailable() 이 예상 못 한 예외를 받는다(실측: rejected "EBUSY: … settings.json").
  // 계약대로 false 로 수렴시킨다 — "사용 불가" 는 이 채널이 이미 표현할 수 있는 결과이고,
  // 사용자에겐 재시도 가능한 상태로 보인다.
  ipcMain.handle('ai:check-available', async (_event, provider: string, _ollamaBaseUrl: string) => {
    // R38 P1: provider 화이트리스트 + ollama localhost SSRF 가드를 ipc-validators 로 위임.
    if (!isValidProvider(provider)) return false;
    // R39 (v0.18.26): SSRF 포트-스캔 오라클 차단. 이전엔 renderer 가 전달한 URL 을 그대로
    // checkAvailability 에 넘겨, 손상된 렌더러가 `ai:check-available('ollama', 'http://127.0.0.1:<임의포트>')`
    // 를 per-call 로 호출하며 임의 localhost 포트를 스윕하는 프로브 오라클이 됐다(host/protocol 은
    // 검증되나 port 미검증). embeddings/vision 핸들러와 동일하게 settings store 의 정규 URL 만
    // 사용해 renderer 인자를 신뢰 경계 밖으로 밀어낸다. renderer 의 isAvailable() 은 항상 저장된
    // settings.ollamaBaseUrl 로 호출하므로(저장 전 임의 입력 테스트 경로 없음) UX 영향 없음.
    // QA30(C-5): 저장된 URL 조회 실패는 계약대로 false (핸들러 위 주석 참조).
    let ollamaBaseUrl = _ollamaBaseUrl;
    if (provider === 'ollama') {
      try {
        ollamaBaseUrl = ((await loadSettings()).ollamaBaseUrl as string) || 'http://localhost:11434';
      } catch (err) {
        console.warn('[ai:check-available] settings 조회 실패:', (err as Error)?.message);
        return false;
      }
    }
    if (!isValidOllamaBaseUrl(ollamaBaseUrl, provider)) return false;
    const apiKey = provider !== 'ollama' ? apiKeyStore.load(provider) : undefined;
    return checkAvailability(provider, ollamaBaseUrl, apiKey);
  });

  // ─── Vision 공통: Ollama Vision 모델 자동 선택 (판정은 vision-model.ts) ───

  async function resolveVisionModel(errorPrefix: string) {
    // QA30(C-5): loadSettings 의 fs 에러를 그대로 올리면 아래 두 핸들러의 catch 가 그 message 를
    // `error` 로 IPC 에 실어 보낸다 — **userData 절대경로가 페이로드에 담긴다**(실측:
    // `{"success":false,"error":"EBUSY: … open 'C:\\Users\\…\\settings.json'"}`). apikey:* 가
    // QA6-A 에서 명시적으로 금지한 정책이라 같은 규칙을 적용한다: generic 메시지 + code.
    let settings: Record<string, unknown>;
    try { settings = await loadSettings(); } catch (err) {
      // 원문(경로 포함)은 main 로그에만 — 아래 throw 는 경로를 담지 않는다.
      console.warn('[vision] settings 조회 실패:', (err as Error)?.message);
      throw Object.assign(new Error(SETTINGS_READ_FAILED_MSG), { code: 'SETTINGS_READ_FAILED', errorKey: 'settingsReadFailed' });
    }
    const provider = (settings.provider as 'ollama' | 'claude' | 'openai' | 'gemini') || 'ollama';
    const ollamaBaseUrl = (settings.ollamaBaseUrl as string) || 'http://localhost:11434';
    let model = (settings.model as string) || '';
    // 선택한 모델이 이미지를 읽으면(전용 Vision 모델 · gemma4) 그대로 쓴다. 아닐 때만 설치 목록을 조회한다.
    if (provider === 'ollama' && !isOllamaVisionModel(model)) {
      const picked = pickOllamaVisionModel(model, await ollamaManager.listModels());
      if (!picked) {
        // QA36: code 가 없으면 visionErrorPayload 가 실을 것이 없고, 렌더러(pdf-parser)는 code 없는 OCR 실패를
        // 쪽마다 삼킨다 — gemma3 사용자의 스캔 PDF 가 "PDF 품질을 확인해주세요" 로 끝났다(해결책은 모델 교체인데).
        // 렌더러가 이 code 로 안내를 고른다. errorKey 는 싣지 않는다(문구는 렌더러 쪽 매핑의 몫).
        throw Object.assign(
          new Error(`${errorPrefix} Vision 모델이 필요합니다. 설정에서 모델을 gemma4:e2b 로 바꾸거나 llava 모델을 설치해주세요.`),
          { code: 'VISION_MODEL_MISSING' },
        );
      }
      model = picked;
    }
    const apiKey = provider !== 'ollama' ? apiKeyStore.load(provider) : undefined;
    return { provider, model, ollamaBaseUrl, apiKey };
  }

  /**
   * Vision/OCR 실패의 IPC 페이로드 — `ai:generate` 와 **같은 계약**으로 통일한다(QA30).
   *
   * ① A축 배선: ai-service 의 callVision 공통 후처리가 붙이는 `code`/`errorKey`/`errorParams`
   *    (BLOCKED · EMPTY_RESPONSE · API_KEY_INVALID)를 그대로 실어 렌더러가 translateMainError
   *    로 UI 언어에 맞게 표시하게 한다. 종전에는 abort 만 code 를 붙이고 나머지는 message 만
   *    보내 정보가 IPC 경계에서 전량 소실됐다.
   * ② C-5: **raw fs 에러의 message 는 싣지 않는다**(EBUSY + userData 절대경로가 페이로드에
   *    담기던 것 — apikey:* 가 QA6-A 에서 금지한 정책). 판정은 "Node errno 형태의 code 를
   *    가졌는데 errorKey 는 없는 에러" 로 좁힌다: main 이 스스로 만든 안내 문구
   *    ("Vision 모델이 필요합니다…", "설정을 읽을 수 없어…")는 사용자가 행동할 수 있는
   *    정보라 그대로 보존해야 하고, 그것들은 errno code 를 갖지 않는다.
   */
  const ERRNO_RE = /^E[A-Z]+$/;
  function visionErrorPayload(
    err: unknown,
    genericMessage: string,
  ): { success: false; error: string; code?: string; errorKey?: string; errorParams?: Record<string, string> } {
    const e = err as Error & { code?: string; errorKey?: string; errorParams?: Record<string, string> };
    const msg = err instanceof Error ? err.message : genericMessage;
    if (msg === 'Aborted' || e?.code === 'ABORT_ERR') {
      return { success: false, error: 'Aborted', code: 'ABORTED' };
    }
    const isRawFsError = !e?.errorKey && typeof e?.code === 'string' && ERRNO_RE.test(e.code);
    return {
      success: false,
      error: isRawFsError ? genericMessage : msg,
      ...(e?.code ? { code: e.code } : {}),
      ...(e?.errorKey ? { errorKey: e.errorKey } : {}),
      ...(e?.errorParams ? { errorParams: e.errorParams } : {}),
    };
  }

  // R38 P1: validateImageBase64 는 ipc-validators.ts 로 이동 (행위 검증 가능).

  // R30 P2 (v0.18.18): requestId 선택 인자 추가 — renderer 가 ai:abort 로 in-flight Vision
  // 호출을 즉시 취소할 수 있도록 함. 이전엔 사용자 Stop 도 in-flight Vision (특히 cloud) 을
  // 끊지 못해 토큰이 끝까지 청구되던 결함.
  //
  // R31 (v0.18.18 patch): activeRequests Map 이 generate/embed/vision 호출 사이에 공유되어
  // requestId 충돌 시 (예: 손상된 renderer 가 같은 id 재사용) 다른 path 의 entry 가 controller
  // identity 미일치로 leak 됐다. Vision 측에서만 `vision:` prefix 로 namespacing 해 충돌 차단.
  // ai:abort 가 양쪽 모두 시도하므로 renderer 는 prefix 를 알 필요 없음.
  ipcMain.handle('ai:analyze-image', async (_event, imageBase64: string, requestId: unknown) => {
    if (!validateImageBase64(imageBase64)) {
      return { success: false, error: '이미지 데이터가 유효하지 않습니다.' };
    }
    // C5-L(QA cycle5): 캡을 ai:generate/ai:abort(isValidRequestId 256)와 단일화. 이전 128 캡은
    // 129~256자 id 를 여기서만 무음 null 강등해 "요청은 진행되는데 abort 불가(Stop 후에도
    // 과금 지속)" 계약 틈새였다(실사용 id 는 randomUUID 36자라 미도달 — 정합성 결함).
    const rawRequestId = isValidRequestId(requestId) ? requestId : null;
    const visionRequestId = rawRequestId ? `vision:${rawRequestId}` : null;
    let controller: AbortController | undefined;
    if (visionRequestId) {
      controller = new AbortController();
      registerEmbedRequest(visionRequestId, controller);
    }
    try {
      const { provider, model, ollamaBaseUrl, apiKey } = await resolveVisionModel('이미지 분석을 위해');
      const description = await analyzeImage(imageBase64, provider, model, ollamaBaseUrl, apiKey, controller?.signal);
      return { success: true, description };
    } catch (err) {
      // R31 P2 (v0.18.19): 매직 문자열 'Aborted' 대신 code 필드 사용 — generate path 의
      // `code: 'ABORTED'` 와 일관, renderer 가 code 로 매핑 가능.
      // QA30(A축 배선): callVision 이 붙인 `code`/`errorKey`/`errorParams`(BLOCKED /
      // EMPTY_RESPONSE / API_KEY_INVALID)가 **여기서 전량 버려지고** 있었다 — ai:generate 는
      // 같은 3필드를 이미 싣는데 Vision/OCR 만 abort 외에는 message 만 보냈다. 소비자
      // (pdf-parser)는 code 가 오면 바로 동작하도록 돼 있어, 마지막 한 칸만 끊겨 있던 상태다.
      return visionErrorPayload(err, 'Vision 분석 실패');
    } finally {
      if (visionRequestId && controller) unregisterEmbedRequest(visionRequestId, controller);
    }
  });

  // ─── OCR (스캔 PDF 텍스트 추출) ───

  // v0.18.20 R32 P2: requestId 선택 인자 추가 — renderer 가 ai:abort 로 in-flight OCR 호출을
  // 즉시 취소할 수 있도록 함. R30 P2 가 ai:analyze-image 만 고치고 OCR 경로는 누락되어 있었다.
  // 클라우드 OCR 은 BATCH_SIZE=8 (cloud) × ~90s 호출이라 Stop 클릭 후에도 in-flight 8건이
  // 끝까지 진행되며 토큰 비용 청구되던 결함 (R32 Surface 2 P2). analyze-image 와 동일한
  // `vision:` prefix namespacing 으로 activeRequests 충돌 방지.
  ipcMain.handle('ai:ocr-page', async (_event, imageBase64: string, requestId: unknown) => {
    if (!validateImageBase64(imageBase64)) {
      return { success: false, error: '이미지 데이터가 유효하지 않습니다.' };
    }
    // C5-L: analyze-image 와 동일 — 캡 256 단일화(isValidRequestId).
    const rawRequestId = isValidRequestId(requestId) ? requestId : null;
    const visionRequestId = rawRequestId ? `vision:${rawRequestId}` : null;
    let controller: AbortController | undefined;
    if (visionRequestId) {
      controller = new AbortController();
      registerEmbedRequest(visionRequestId, controller);
    }
    try {
      const { provider, model, ollamaBaseUrl, apiKey } = await resolveVisionModel('OCR을 위해');
      const text = await analyzeImageForOcr(imageBase64, provider, model, ollamaBaseUrl, apiKey, controller?.signal);
      return { success: true, text };
    } catch (err) {
      // QA30(A축 배선): analyze-image 와 동일 — code/errorKey/errorParams 를 그대로 싣는다.
      return visionErrorPayload(err, 'OCR 실패');
    } finally {
      if (visionRequestId && controller) unregisterEmbedRequest(visionRequestId, controller);
    }
  });

  // ─── 임베딩 (RAG용) ───

  ipcMain.handle('ai:embed', async (_event, texts: unknown, requestId: unknown) => {
    // R38 P1: texts 배열 검증(1-200개, 각 1-32000자)을 ipc-validators 로 위임.
    const textsCheck = validateEmbedTexts(texts);
    if (!textsCheck.ok) {
      return { success: false, error: textsCheck.error };
    }
    // R28 P2 (v0.18.12): 동시 임베딩 호출 캡 —
    // 손상되거나 폭주하는 renderer 가 단시간에 다수 요청을 발사해 OpenAI 토큰 비용을
    // amp 하거나 Ollama 백엔드를 마비시키는 자기-DoS 경로 차단. 정상 사용 (RAG 인덱스
    // 빌드 시 50개씩 배치) 에서는 동시 in-flight 가 1~2개라 4 이면 헤드룸이 충분하다.
    if (activeEmbedRequests >= MAX_CONCURRENT_EMBED_REQUESTS) {
      return { success: false, error: '동시 임베딩 요청 한도 초과. 잠시 후 다시 시도해주세요.' };
    }
    // R29 (v0.18.13): 카운터 증가를 try 블록 *안*으로 이동.
    // 이전엔 controller/registerEmbedRequest 등록이 동기 throw 할 경우 카운터가
    // 증가만 되고 finally 에 도달하지 못해 영구 leak 됐다. 4 회 leak 후 self-DoS 발생.
    // C5-L: Vision/OCR 경로와 동일 — 캡 256 단일화(isValidRequestId).
    const validRequestId = isValidRequestId(requestId) ? requestId : null;
    let counted = false;
    let controller: AbortController | undefined;
    try {
      activeEmbedRequests++;
      counted = true;
      if (validRequestId) {
        controller = new AbortController();
        registerEmbedRequest(validRequestId, controller);
      }
      // QA30(C-5): fs 원문(경로 포함)은 로그에만 — IPC 로는 generic + code (SETTINGS_READ_FAILED_MSG).
      let settings: Record<string, unknown>;
      try { settings = await loadSettings(); } catch (err) {
        console.warn('[ai:embed] settings 조회 실패:', (err as Error)?.message);
        return { success: false, error: SETTINGS_READ_FAILED_MSG, code: 'SETTINGS_READ_FAILED', errorKey: 'settingsReadFailed' };
      }
      const provider = (settings.provider as 'ollama' | 'claude' | 'openai' | 'gemini') || 'ollama';
      const ollamaBaseUrl = (settings.ollamaBaseUrl as string) || 'http://localhost:11434';
      const apiKey = provider !== 'ollama' ? apiKeyStore.load(provider) : undefined;
      // QA post-v0.31.14: Ollama 임베딩 모델을 ai:check-embed-model 과 동일하게 해석해 넘긴다.
      // 이전엔 모델을 undefined 로 넘겨 embedOllama 가 OLLAMA_EMBED_MODELS[0](nomic-embed-text)로
      // 폴백했는데, check-embed-model 은 "설치된 첫 임베딩 모델"(예: mxbai-embed-large)을 반환한다.
      // nomic 미설치 + 다른 임베딩 모델만 있는 환경에서 check 는 available 이라 보고하지만 embed 는
      // 404 로 실패 → buildRagIndex/시맨틱검색이 조용히 키워드로 강등되는 divergence. 같은 해석을
      // 공유해 제거(Claude 는 Ollama fallback 이므로 동일 처리). openai/gemini 는 고정 단일 모델이라 무관.
      let embeddingModel: string | undefined;
      if (provider === 'ollama' || provider === 'claude') {
        const installed = await ollamaManager.listModels();
        embeddingModel = (await checkEmbeddingAvailability(ollamaBaseUrl, installed)) ?? undefined;
      }
      // R38 P1: texts 는 validateEmbedTexts 가 string[] 임을 이미 보증 (위 early return).
      // 검증을 별도 함수로 분리하면서 Array.isArray 의 흐름 narrowing 이 소실되므로 명시 cast.
      const result = await generateEmbeddings(texts as string[], provider, ollamaBaseUrl, apiKey, embeddingModel, controller?.signal);
      if (!result) {
        return { success: false, error: '임베딩 생성 불가 (해당 프로바이더 미지원)' };
      }
      // R38 P1: IPC 경계에서 빈 벡터/NaN/Infinity 검증 — 벡터 스토어 오염 방지 (ipc-validators).
      const embCheck = validateEmbeddings(result.embeddings);
      if (!embCheck.ok) {
        return { success: false, error: embCheck.error };
      }
      return { success: true, embeddings: result.embeddings, model: result.model };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '임베딩 생성 실패';
      // Aborted 는 renderer 가 이미 취소를 알고 있으므로 조용히 반환 (로깅 생략)
      const isAbort = msg === 'Aborted' || (err as Error & { code?: string })?.code === 'ABORT_ERR';
      return { success: false, error: isAbort ? 'Aborted' : msg };
    } finally {
      // R29 (v0.18.13): controller identity 로 owner check —
      // 같은 requestId 가 in-flight 중 재진입했을 때, 본 finally 는 자신의 controller
      // 일 때만 entry 를 삭제해야 한다 (ai-service 내부에서 이미 registerEmbedRequest
      // 가 prev abort 후 새 controller 로 덮어쓰기 때문). identity 가 다르면 새 요청의
      // entry 가 살아남아 ai:abort 가 정상 작동.
      if (validRequestId && controller) unregisterEmbedRequest(validRequestId, controller);
      if (counted) activeEmbedRequests--;
    }
  });

  ipcMain.handle('ai:check-embed-model', async () => {
    try {
      const settings = await loadSettings();
      const provider = (settings.provider as 'ollama' | 'claude' | 'openai' | 'gemini') || 'ollama';
      if (provider === 'openai') {
        const apiKey = apiKeyStore.load('openai');
        return { available: !!apiKey, model: 'text-embedding-3-small' };
      }
      if (provider === 'gemini') {
        const apiKey = apiKeyStore.load('gemini');
        return { available: !!apiKey, model: GEMINI_EMBED_MODEL };
      }
      // Ollama or Claude (Ollama fallback)
      const ollamaBaseUrl = (settings.ollamaBaseUrl as string) || 'http://localhost:11434';
      const installed = await ollamaManager.listModels();
      const model = await checkEmbeddingAvailability(ollamaBaseUrl, installed);
      return { available: !!model, model: model || undefined };
    } catch {
      return { available: false };
    }
  });

  // ─── 파일 ───

  const MAX_EXPORT_SIZE = 10 * 1024 * 1024; // 10MB

  /**
   * 사용자가 고른 경로에 **원자적으로** 쓴다 — `.tmp` → `rename`(QA30 C-3).
   *
   * 네 스토어(settings/api-keys/collections/session)는 전부 이 패턴인데 **사용자에게 파일을
   * 돌려주는 두 채널만** 제자리 덮어쓰기였다. `writeFile` 은 `open(w)` 시점에 기존 내용을
   * 잘라내므로(실측: 원본 62바이트 → open 직후 0바이트) 쓰기 도중 실패하면 — PDF 내보내기의
   * ENOSPC 가 가장 개연성이 높다 — **이전 내보내기 결과가 파괴된 채 "저장 실패" 안내를 받는다.**
   * 사용자가 같은 이름으로 덮어쓰기를 승인한 파일이므로 유일 사본일 수 있다.
   *
   * tmp 는 대상과 **같은 디렉터리**에 만든다 → 같은 볼륨이라 rename 이 원자적이다(temp 디렉터리를
   * 쓰면 볼륨이 달라져 rename 이 복사로 퇴화하거나 EXDEV 로 실패한다). 실패 시 tmp 를 치워
   * 사용자 폴더에 찌꺼기를 남기지 않는다.
   */
  async function writeUserFileAtomic(
    filePath: string,
    data: string | Uint8Array,
    encoding?: 'utf-8',
  ): Promise<void> {
    const tmpPath = filePath + '.tmp';
    try {
      if (encoding) await fsp.writeFile(tmpPath, data as string, encoding);
      else await fsp.writeFile(tmpPath, data);
      await fsp.rename(tmpPath, filePath);
    } catch (err) {
      try { await fsp.unlink(tmpPath); } catch { /* 이미 없음 */ }
      throw err;
    }
  }
  ipcMain.handle('file:save', async (_event, content: unknown, defaultName: unknown) => {
    if (typeof content !== 'string' || typeof defaultName !== 'string') {
      return null;
    }
    if (content.length > MAX_EXPORT_SIZE) {
      return null;
    }
    const safeName = path.basename(defaultName).slice(0, 255);
    const { filePath } = await dialog.showSaveDialog({
      defaultPath: safeName,
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] },
      ],
    });
    if (filePath) {
      // 방어: 다이얼로그 필터 우회 시 허용 확장자만 저장
      const ext = path.extname(filePath).toLowerCase();
      if (!['.md', '.txt'].includes(ext)) {
        return null;
      }
      try {
        await writeUserFileAtomic(filePath, content, 'utf-8');
        return filePath;
      } catch (err) {
        // E2: 계약 = 취소 시 null, 쓰기 실패(EACCES/ENOSPC/EPERM 등) 시 reject. 이전엔 실패도
        // null 로 삼켜 렌더러가 "취소"와 구분 못 해 무음 실패였다 → throw 로 표면화(렌더러 catch
        // → "저장 실패" 안내). 원본 fs 에러는 경로를 포함할 수 있어 generic 메시지로 재throw.
        console.error('file:save writeFile failed:', err);
        throw new Error('file:save failed');
      }
    }
    return null;
  });

  // 요약 PDF 내보내기 — 렌더러가 새니타이즈된 HTML(safe-markdown 경유)을 보내면 잠금 오프스크린
  // BrowserWindow 에 로드 후 Electron 네이티브 printToPDF 로 변환한다(추가 의존성 없음). file:save 와
  // 동일 계약(성공 string / 취소·에러 null) + 크기 캡 + 확장자 화이트리스트.
  ipcMain.handle('file:export-pdf', async (_event, html: unknown, defaultName: unknown) => {
    if (typeof html !== 'string' || typeof defaultName !== 'string') return null;
    if (html.length > MAX_EXPORT_SIZE) return null;
    const safeName = path.basename(defaultName).slice(0, 255);
    const { filePath } = await dialog.showSaveDialog({
      defaultPath: safeName,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (!filePath) return null;
    if (path.extname(filePath).toLowerCase() !== '.pdf') return null;

    // 임시 HTML 을 파일로 써서 loadFile — data: URL 길이 한계/인코딩 부담 회피. 파일명은
    // randomUUID — 동시 export(빠른 더블클릭) 시 Date.now() 동일 ms 충돌로 한쪽 finally 가
    // 다른 쪽 파일을 unlink 하던 race 차단.
    const tmpHtml = path.join(app.getPath('temp'), `pdf-export-${randomUUID()}.html`);
    let win: BrowserWindow | null = null;
    try {
      await fsp.writeFile(tmpHtml, html, 'utf-8');
      // 잠금 렌더 컨텍스트: node 차단 + sandbox + JS 비활성(새니타이즈된 정적 HTML 이라 스크립트
      // 불필요) + 격리. 인쇄 외 어떤 능력도 노출하지 않는다.
      // QA28(C-MED): 이 창은 렌더러 CSP(`connect-src 'self'`·`img-src 'self' data:`) **밖**이다.
      // main 은 html 의 타입·길이만 보고 내용은 신뢰하므로, 침해된 렌더러가 `<img src="https://…?
      // <탈취데이터>">` 나 `<iframe src="file:///…">` 를 실어 보내면 사용자가 저장을 승인하는 순간
      // 렌더러 안에서는 CSP 로 막혀 있던 외부 요청·로컬 파일 로드가 여기서 실행된다(유일한 exfil
      // 채널). 격리 세션 + 임시 HTML 자신 외 모든 요청 차단 + 창 열기/내비게이션 거부로 닫는다.
      // PRINT_CSS·폰트는 전부 인라인이라 출력은 바뀌지 않는다.
      const exportSession = session.fromPartition(`export-${randomUUID()}`);
      const selfUrl = pathToFileURL(tmpHtml).href;
      exportSession.webRequest.onBeforeRequest((details, cb) => {
        cb({ cancel: details.url !== selfUrl });
      });
      win = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false, session: exportSession },
      });
      const w = win;
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('will-navigate', (e) => e.preventDefault());
      // 병리적 콘텐츠로 loadFile/printToPDF 가 무한 hang 시 오프스크린 창 누수 + 렌더러 영구
      // 대기(버튼 비활성 고착)를 막는 타임아웃 — reject 시 finally 가 창을 파괴하고 계약은 null 반환.
      const pdf = await Promise.race([
        (async () => { await w.loadFile(tmpHtml); return w.webContents.printToPDF({ printBackground: true }); })(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('printToPDF timeout')), 60000)),
      ]);
      await writeUserFileAtomic(filePath, pdf);
      return filePath;
    } catch (err) {
      // E2: 취소는 위에서 null 반환(try 진입 전), 여기 도달은 실제 실패(쓰기/printToPDF/타임아웃)
      // 이므로 throw 로 표면화 — 렌더러 catch 가 "PDF 내보내기 실패" 안내. (이전엔 null 무음)
      console.error('file:export-pdf failed:', err);
      throw new Error('file:export-pdf failed');
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
      fsp.unlink(tmpHtml).catch(() => { /* 임시 파일 정리 실패 무시 */ });
    }
  });

  // v0.17.7 (Hardening 2): 정확 호스트명 매칭으로 변경 — suffix 매칭은
  // gist.github.com 등 사용자 콘텐츠 도메인까지 허용하는 문제가 있었음
  const ALLOWED_EXTERNAL_HOSTS = new Set([
    'ollama.com', 'www.ollama.com',
    'anthropic.com', 'www.anthropic.com', 'console.anthropic.com', 'docs.anthropic.com',
    'openai.com', 'www.openai.com', 'platform.openai.com',
    'github.com', 'www.github.com',
  ]);

  ipcMain.handle('shell:open-external', async (_event, url: string) => {
    if (typeof url !== 'string') return;
    // R30 P2 (v0.18.18): 입력 길이 캡 — 다른 IPC 핸들러 패턴과 일치시키고,
    // 손상된 renderer 가 multi-MB 문자열을 보내 URL parser 에 부담을 주는 경로를 사전 차단.
    if (url.length > 2048) return;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') return;
      if (!ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) return;
      await shell.openExternal(url);
    } catch { /* 유효하지 않은 URL 무시 */ }
  });

  ipcMain.handle('file:open-pdf', async () => {
    const MAX_PDF_SIZE = MAX_PDF_SIZE_BYTES;
    // IPC 계약: 성공 시 {path, name, data}, 선택 취소 시 null, 그 외 모든 에러는 {error}.
    // try/catch 가 dialog.showOpenDialog 까지 포함해야 display server 에러 등 드문 예외도
    // rejection 대신 구조화된 error 로 변환됨 (호출자가 unhandled rejection 없이 처리 가능).
    try {
      const { filePaths } = await dialog.showOpenDialog({
        filters: [...DIALOG_FILTERS],
        properties: ['openFile'],
      });
      if (filePaths.length === 0) return null;
      const filePath = filePaths[0];
      // noUncheckedIndexedAccess: length 검사 후에도 좁힘 안됨. 명시적 가드.
      if (!filePath) return null;
      // fix-round1(item4): 다이얼로그 filters 는 사용자 선택을 안내할 뿐 강제하지 않는다 —
      // "파일 형식" 드롭다운을 "모든 파일"로 바꾸거나 경로를 직접 타이핑하면 임의 확장자가
      // 그대로 넘어온다. file:open-path 가 이미 하는 서버측 확장자 재검증을 여기도 건다.
      if (!isSupportedExtension(filePath)) {
        return { error: `${SUPPORTED_LABEL} 파일만 열 수 있습니다.`, errorKey: 'fileUnsupported', errorParams: { list: SUPPORTED_LABEL } };
      }
      // drop 핸들러와 동일한 방어 — 심볼릭 링크/비정규 파일 거부.
      const lstat = await fsp.lstat(filePath);
      if (lstat.isSymbolicLink()) {
        return { error: '심볼릭 링크는 열 수 없습니다.', errorKey: 'fileSymlink' };
      }
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        return { error: '일반 파일이 아닙니다.', errorKey: 'fileNotRegular' };
      }
      if (stat.size > MAX_PDF_SIZE) {
        return { error: '파일이 너무 큽니다 (최대 100MB).', errorKey: 'fileTooLarge' };
      }
      const buffer = await fsp.readFile(filePath);
      const arrayBuf = buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
        ? buffer.buffer
        : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      return {
        path: filePath,
        name: path.basename(filePath),
        data: arrayBuf,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      console.error('[file:open-pdf] failed:', err);
      // errorKey 는 렌더러가 UI 언어로 번역한다(translateMainError). 삼항이 아니라 분기로 쓰는 것은
      // i18n 계약 가드가 `errorKey: '리터럴'` 을 스캔하기 때문 — errno 리터럴이 키로 잡히지 않게.
      if (code === 'ENOENT') return { error: '파일을 찾을 수 없습니다.', errorKey: 'fileNotFound' };
      if (code === 'EPERM' || code === 'EACCES') return { error: '파일에 접근할 수 없습니다.', errorKey: 'fileAccessDenied' };
      return { error: '파일을 열 수 없습니다.', errorKey: 'fileOpenFailed' };
    }
  });

  // session-persistence(module-4): 최근목록에서 특정 경로의 PDF 를 다이얼로그 없이 재오픈.
  // file:open-pdf 와 동일한 보안 가드(.pdf 확장자 + 심볼릭링크 거부 + isFile + 100MB 캡)를
  // 적용해 임의 파일 읽기 표면을 차단한다. 경로는 manifest(사용자가 이전에 연 파일)에서 옴.
  ipcMain.handle('file:open-path', async (_event, targetPath: unknown) => {
    const MAX_PDF_SIZE = MAX_PDF_SIZE_BYTES;
    if (typeof targetPath !== 'string' || targetPath.length === 0 || targetPath.length > 4096) {
      return { error: '잘못된 경로입니다.', errorKey: 'fileInvalidPath' };
    }
    if (!isSupportedExtension(targetPath)) {
      return { error: `${SUPPORTED_LABEL} 파일만 열 수 있습니다.`, errorKey: 'fileUnsupported', errorParams: { list: SUPPORTED_LABEL } };
    }
    // QA20(B-MED): UNC(`\\server\share`) 차단 — 드롭 경로(will-navigate)는 "UNC 경로 차단:
    // 네트워크 읽기 방지"를 이미 하는데 이 경로만 빠져 있던 비대칭. 손상된 렌더러가 원격 경로를
    // 넘기면 lstat 만으로 Windows SMB 클라이언트가 깨어나 공격자 서버에 NTLM 자격증명을
    // 흘린다(오프라인 크래킹·릴레이). 널바이트도 함께 거부(경로 절단 방어).
    if (targetPath.startsWith('\\\\') || targetPath.startsWith('//') || targetPath.includes('\0')) {
      return { error: '잘못된 경로입니다.', errorKey: 'fileInvalidPath' };
    }
    try {
      const lstat = await fsp.lstat(targetPath);
      if (lstat.isSymbolicLink()) return { error: '심볼릭 링크는 열 수 없습니다.', errorKey: 'fileSymlink' };
      const stat = await fsp.stat(targetPath);
      if (!stat.isFile()) return { error: '일반 파일이 아닙니다.', errorKey: 'fileNotRegular' };
      if (stat.size > MAX_PDF_SIZE) return { error: '파일이 너무 큽니다 (최대 100MB).', errorKey: 'fileTooLarge' };
      const buffer = await fsp.readFile(targetPath);
      const arrayBuf = buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
        ? buffer.buffer
        : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      return { path: targetPath, name: path.basename(targetPath), data: arrayBuf };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      console.error('[file:open-path] failed:', err);
      if (code === 'ENOENT') return { error: '파일을 찾을 수 없습니다 (이동/삭제되었을 수 있습니다).', errorKey: 'fileNotFoundMoved' };
      if (code === 'EPERM' || code === 'EACCES') return { error: '파일에 접근할 수 없습니다.', errorKey: 'fileAccessDenied' };
      return { error: '파일을 열 수 없습니다.', errorKey: 'fileOpenFailed' };
    }
  });
}
