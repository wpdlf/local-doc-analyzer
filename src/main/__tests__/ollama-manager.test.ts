import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

// R38 P3 (test coverage): OllamaManager 의 network + process 생명주기 행위 검증.
//
// ollama-manager.ts(661줄)는 child_process(execFile/spawn)·http·fs·electron 의존으로 vitest 가
// 직접 import 불가했고(R15 H1 / R28 P2 회귀 영역) 단위 테스트가 0건이었다. 본 라운드에서 이들을
// 모킹하여 다음을 검증한다:
//   - listModels   : 1MB 응답 캡 / 손상 JSON / timeout / error → 안전 fallback([])
//   - healthCheck  : 200→true, 비-200/error/timeout→false
//   - isInstalled  : execFile error→false, 성공→true
//   - getStatus    : installed/running/models 합성
//   - pullModel    : 재진입 가드, exit code 매핑, spawn error
//   - stop/killPullProcess(win32): taskkill 실패 → SIGKILL fallback (R32 P3)
//
// 범위 밖(P4): downloadFile(리다이렉트/크기 캡), verifyInstallerSignature(powershell),
//   install* 오케스트레이션, start 의 health-retry 루프(실시간 타이머) — 통합/타이머 성격.

const M = vi.hoisted(() => ({
  httpGet: vi.fn(),
  execFile: vi.fn(),
  spawn: vi.fn(),
  spawned: [] as Array<EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid: number; kill: ReturnType<typeof vi.fn>; unref: ReturnType<typeof vi.fn> }>,
}));

vi.mock('child_process', () => ({
  execFile: (...a: unknown[]) => M.execFile(...a),
  spawn: (...a: unknown[]) => M.spawn(...a),
  ChildProcess: class {},
}));
vi.mock('http', () => ({ default: { get: (...a: unknown[]) => M.httpGet(...a) } }));
vi.mock('fs', () => ({ default: { existsSync: () => false } }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  BrowserWindow: class { static getAllWindows(): unknown[] { return []; } },
}));

import { OllamaManager } from '../ollama-manager';

/** 가짜 ChildProcess. */
function makeProc() {
  const p = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter; stderr: EventEmitter; pid: number;
    kill: ReturnType<typeof vi.fn>; unref: ReturnType<typeof vi.fn>;
  };
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.pid = 4242;
  p.kill = vi.fn();
  p.unref = vi.fn();
  return p;
}

/**
 * http.get 모킹 — 시나리오별 동작. healthCheck 는 cb 안에서 동기 resolve 하고, listModels 는
 * data/end 이벤트가 필요하므로 microtask 로 emit.
 */
function mockHttp(scenario: { statusCode?: number; body?: string; error?: boolean; timeout?: boolean }) {
  M.httpGet.mockImplementation((_opts: unknown, cb: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { destroy: () => void };
    req.destroy = vi.fn();
    if (scenario.error) {
      queueMicrotask(() => req.emit('error', new Error('ECONNREFUSED')));
      return req;
    }
    if (scenario.timeout) {
      queueMicrotask(() => req.emit('timeout'));
      return req;
    }
    const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void; destroy: () => void };
    res.statusCode = scenario.statusCode ?? 200;
    res.resume = vi.fn();
    res.destroy = vi.fn();
    cb(res);
    queueMicrotask(() => {
      if (scenario.body !== undefined) res.emit('data', Buffer.from(scenario.body));
      res.emit('end');
    });
    return req;
  });
}

beforeEach(() => {
  M.spawned.length = 0;
  M.spawn.mockImplementation(() => {
    const p = makeProc();
    M.spawned.push(p);
    return p;
  });
});

