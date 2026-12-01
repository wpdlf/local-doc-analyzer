import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripJsComments } from '../../../shared/__tests__/helpers/source-scan';

// v0.18.5 T2 — `_translations` 가 export 되어 런타임 parity 검증이 가능해졌다.
// 이전에는 소스 파일을 regex 로 파싱해 "ko:"/"en:" 존재 여부만 확인했기 때문에
// `en: ''` 같은 빈 번역도 합격하는 갭이 있었다. 런타임 검증은 trim() 기반이라 강력.
//
// t() 런타임 테스트용 stub — store 와 electronAPI 는 t() 경로에서만 필요.
vi.stubGlobal('window', {
  electronAPI: {
    settings: { set: vi.fn(() => Promise.resolve()), get: vi.fn(() => Promise.resolve({})) },
    ai: { embed: vi.fn(), abort: vi.fn(() => Promise.resolve()) },
  },
});
vi.stubGlobal('localStorage', {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});
vi.stubGlobal('crypto', { randomUUID: () => 'uuid' });

// v0.18.5 T2 — 런타임 parity 는 `_translations` export 를 직접 읽어 "빈 문자열 / 공백만"
// 도 누락으로 간주한다. 소스 파싱 기반 체크는 `hasKo`/`hasEn` 정규식만 확인하므로
// `en: ''` 같은 번역 누락 회귀를 잡지 못했다 (Round 22 T2 지적).
describe('i18n key parity (ko/en) · 런타임 검증 (주)', () => {
  it('_translations export 가 작동한다 (최소 30 키)', async () => {
    const { _translations } = await import('../i18n');
    const keys = Object.keys(_translations);
    expect(keys.length).toBeGreaterThanOrEqual(30);
  });

  it('모든 엔트리의 ko 값이 공백 외 문자를 포함한다', async () => {
    const { _translations } = await import('../i18n');
    const empty: string[] = [];
    for (const [key, entry] of Object.entries(_translations) as Array<[string, { ko: string; en: string }]>) {
      if (!entry.ko || entry.ko.trim() === '') empty.push(key);
    }
    expect(empty, `ko 값이 빈/공백: ${empty.join(', ')}`).toEqual([]);
  });

  it('모든 엔트리의 en 값이 공백 외 문자를 포함한다', async () => {
    const { _translations } = await import('../i18n');
    const empty: string[] = [];
    for (const [key, entry] of Object.entries(_translations) as Array<[string, { ko: string; en: string }]>) {
      if (!entry.en || entry.en.trim() === '') empty.push(key);
    }
    expect(empty, `en 값이 빈/공백: ${empty.join(', ')}`).toEqual([]);
  });

  it('엔트리 구조는 항상 { ko, en } — 추가 언어 필드가 실수로 들어가지 않음', async () => {
    const { _translations } = await import('../i18n');
    const malformed: string[] = [];
    for (const [key, entry] of Object.entries(_translations) as Array<[string, Record<string, string>]>) {
      const fieldKeys = Object.keys(entry).sort();
      if (fieldKeys.length !== 2 || fieldKeys[0] !== 'en' || fieldKeys[1] !== 'ko') {
        malformed.push(`${key}:{${fieldKeys.join(',')}}`);
      }
    }
    expect(malformed, `잘못된 구조: ${malformed.join(', ')}`).toEqual([]);
  });

  it('보간 placeholder (`{name}`) 를 한 쪽만 가지는 비대칭 엔트리가 없다', async () => {
    const { _translations } = await import('../i18n');
    const mismatched: string[] = [];
    for (const [key, entry] of Object.entries(_translations) as Array<[string, { ko: string; en: string }]>) {
      const koParams = Array.from(entry.ko.matchAll(/\{(\w+)\}/g)).map((m) => m[1]).sort();
      const enParams = Array.from(entry.en.matchAll(/\{(\w+)\}/g)).map((m) => m[1]).sort();
      if (koParams.join(',') !== enParams.join(',')) {
        mismatched.push(`${key}: ko[${koParams}] vs en[${enParams}]`);
      }
    }
    expect(mismatched, `보간 비대칭: ${mismatched.join(' | ')}`).toEqual([]);
  });
});

// ─── 런타임 t() 동작 ───