describe('listModels (http 응답 처리)', () => {
  it('정상 응답 → 모델명 배열', async () => {
    mockHttp({ body: JSON.stringify({ models: [{ name: 'gemma3' }, { name: 'llava' }] }) });
    expect(await new OllamaManager().listModels()).toEqual(['gemma3', 'llava']);
  });

  it('models 필드 없음 → 빈 배열', async () => {
    mockHttp({ body: JSON.stringify({}) });
    expect(await new OllamaManager().listModels()).toEqual([]);
  });

  it('손상된 JSON → 빈 배열 (안전 fallback)', async () => {
    mockHttp({ body: '{ not json' });
    expect(await new OllamaManager().listModels()).toEqual([]);
  });

  it('1MB 초과 응답 → 즉시 중단 + 빈 배열', async () => {
    mockHttp({ body: 'x'.repeat(1024 * 1024 + 10) });
    expect(await new OllamaManager().listModels()).toEqual([]);
  });

  it('연결 에러 → 빈 배열', async () => {
    mockHttp({ error: true });
    expect(await new OllamaManager().listModels()).toEqual([]);
  });

  it('타임아웃 → 빈 배열', async () => {
    mockHttp({ timeout: true });
    expect(await new OllamaManager().listModels()).toEqual([]);
  });
});

describe('healthCheck', () => {
  it('HTTP 200 → true', async () => {
    mockHttp({ statusCode: 200 });
    expect(await new OllamaManager().healthCheck()).toBe(true);
  });

  it('HTTP 500 → false', async () => {
    mockHttp({ statusCode: 500 });
    expect(await new OllamaManager().healthCheck()).toBe(false);
  });

  it('연결 에러 → false', async () => {
    mockHttp({ error: true });
    expect(await new OllamaManager().healthCheck()).toBe(false);
  });

  it('타임아웃 → false', async () => {
    mockHttp({ timeout: true });
    expect(await new OllamaManager().healthCheck()).toBe(false);
  });
});

describe('isInstalled (execFile)', () => {
  it('execFile 성공 → true', async () => {
    M.execFile.mockImplementation((...args: unknown[]) => {
      (args.find((a) => typeof a === 'function') as (e: unknown) => void)(null);
    });
    expect(await new OllamaManager().isInstalled()).toBe(true);
  });

  it('execFile error (미설치) → false', async () => {
    M.execFile.mockImplementation((...args: unknown[]) => {
      (args.find((a) => typeof a === 'function') as (e: unknown) => void)(new Error('not found'));
    });
    expect(await new OllamaManager().isInstalled()).toBe(false);
  });
});

describe('getStatus (합성)', () => {
  it('설치+실행 중 → installed/running/version/models 채워짐', async () => {
    const mgr = new OllamaManager();
    vi.spyOn(mgr, 'isInstalled').mockResolvedValue(true);
    vi.spyOn(mgr, 'healthCheck').mockResolvedValue(true);
    vi.spyOn(mgr, 'listModels').mockResolvedValue(['gemma3']);
    // getVersion(private) 은 execFile 사용
    M.execFile.mockImplementation((...args: unknown[]) => {
      (args.find((a) => typeof a === 'function') as (e: unknown, out: string) => void)(null, 'ollama version 0.5.0\n');
    });
    expect(await mgr.getStatus()).toEqual({
      installed: true, running: true, version: 'ollama version 0.5.0', models: ['gemma3'],
      // QA18(C-MED): 앱이 spawn 하지 않았으므로 managed=false — 외부에서 실행 중인 Ollama 다.
      managed: false,
    });
  });

  it('미설치(version 프로브 실패) → running false, models 빈 배열, healthCheck/listModels 미호출', async () => {
    const mgr = new OllamaManager();
    // getStatus 는 이제 getVersion(execFile) 1회로 설치 판정 — error 면 미설치.
    M.execFile.mockImplementation((...args: unknown[]) => {
      (args.find((a) => typeof a === 'function') as (e: unknown, out: string) => void)(new Error('not found'), '');
    });
    const hc = vi.spyOn(mgr, 'healthCheck');
    const lm = vi.spyOn(mgr, 'listModels');
    expect(await mgr.getStatus()).toEqual({ installed: false, running: false, models: [], managed: false });
    expect(hc).not.toHaveBeenCalled();
    expect(lm).not.toHaveBeenCalled();
  });
});