// 2026-12: 기본 모델(gemma4:e2b)이 이미지를 읽게 됐다. 이미지 분석을 못 했을 때의 안내가 전용 모델(llava) 설치만
// 권하면, 이미 깔려 있는 기본 모델로 바꾸면 된다는 가장 쉬운 길을 사용자가 알 수 없다.
describe('이미지 분석 안내 문구', () => {
  it.each(['ai.imageAnalysisSkipped', 'settings.imageAnalysisDesc'])('%s 는 gemma4 와 llava 를 둘 다 알려 준다', async (key) => {
    const { _translations } = await import('../i18n');
    const entry = (_translations as Record<string, { ko: string; en: string }>)[key]!;
    for (const text of [entry.ko, entry.en]) {
      expect(text).toContain('gemma4');
      expect(text).toContain('llava');
    }
  });
});

describe('t() 런타임 동작', () => {
  beforeEach(async () => {
    // 모듈 캐시 리셋 없이도 상태만 초기화하면 됨 — store 는 모듈 싱글톤.
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' } }));
  });

  it('ko 언어에서 ko 번역 반환', async () => {
    const { t } = await import('../i18n');
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' } }));
    const out = t('pdfviewer.pageOf', { current: 1, total: 10 });
    expect(out).toBe('1 / 10 페이지');
  });

  it('en 언어에서 en 번역 반환', async () => {
    const { t } = await import('../i18n');
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'en' } }));
    const out = t('pdfviewer.pageOf', { current: 1, total: 10 });
    expect(out).toBe('Page 1 of 10');
  });

  it('보간 파라미터 누락 시 {name} 리터럴 반환 (silent 회귀 방지)', async () => {
    const { t } = await import('../i18n');
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' } }));
    // model 파라미터 누락 — 빈 params 전달
    const out = t('app.downloadingModel' as never, {} as never);
    expect(out).toContain('{model}');
  });

  it('알 수 없는 키는 키 문자열 자체를 반환 (런타임 방어)', async () => {
    const { t } = await import('../i18n');
    // TS 가 막지만 런타임 가드를 테스트하기 위해 cast.
    const out = (t as (k: string) => string)('__does_not_exist__');
    expect(out).toBe('__does_not_exist__');
  });

  it('숫자 파라미터도 String 변환되어 보간된다', async () => {
    const { t } = await import('../i18n');
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'en' } }));
    const out = t('pdfviewer.pageOf', { current: 42, total: 100 });
    expect(out).toBe('Page 42 of 100');
  });
});

// R44(R43 후속 F3/F8): main 구조화 메시지 번역 헬퍼 + 키 동기화 가드
describe('translateMainProgress / translateMainError', () => {
  it('main 이 방출하는 진행 키 전수가 i18n 에 정의돼 있다 (R44: 소스 정적 스캔 drift 가드)', async () => {
    // R44 F3: 이전의 하드코딩 키 목록은 main 에 새 키가 추가되는 방향의 drift 를 못 잡았다.
    // preload-shape 와 동일하게 main 소스를 정적으로 읽어 방출 집합을 추출, 양방향 가드.
    //
    // QA30(D3): 이 블록은 **원본 소스**를 읽고 있었다(QA29 가 헬퍼를 도입할 때 같은 파일의
    // 다른 블록만 고쳤다 — 임포트 한 줄이면 파일 단위 가드가 통과했기 때문이다). 실측:
    // ai-service.ts 맨 위에 `// probe: errorKey: 'zzzGhostKey' …` 주석 한 줄을 넣으면
    // `mainerr.zzzGhostKey 미정의` 로 **거짓 실패**했다(1 failed | 20 passed).
    //
    // 그리고 errorKey 절반은 아래 "errorKey ↔ i18n 사전 계약 가드(QA11)" 와 중복이었다 —
    // 그쪽은 main **디렉터리 전체**를 주석 제거 후 스캔하므로 여기(ollama-manager +
    // ai-service 두 파일)의 상위 집합이다. 중복을 지우고 여기서는 진행 키만 본다.
    const { _translations } = await import('../i18n');
    const managerSrc = stripJsComments(readFileSync(resolve(import.meta.dirname, '../../../main/ollama-manager.ts'), 'utf-8'));
    const progressSrc = stripJsComments(readFileSync(resolve(import.meta.dirname, '../../../main/ollama-pull-progress.ts'), 'utf-8'));

    const progKeys = new Set<string>();
    for (const m of managerSrc.matchAll(/sendProgress\(\{\s*key:\s*'([A-Za-z]+)'/g)) progKeys.add(m[1]!);
    for (const m of progressSrc.matchAll(/return\s*\{\s*key:\s*'([A-Za-z]+)'/g)) progKeys.add(m[1]!);
    progKeys.delete('raw'); // translateMainProgress 가 원문 passthrough 로 특수 처리
    expect(progKeys.size, '추출 실패 의심 — 정규식/소스 구조 확인').toBeGreaterThanOrEqual(12);
    for (const k of progKeys) {
      expect(_translations[`mainprog.${k}` as keyof typeof _translations], `mainprog.${k} 미정의`).toBeTruthy();
    }
  });

  it('이벤트를 현재 언어로 번역하고 params 를 치환한다', async () => {
    const { translateMainProgress } = await import('../i18n');
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'en' as const } }));
    expect(translateMainProgress({ key: 'pulling', params: { percent: '42%' } })).toBe('Downloading model... 42%');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' as const } }));
    expect(translateMainProgress({ key: 'pulling', params: { percent: '42%' } })).toBe('모델 다운로드 중... 42%');
  });

  it('raw 이벤트는 원문 passthrough, 비정상 입력은 빈 문자열', async () => {
    const { translateMainProgress } = await import('../i18n');
    expect(translateMainProgress({ key: 'raw', params: { text: 'Error: x' } })).toBe('Error: x');
    expect(translateMainProgress(undefined as never)).toBe('');
  });

  it('translateMainError — errorKey 우선, 없으면 error 원문, 둘 다 없으면 fallback', async () => {
    const { translateMainError } = await import('../i18n');
    const { useAppStore } = await import('../store');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'en' as const } }));
    expect(translateMainError({ error: '한국어 원문', errorKey: 'pullInProgress' }, 'fb'))
      .toBe('Another model download is already in progress. Please try again after it finishes.');
    expect(translateMainError({ errorKey: 'pullFailed', errorParams: { detail: 'exit code: 1' } }, 'fb'))
      .toBe('Model download failed: exit code: 1');
    expect(translateMainError({ error: 'raw error' }, 'fb')).toBe('raw error');
    expect(translateMainError({}, 'fb')).toBe('fb');
    useAppStore.setState((s) => ({ settings: { ...s.settings, uiLanguage: 'ko' as const } }));
  });
});