describe('pullModel (spawn 생명주기)', () => {
  it('exit code 0 → success', async () => {
    const mgr = new OllamaManager();
    const p = mgr.pullModel('gemma3');
    M.spawned[0]!.emit('close', 0);
    expect(await p).toEqual({ success: true });
    expect(M.spawn).toHaveBeenCalledTimes(1);
  });

  // R44(R43 후속 F3): error(한국어 fallback)에 더해 renderer i18n 용 errorKey/errorParams 동반
  it('exit code 비-0 → 에러 메시지 + errorKey', async () => {
    const mgr = new OllamaManager();
    const p = mgr.pullModel('gemma3');
    M.spawned[0]!.emit('close', 1);
    expect(await p).toEqual({
      success: false,
      error: '모델 다운로드 실패 (exit code: 1)',
      errorKey: 'pullFailed',
      errorParams: { detail: 'exit code: 1' },
    });
  });

  // 사유를 버리지 않는다 — extractPullError(ollama-pull-progress) 참조. 출력은 조각나서 온다.
  // QA36: 이 테스트의 사유는 종전에 "새 버전 필요"(412)였다 — 그 경우는 이제 아래 pullNeedsNewerOllama 로 간다.
  it('exit code 비-0 이고 Ollama 가 사유를 적었으면 그 사유를 함께 싣는다', async () => {
    const mgr = new OllamaManager();
    const p = mgr.pullModel('gemma4:e2b');
    const proc = M.spawned[0]!;
    proc.stderr.emit('data', Buffer.from('\x1b[?25l\x1b[1Gpulling manifest ⠴ \x1b[K'));
    proc.stderr.emit('data', Buffer.from('\x1b[?25h\nError: pull model manifest:\n\nfile does'));
    proc.stderr.emit('data', Buffer.from(' not exist\n'));
    proc.emit('close', 1);
    expect(await p).toEqual({
      success: false,
      error: '모델 다운로드 실패: pull model manifest: file does not exist (exit code: 1)',
      errorKey: 'pullFailed',
      errorParams: { detail: 'pull model manifest: file does not exist (exit code: 1)' },
    });
  });

  // QA36: 오래된 Ollama 는 새 모델을 412 로 거절한다. 일반 실패(pullFailed)로 보내면 renderer 는 "디스크 공간과
  // 네트워크를 확인하세요" 를 달고, 다시 시도해도 Ollama 가 그대로라 같은 실패만 되풀이된다.
  it('오래된 Ollama 라서 거절되면 pullNeedsNewerOllama 로 따로 알린다', async () => {
    const mgr = new OllamaManager();
    const p = mgr.pullModel('gemma4:e2b');
    const proc = M.spawned[0]!;
    proc.stderr.emit('data', Buffer.from('\x1b[?25l\x1b[1Gpulling manifest ⠴ \x1b[K'));
    proc.stderr.emit('data', Buffer.from('\x1b[?25h\nError: pull model manifest: 412:\n\nThe model you are attempting to pull requires'));
    proc.stderr.emit('data', Buffer.from(' a newer version of Ollama.\n\nPlease download the latest version at:\n\n\thttps://ollama.com/download\n\n'));
    proc.emit('close', 1);
    const detail = 'pull model manifest: 412: The model you are attempting to pull requires a newer version of Ollama. Please download the latest version at: https://ollama.com/download (exit code: 1)';
    expect(await p).toEqual({
      success: false,
      error: `설치된 Ollama 가 오래되어 이 모델을 받을 수 없습니다. Ollama 를 최신 버전으로 업데이트한 뒤 다시 시도해주세요. (${detail})`,
      errorKey: 'pullNeedsNewerOllama',
      errorParams: { detail },
    });
  });

  it('사유를 찾는 출력 보관은 끝부분만 — 긴 진행 출력이 쌓여도 사유는 남는다', async () => {
    const mgr = new OllamaManager();
    const p = mgr.pullModel('gemma4:e2b');
    const proc = M.spawned[0]!;
    for (let i = 0; i < 400; i++) proc.stderr.emit('data', Buffer.from(`\rpulling abc123 ${i % 100}% ${'▕'.repeat(40)}`));
    proc.stderr.emit('data', Buffer.from('\nError: write: no space left on device\n'));
    proc.emit('close', 1);
    const r = await p;
    expect(r.errorParams).toEqual({ detail: 'write: no space left on device (exit code: 1)' });
  });

  it('spawn error → 에러 메시지 + errorKey', async () => {
    const mgr = new OllamaManager();
    const p = mgr.pullModel('gemma3');
    M.spawned[0]!.emit('error', new Error('ENOENT'));
    expect(await p).toEqual({
      success: false,
      error: '모델 다운로드 실패: ENOENT',
      errorKey: 'pullFailed',
      errorParams: { detail: 'ENOENT' },
    });
  });

  it('R44 I-1: killPullProcess 로 죽은 pull 은 실패가 아닌 pullCancelled 로 보고', async () => {
    const orig = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      const mgr = new OllamaManager();
      const p = mgr.pullModel('gemma3');
      const proc = M.spawned[0]!;
      M.execFile.mockImplementation((...args: unknown[]) => {
        (args.find((a) => typeof a === 'function') as (e: unknown) => void)(null);
      });
      await mgr.killPullProcess();
      // 취소로 죽은 프로세스의 비-0 exit — 에러 배너용 pullFailed 가 아니라 pullCancelled
      proc.emit('close', 1);
      expect(await p).toEqual({
        success: false,
        error: '모델 다운로드가 취소되었습니다.',
        errorKey: 'pullCancelled',
      });
    } finally {
      Object.defineProperty(process, 'platform', { value: orig, configurable: true });
    }
  });

  it('재진입 가드 — 진행 중이면 두 번째 호출 즉시 거부 (spawn 1회)', async () => {
    const mgr = new OllamaManager();
    const p1 = mgr.pullModel('gemma3');
    const r2 = await mgr.pullModel('llava');
    expect(r2).toEqual({
      success: false,
      error: '다른 모델 다운로드가 이미 진행 중입니다. 완료 후 다시 시도해주세요.',
      errorKey: 'pullInProgress',
    });
    expect(M.spawn).toHaveBeenCalledTimes(1);
    // 정리: 첫 pull 종료 → 타이머 clear
    M.spawned[0]!.emit('close', 0);
    await p1;
  });

  // 기본 모델이 3.3GB(gemma3) → 4.6GB(gemma4:e2b)로 커졌다. 제한은 전체 시간이라(진행 여부와 무관) 30분이면
  // 받을 수 있는 최저 회선 속도가 14.7 → 20.4Mbps 로 올라가, 그 사이의 회선은 종전에 한 번에 되던 첫 설치가
  // 시간 초과로 끊긴다. 같은 최저 속도를 지키려면 30분 × 4.6/3.3 ≈ 42분 — 45분으로 둔다.
  it('전체 시간 제한은 45분이다 — 30분에는 끊지 않는다', async () => {
    vi.useFakeTimers();
    try {
      const mgr = new OllamaManager();
      let settled: unknown = null;
      const p = mgr.pullModel('gemma4:e2b').then((r) => { settled = r; return r; });
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000 + 1000);
      expect(settled).toBeNull();
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
      expect(await p).toEqual({
        success: false,
        error: '모델 다운로드 타임아웃 (45분). 네트워크를 확인 후 다시 시도해주세요.',
        errorKey: 'pullTimeout',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('start (조기 반환 경로)', () => {
  it('이미 실행 중(healthCheck true) → true, spawn 미호출', async () => {
    const mgr = new OllamaManager();
    vi.spyOn(mgr, 'healthCheck').mockResolvedValue(true);
    expect(await mgr.start()).toBe(true);
    expect(M.spawn).not.toHaveBeenCalled();
  });

  it('미설치(healthCheck false + isInstalled false) → false, spawn 미호출', async () => {
    const mgr = new OllamaManager();
    vi.spyOn(mgr, 'healthCheck').mockResolvedValue(false);
    vi.spyOn(mgr, 'isInstalled').mockResolvedValue(false);
    expect(await mgr.start()).toBe(false);
    expect(M.spawn).not.toHaveBeenCalled();
  });
});

describe('start (health-retry 루프, fake timers) — R38 P4', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('spawn 후 초기 health 실패 → 1s 간격 재시도하여 성공 → true', async () => {
    vi.useFakeTimers();
    const mgr = new OllamaManager();
    const hc = vi.spyOn(mgr, 'healthCheck');
    // 1) 진입부 health(false) 2) check 재시도 2회 false 3) 3회째 true
    hc.mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    vi.spyOn(mgr, 'isInstalled').mockResolvedValue(true);

    const p = mgr.start();
    // 각 실패 후 setTimeout(1000) — 2회 전진하면 3번째 check 에서 true
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toBe(true);
    expect(M.spawn).toHaveBeenCalledTimes(1);
  });

  it('15회 재시도 모두 실패 → stop() 호출 후 false (좀비 프로세스 정리)', async () => {
    vi.useFakeTimers();
    const mgr = new OllamaManager();
    vi.spyOn(mgr, 'healthCheck').mockResolvedValue(false);
    vi.spyOn(mgr, 'isInstalled').mockResolvedValue(true);
    const stopSpy = vi.spyOn(mgr, 'stop').mockResolvedValue();

    const p = mgr.start();
    // 15회 * 1s + 버퍼
    await vi.advanceTimersByTimeAsync(16000);
    expect(await p).toBe(false);
    expect(stopSpy).toHaveBeenCalled();
  });
});

describe('stop / killPullProcess — win32 taskkill 실패 시 SIGKILL fallback (R32 P3)', () => {
  const orig = process.platform;
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: orig, configurable: true });
  });

  // 이 케이스는 serve 프로세스(this.process)가 없는 상태라 stop() 이 killPullProcess() 만
  // 실행하고 `if (!this.process) return` 으로 조기 반환한다 → 검증 대상은 killPullProcess 의
  // pull 자식 종료 경로(R38 QA2 지적: stop() 자체 블록과 구분).
  it('killPullProcess: 진행 중 pull 을 stop 시 taskkill 실패 → SIGKILL fallback', async () => {
    const mgr = new OllamaManager();
    const pull = mgr.pullModel('gemma3');
    const proc = M.spawned[0]!;

    // taskkill execFile 이 실패(권한 거부 등)하도록
    M.execFile.mockImplementation((...args: unknown[]) => {
      (args.find((a) => typeof a === 'function') as (e: unknown) => void)(new Error('access denied'));
    });

    await mgr.stop();

    // taskkill /F /T /PID <pid> 시도
    expect(M.execFile).toHaveBeenCalledWith(
      'taskkill',
      expect.arrayContaining(['/F', '/T', '/PID', String(proc.pid)]),
      // QA18(C-LOW): 종료 경로 무제한 await 방지용 타임아웃
      { timeout: 5000 },
      expect.any(Function),
    );
    // 실패 → SIGKILL fallback
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');

    // 정리: close 로 pull 타이머 clear + resolve
    proc.emit('close', 0);
    await pull;
  });

  // stop() 자체의 win32 serve-프로세스 종료 블록 + waitForExit 커버 (R38 QA2 보강).
  // start() 성공 경로(첫 health-retry 가 true → 타이머 없음)로 this.process 를 채운 뒤 stop().
  it('stop(): serve 프로세스 종료 — taskkill 실패 → SIGKILL fallback + waitForExit(close)', async () => {
    const mgr = new OllamaManager();
    vi.spyOn(mgr, 'healthCheck').mockResolvedValueOnce(false).mockResolvedValue(true);
    vi.spyOn(mgr, 'isInstalled').mockResolvedValue(true);

    expect(await mgr.start()).toBe(true);
    expect(M.spawn).toHaveBeenCalledTimes(1);
    const proc = M.spawned[0]!;

    M.execFile.mockImplementation((...args: unknown[]) => {
      (args.find((a) => typeof a === 'function') as (e: unknown) => void)(new Error('denied'));
    });

    const stopP = mgr.stop();
    await Promise.resolve(); // stop 이 killPullProcess(no-op) → taskkill → SIGKILL 까지 진행하도록 양보
    proc.emit('close'); // waitForExit resolve (5초 타이머 clear)
    await stopP;

    expect(M.execFile).toHaveBeenCalledWith(
      'taskkill',
      expect.arrayContaining(['/F', '/T', '/PID', String(proc.pid)]),
      // QA18(C-LOW): 종료 경로 무제한 await 방지용 타임아웃
      { timeout: 5000 },
      expect.any(Function),
    );
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