// QA11 D축: errorKey 는 타입 없는 `string` 이라, main 이 새 키를 실어 보내면서 i18n 사전에
// 등록하지 않아도 컴파일이 통과한다. 그러면 translateMainError 가 t() 미스로 raw 키
// (`mainerr.streamConnectFailed`) 를 그대로 화면에 노출한다. 손유지 목록 없이 main 소스에서
// errorKey 리터럴을 추출해 사전과 대조한다 (ipc-channel-contract.test.ts 와 동일 패턴).
describe('errorKey ↔ i18n 사전 계약 가드 (QA11)', () => {
  // QA28(B2-Low): 손유지 파일 목록(3개)이면 새 main 파일이 errorKey 를 방출할 때 어느 게이트에도
  // 걸리지 않는다 — 이 저장소의 최다 결함 클래스(열거 → 한 곳 누락). main 디렉터리 전체를 스캔.
  const MAIN_DIR = resolve(import.meta.dirname, '../../../main');
  // QA29(D1-2): 주석을 걷고 스캔한다 — 주석 안의 `errorKey: 'x'` 예시가 유령 키로 잡히면
  // 사전에 없는 키를 요구하는 거짓 실패가 나고, 반대로 코드에서 키를 지워도 설명 주석이
  // 남아 있으면 아래 "회귀 가드" 가 조용히 통과한다.
  const MAIN_SRC = readdirSync(MAIN_DIR)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => {
      try {
        return stripJsComments(readFileSync(resolve(MAIN_DIR, f), 'utf-8'));
      } catch {
        return '';
      }
    })
    .join('\n');

  /**
   * `errorKey:` 우변 표현식에 등장하는 모든 문자열 리터럴을 추출.
   * 단순 `errorKey: 'x'` 뿐 아니라 삼항(`cond ? 'a' : 'b'`) 의 양쪽 가지도 잡는다 —
   * withTransportErrorKey 가 코드에 따라 두 키 중 하나를 고르기 때문.
   */
  const emittedKeys = [...MAIN_SRC.matchAll(/errorKey:\s*([^,\n}]+)/g)]
    .flatMap((m) => [...m[1]!.matchAll(/['"]([A-Za-z0-9_]+)['"]/g)].map((q) => q[1]!));

  it('main 소스에서 errorKey 리터럴을 추출한다 (최소 10개)', () => {
    expect(new Set(emittedKeys).size).toBeGreaterThanOrEqual(10);
  });

  it('main 이 방출하는 모든 errorKey 가 ko/en 번역을 갖는다', async () => {
    const { _translations } = await import('../i18n');
    const dict = _translations as Record<string, { ko: string; en: string } | undefined>;
    const missing: string[] = [];
    for (const key of new Set(emittedKeys)) {
      const entry = dict[`mainerr.${key}`];
      if (!entry || !entry.ko.trim() || !entry.en.trim()) missing.push(key);
    }
    expect(missing).toEqual([]);
  });

  // 자동 업데이트의 errorKey 는 `errorKey: 'x'` 리터럴이 아니라 classifyUpdateError 의 반환값이라
  // 위 소스 스캔에 걸리지 않는다. update-policy 가 export 하는 집합을 런타임으로 대조한다.
  it('업데이트 errorKey 전체가 ko/en 번역을 갖는다', async () => {
    const { _translations } = await import('../i18n');
    const { UPDATE_ERROR_KEYS, classifyUpdateError } = await import('../../../main/update-policy');
    const dict = _translations as Record<string, { ko: string; en: string } | undefined>;
    const missing = [...UPDATE_ERROR_KEYS].filter((k) => {
      const entry = dict[`mainerr.${k}`];
      return !entry || !entry.ko.trim() || !entry.en.trim();
    });
    expect(missing).toEqual([]);
    // 분류기가 집합 밖의 키를 만들어내지 않는지도 함께 고정(미번역 키 방출 차단).
    const samples = ['ENOTFOUND', '404 not found', 'sha512 mismatch', 'weird failure', ''];
    for (const s of samples) {
      expect(UPDATE_ERROR_KEYS as readonly string[]).toContain(classifyUpdateError(new Error(s)));
    }
  });

  it('회귀 가드: QA11 에서 추가한 전송/크기 에러 키가 방출·번역된다', async () => {
    const { _translations } = await import('../i18n');
    const dict = _translations as Record<string, unknown>;
    for (const key of ['streamConnectFailed', 'streamTooLarge', 'streamLineTooLarge']) {
      expect(emittedKeys).toContain(key);
      expect(dict[`mainerr.${key}`]).toBeDefined();
    }
  });
});

// QA28(D): 정적 키 가드 — `t('key')`/`tr('key')` 리터럴 키가 사전에 없으면 TranslationKey 타입이
// 잡지만, `as TranslationKey` 캐스트·템플릿 조합(mainprog./mainerr.)은 타입을 우회한다. 반대로
// 사전에는 있는데 아무 소스도 참조하지 않는 고아 키는 삭제된 기능의 잔재이거나 오타 키다(이번
// 라운드 ai.serviceUnavailable·app.settingsBlocked·collection.savedEmpty 가 그 예). 둘 다 소스
// 스캔으로 대조한다. 허용 접두는 **명시적** 목록으로만 둔다.
describe('i18n 정적 키 가드 (QA28)', () => {
  const SRC_ROOT = resolve(import.meta.dirname, '../../..');
  // 동적 조합 키: translateMainProgress(`mainprog.${ev.key}`) / translateMainError(`mainerr.${errorKey}`).
  // 이 둘은 위 "errorKey ↔ i18n" 가드와 main 의 progress key 계약이 별도로 대조한다.
  // Task12: formatUnitLabel(citation.ts) 이 `citation.unit.${unitKind}` 로 동적 조합한다.
  // unitKind 는 닫힌 합타입(UnitKind = 'page'|'slide'|'chapter')이라 citation.unit.page/slide/
  // chapter 3개로 완결되며, citation.test.ts 의 formatUnitLabel 테스트가 세 값 모두를 실제로
  // 호출해 ko/en 라벨을 검증한다.
  // P4: formatUnitCount/formatUnitSpoken(citation.ts) 이 같은 방식으로 `unit.count.${unitKind}`·
  // `unit.countShort.${unitKind}`·`unit.spoken.${unitKind}` 를 조합한다 — 마찬가지로 닫힌
  // 합타입이라 각 3개(page/slide/chapter)로 완결되고, citation.test.ts 가 세 값 전부를 호출한다.
  const DYNAMIC_PREFIXES = ['mainprog.', 'mainerr.', 'citation.unit.', 'unit.count.', 'unit.countShort.', 'unit.spoken.'];
  const isDynamic = (k: string) => DYNAMIC_PREFIXES.some((p) => k.startsWith(p));

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      if (name.isDirectory()) {
        if (name.name !== '__tests__' && name.name !== 'node_modules') walk(resolve(dir, name.name), out);
      } else if (/\.(ts|tsx)$/.test(name.name) && !name.name.endsWith('.d.ts')) {
        out.push(resolve(dir, name.name));
      }
    }
    return out;
  }
  const rendererFiles = walk(resolve(SRC_ROOT, 'renderer'));
  const allFiles = [...rendererFiles, ...walk(resolve(SRC_ROOT, 'main')), ...walk(resolve(SRC_ROOT, 'preload')), ...walk(resolve(SRC_ROOT, 'shared'))];
  const I18N_FILE = resolve(SRC_ROOT, 'renderer/lib/i18n.ts');
  // QA29(D1-2): **주석을 걷고** 읽는다. 이 가드가 원본을 보던 동안, 고아 키 판정은 주석 한 줄로
  // 무력화됐다 — i18n.ts 에 가짜 키 `zzz.probeOrphan` 을 넣으면 빨개지지만(1 failed | 20 passed),
  // store.ts 주석에 그 문자열만 적으면 다시 초록이었다(21 passed). 아무 코드도 그 키를 쓰지
  // 않는데도. 반대 방향(주석 처리된 `t('없는키')` 가 거짓 실패를 만드는 것)도 함께 닫힌다.
  const read = (f: string) => stripJsComments(readFileSync(f, 'utf-8'));

  it('renderer 의 모든 t()/tr() 리터럴 키가 사전(ko·en)에 있다 (최소 300개)', async () => {
    const { _translations } = await import('../i18n');
    const dict = _translations as Record<string, { ko: string; en: string } | undefined>;
    const used = new Set<string>();
    // i18n.ts 자신은 제외 — 주석의 `tr('key')` 예시가 잡힌다(런타임 호출은 dispatcher 뿐).
    for (const f of rendererFiles.filter((x) => x !== I18N_FILE)) {
      for (const m of read(f).matchAll(/\b(?:t|tr)\(\s*['"]([A-Za-z0-9_.]+)['"]/g)) used.add(m[1]!);
    }
    expect(used.size).toBeGreaterThanOrEqual(300);
    const missing = [...used].filter((k) => !isDynamic(k) && (!dict[k] || !dict[k]!.ko.trim() || !dict[k]!.en.trim()));
    expect(missing, `사전에 없는 키: ${missing.join(', ')}`).toEqual([]);
  });

  it('사전의 모든 키가 소스 어딘가에서 문자열 리터럴로 참조된다 (고아 키 0)', async () => {
    const { _translations } = await import('../i18n');
    // i18n.ts 자신은 제외 — 정의 줄이 자기 키를 "참조"하는 것으로 잡히면 가드가 공허해진다.
    const src = allFiles.filter((f) => f !== I18N_FILE).map(read).join('\n');
    const orphans = Object.keys(_translations).filter((k) =>
      !isDynamic(k) && !src.includes(`'${k}'`) && !src.includes(`"${k}"`) && !src.includes(`\`${k}\``));
    expect(orphans, `어느 소스도 참조하지 않는 키: ${orphans.join(', ')}`).toEqual([]);
  });

  it('동적 접두 키(mainprog./mainerr.)는 실제로 사전에 존재한다 — 허용 목록이 공허하지 않다', async () => {
    const { _translations } = await import('../i18n');
    for (const p of DYNAMIC_PREFIXES) {
      expect(Object.keys(_translations).some((k) => k.startsWith(p)), `${p} 키가 사전에 없다`).toBe(true);
    }
  });
});

/**
 * QA34(L11): "PDF" 라는 말이 포맷 무관 경로에 남지 않는다.
 *
 * v1.8.0 에서 DOCX 가 들어오며 파싱 취소 버튼(`uploader.cancelParse`)이 Word 문서에도 "PDF 처리
 * 취소" 라고 말했다. 키를 열거하지 않고 도출한다: 값에 'PDF' 가 든 키가 **PDF 전용 모듈 밖**에서
 * 참조되면 실패. 진짜 PDF 기능(스캔 PDF OCR · PDF 로 내보내기 · 지원 포맷 나열)은 이유와 함께
 * 명시한 예외다 — 새 키가 여기 들어오려면 사람이 판단해야 한다.
 */
describe('포맷 무관 경로의 "PDF" 문구 가드 (QA34)', () => {
  const SRC_ROOT = resolve(import.meta.dirname, '../../..');
  // pdfjs 로만 도는 모듈 — 이 안의 PDF 문구는 정확하다.
  const PDF_ONLY_MODULES = ['renderer/lib/pdf-parser.ts', 'renderer/components/PdfViewer.tsx'];
  const PDF_FEATURE_KEYS = new Set([
    // Task3(P4 선행): uploader.notPdf 는 이제 {list} 로 포맷을 도출해 값 자체에 "PDF" 리터럴이
    // 남지 않는다(SUPPORTED_LABEL 이 채운다) — 그래서 이 스캔의 pdfKeys 후보에도 더는 안 걸린다.
    // 항목은 그 경위를 남기려 유지한다(제거해도 가드 결과는 같다).
    'uploader.ocrProgress', // 스캔 PDF OCR 은 PDF 파이프라인 전용 기능
    'settings.ocrTitle', 'settings.ocrLabel', 'settings.ocrDesc',
    'viewer.exportPdf', 'viewer.exportPdfAria', 'viewer.pdfFail', // 출력 포맷이 PDF
  ]);

  function walk(dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (e.name !== '__tests__') walk(resolve(dir, e.name), out); }
      else if (/\.tsx?$/.test(e.name)) out.push(resolve(dir, e.name));
    }
    return out;
  }

  function offenders(dict: Record<string, { ko: string; en: string }>, files: { rel: string; code: string }[]): string[] {
    const pdfKeys = Object.keys(dict).filter((k) => /PDF/.test(dict[k]!.ko) || /PDF/.test(dict[k]!.en));
    const out: string[] = [];
    for (const k of pdfKeys) {
      if (PDF_FEATURE_KEYS.has(k)) continue;
      for (const f of files) {
        if (PDF_ONLY_MODULES.includes(f.rel) || f.rel === 'renderer/lib/i18n.ts') continue;
        if (f.code.includes(`'${k}'`)) out.push(`${k} @ ${f.rel}`);
      }
    }
    return out;
  }

  it('PDF 문구 키는 PDF 전용 모듈이나 명시된 PDF 기능에서만 쓰인다', async () => {
    const { _translations } = await import('../i18n');
    const files = walk(resolve(SRC_ROOT, 'renderer')).map((f) => ({
      rel: f.slice(SRC_ROOT.length + 1).replace(/\\/g, '/'),
      code: stripJsComments(readFileSync(f, 'utf-8')),
    }));
    expect(files.some((f) => f.rel === 'renderer/App.tsx'), '스캔 범위 붕괴(경로 계산 확인)').toBe(true);
    // 이 가드가 처음 잡은 실결함: 탭 복원(tabs.ts)이 DOCX 에도 OCR 고지를 띄웠다 → PDF 판정을
    // pdf-parser 의 notifyRestoredEmptyPages 로 옮겨 닫았다(QA34).
    expect(offenders(_translations as never, files)).toEqual([]);
  });

  it('가드가 합성 위반을 실제로 잡는다 (양성 샘플)', () => {
    const dict = { 'x.neutral': { ko: 'PDF 처리 취소', en: 'Cancel PDF processing' } };
    expect(offenders(dict, [{ rel: 'renderer/App.tsx', code: "t('x.neutral')" }])).toEqual(['x.neutral @ renderer/App.tsx']);
    expect(offenders(dict, [{ rel: 'renderer/lib/pdf-parser.ts', code: "t('x.neutral')" }])).toEqual([]);
  });
});
