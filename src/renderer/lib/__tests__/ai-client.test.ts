import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AiClient } from '../ai-client';
import { DEFAULT_SETTINGS } from '../../types';
import { numCtxTimeoutScale, resolveNumCtx } from '../../../shared/ollama-context';
import type { StreamDoneMeta } from '../../../shared/ai-stream-types';

// window.electronAPI 모킹
const mockElectronAPI = {
  ai: {
    generate: vi.fn(),
    abort: vi.fn(),
    checkAvailable: vi.fn(),
    onToken: vi.fn((_cb: (id: string, token: string) => void) => vi.fn()),
    onDone: vi.fn((_cb: (id: string, meta?: { truncated?: true }) => void) => vi.fn()),
    analyzeImage: vi.fn(),
  },
};
vi.stubGlobal('window', { electronAPI: mockElectronAPI });
vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid' });

describe('AiClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('올바르게 초기화된다', () => {
    const client = new AiClient(DEFAULT_SETTINGS);
    expect(client).toBeDefined();
  });

  it('isAvailable()이 Main 프로세스에 위임한다', async () => {
    mockElectronAPI.ai.checkAvailable.mockResolvedValueOnce(true);
    const client = new AiClient(DEFAULT_SETTINGS);
    const result = await client.isAvailable();
    expect(result).toBe(true);
    expect(mockElectronAPI.ai.checkAvailable).toHaveBeenCalledWith('ollama', 'http://localhost:11434');
  });

  it('isAvailable()이 false를 반환할 수 있다', async () => {
    mockElectronAPI.ai.checkAvailable.mockResolvedValueOnce(false);
    const client = new AiClient(DEFAULT_SETTINGS);
    const result = await client.isAvailable();
    expect(result).toBe(false);
  });

  it('summarize()가 토큰 스트림을 반환한다', async () => {
    // onToken/onDone 콜백을 캡처하여 시뮬레이션
    let tokenCallback: ((id: string, token: string) => void) | null = null;
    let doneCallback: ((id: string) => void) | null = null;

    mockElectronAPI.ai.onToken.mockImplementation((cb) => {
      tokenCallback = cb;
      return vi.fn();
    });
    mockElectronAPI.ai.onDone.mockImplementation((cb) => {
      doneCallback = cb;
      return vi.fn();
    });
    mockElectronAPI.ai.generate.mockImplementation(async (requestId: string) => {
      // 비동기로 토큰 전송 시뮬레이션
      // v0.18.19 patch R32 P3: 50ms 로 상향 (이전 10ms) — CI 러너의 일시 부하로 인한
      // race flake 마진 확보 (Surface 4 P4). 향후 fake timers 마이그레이션 후보.
      setTimeout(() => {
        tokenCallback?.(requestId, 'Hello');
        tokenCallback?.(requestId, ' World');
        doneCallback?.(requestId);
      }, 50);
      return { success: true };
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    const tokens: string[] = [];
    for await (const token of client.summarize('test text', 'full')) {
      tokens.push(token);
    }
    expect(tokens).toEqual(['Hello', ' World']);
  });

  it('summarize() 에러 시 예외를 던진다', async () => {
    let doneCallback: ((id: string) => void) | null = null;

    mockElectronAPI.ai.onToken.mockImplementation(() => vi.fn());
    mockElectronAPI.ai.onDone.mockImplementation((cb) => {
      doneCallback = cb;
      return vi.fn();
    });
    mockElectronAPI.ai.generate.mockImplementation(async () => {
      setTimeout(() => doneCallback?.('test-uuid'), 50); // R32 P3: 10→50ms
      return { success: false, error: 'API 키가 없습니다', code: 'API_KEY_MISSING' };
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    await expect(async () => {
      for await (const _ of client.summarize('test', 'full')) {
        // consume
      }
    }).rejects.toThrow('API 키가 없습니다');
  });

  // QA7: errorKey 가 있으면 main 의 error 원문(한국어 고정) 대신 UI 언어로 번역된 메시지를 던진다.
  it('summarize() errorKey 동반 에러 → 번역 메시지(원문 아님)로 예외', async () => {
    let doneCallback: ((id: string) => void) | null = null;
    mockElectronAPI.ai.onToken.mockImplementation(() => vi.fn());
    mockElectronAPI.ai.onDone.mockImplementation((cb) => { doneCallback = cb; return vi.fn(); });
    mockElectronAPI.ai.generate.mockImplementation(async () => {
      setTimeout(() => doneCallback?.('test-uuid'), 50);
      // error 원문은 sentinel — errorKey 가 우선하면 이 문자열이 노출되지 않아야 한다
      return { success: false, error: 'RAW_SHOULD_NOT_SHOW', errorKey: 'cloudRateLimit', errorParams: { provider: 'Claude' } };
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    let thrown: Error | null = null;
    try {
      for await (const _ of client.summarize('test', 'full')) { /* consume */ }
    } catch (e) { thrown = e as Error; }
    expect(thrown).toBeTruthy();
    expect(thrown!.message).not.toContain('RAW_SHOULD_NOT_SHOW'); // errorKey 우선
    expect(thrown!.message).toContain('Claude');                  // provider 치환
    expect(thrown!.message).toContain('rate limit');              // cloudRateLimit 사전 문구
  });

  // QA13(D-LOW): analyzeImage 실패/빈설명 → null 강등은 요약 파이프라인의 텍스트 fallback 이
  // 의존하는 계약이다(throw/undefined 로 새면 preflight 가 깨진다). 성공/실패 양쪽 가드.
  it('analyzeImage() 성공 → description 반환', async () => {
    mockElectronAPI.ai.analyzeImage.mockResolvedValueOnce({ success: true, description: '차트 설명' });
    const client = new AiClient(DEFAULT_SETTINGS);
    expect(await client.analyzeImage('imgdata', 'req-1')).toBe('차트 설명');
    expect(mockElectronAPI.ai.analyzeImage).toHaveBeenCalledWith('imgdata', 'req-1');
  });

  it('analyzeImage() 실패/빈 설명 → null 로 강등(throw 아님)', async () => {
    mockElectronAPI.ai.analyzeImage.mockResolvedValueOnce({ success: false, error: '429 소진' });
    const client = new AiClient(DEFAULT_SETTINGS);
    expect(await client.analyzeImage('imgdata')).toBeNull();
    mockElectronAPI.ai.analyzeImage.mockResolvedValueOnce({ success: true, description: undefined });
    expect(await client.analyzeImage('imgdata')).toBeNull();
  });

  it('abort()가 Main 프로세스에 위임한다', () => {
    const client = new AiClient(DEFAULT_SETTINGS);
    client.abort('request-123');
    expect(mockElectronAPI.ai.abort).toHaveBeenCalledWith('request-123');
  });

  // R28 회귀: 소비자가 첫 토큰만 받고 break 해도 listener/timer/abort가 모두 정리되어야 함.
  it('summarize() 소비자가 조기 break 해도 onToken/onDone unsub과 abort가 호출된다', async () => {
    const unsubToken = vi.fn();
    const unsubDone = vi.fn();
    let tokenCallback: ((id: string, token: string) => void) | null = null;

    mockElectronAPI.ai.onToken.mockImplementation((cb) => {
      tokenCallback = cb;
      return unsubToken;
    });
    mockElectronAPI.ai.onDone.mockImplementation(() => unsubDone);
    mockElectronAPI.ai.generate.mockImplementation(async (requestId: string) => {
      setTimeout(() => {
        tokenCallback?.(requestId, 'first');
        tokenCallback?.(requestId, 'second');
      }, 50); // R32 P3: 5→50ms
      // generate 자체는 영원히 await 상태 — 소비자 break 후에도 done 미수신 상태가 유지됨
      return new Promise(() => { /* never resolves */ });
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    for await (const _token of client.summarize('text', 'full')) {
      break; // 첫 토큰에서 즉시 중단
    }

    expect(unsubToken).toHaveBeenCalledTimes(1);
    expect(unsubDone).toHaveBeenCalledTimes(1);
    // done=false 상태에서 break했으므로 서버 측 abort가 호출되어야 함
    expect(mockElectronAPI.ai.abort).toHaveBeenCalledWith('test-uuid');
  });

  // R28 회귀: generate가 동기적으로 throw해도 (예: electronAPI 손상) listener는 정리되어야 함.
  it('summarize() 도중 generate가 동기 throw 해도 listener가 정리된다', async () => {
    const unsubToken = vi.fn();
    const unsubDone = vi.fn();

    mockElectronAPI.ai.onToken.mockImplementation(() => unsubToken);
    mockElectronAPI.ai.onDone.mockImplementation(() => unsubDone);
    mockElectronAPI.ai.generate.mockImplementation(() => {
      throw new Error('synchronous IPC failure');
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    await expect(async () => {
      for await (const _ of client.summarize('text', 'full')) {
        // consume
      }
    }).rejects.toThrow();

    expect(unsubToken).toHaveBeenCalledTimes(1);
    expect(unsubDone).toHaveBeenCalledTimes(1);
  });

  // R29 회귀 (v0.18.13): onDone 후에 도착하는 generate 거절이 누락되지 않아야 함.
  // 이전엔 onDone 으로 main loop 가 빠져나간 다음 generate 의 거절 마이크로태스크가
  // 도착하면, `if (error) throw` 가 동기 실행돼 거절을 못 보고 사용자가 빈/부분 요약을
  // "성공"으로 보는 경로가 있었음.
  it('summarize() generate 가 onDone 직후 reject 해도 에러가 throw 된다', async () => {
    let tokenCallback: ((id: string, token: string) => void) | null = null;
    let doneCallback: ((id: string) => void) | null = null;

    mockElectronAPI.ai.onToken.mockImplementation((cb) => {
      tokenCallback = cb;
      return vi.fn();
    });
    mockElectronAPI.ai.onDone.mockImplementation((cb) => {
      doneCallback = cb;
      return vi.fn();
    });
    // generate 는 onDone 직후에야 거절되도록 setup: 토큰 → done → 다음 tick 에 reject
    mockElectronAPI.ai.generate.mockImplementation((requestId: string) => {
      // 토큰 1개 + done 을 같은 macrotask 에 dispatch
      // R32 P3: 5/20ms → 50/100ms — CI 부하 마진.
      setTimeout(() => {
        tokenCallback?.(requestId, 'partial');
        doneCallback?.(requestId);
      }, 50);
      // 그 뒤 한 tick 후에 거절 — main loop 가 이미 빠져나간 시점에 마이크로태스크 dispatch
      return new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('post-done failure')), 100);
      });
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    await expect(async () => {
      for await (const _ of client.summarize('text', 'full')) {
        // consume tokens
      }
    }).rejects.toThrow();
  });

  // QA18(C-MED, 클라우드 과금): IPC 타임아웃(120s = "연결 해제 감지")으로 종료되면 main 의
  // 스트림도 abort 해야 한다. 타임아웃 콜백이 done=true 를 먼저 세팅하는 탓에 finally 의
  // `!done` 가드가 스스로를 무력화해, 정작 이 경로에서만 abort 가 나가지 않았다 — 렌더러는
  // streamInterrupted 로 실패 처리하고 손을 떼는데 main 은 계속 스트리밍하며 토큰을 소진하고
  // activeRequests 엔트리도 남았다(main 의 60초 idle 타이머는 데이터가 흐르는 한 계속 리셋됨).
  it('summarize() IPC 타임아웃으로 끊겨도 서버 측 abort 를 보낸다', async () => {
    vi.useFakeTimers();
    try {
      mockElectronAPI.ai.onToken.mockImplementation(() => vi.fn());
      mockElectronAPI.ai.onDone.mockImplementation(() => vi.fn());
      // main 이 영원히 응답하지 않는 상황(토큰도 done 도 없음).
      mockElectronAPI.ai.generate.mockImplementation(() => new Promise(() => {}));

      const client = new AiClient(DEFAULT_SETTINGS);
      const consume = (async () => {
        for await (const _ of client.summarize('text', 'full')) { /* 도달하지 않음 */ }
      })();
      const assertion = expect(consume).rejects.toThrow();

      // IPC 상한 = 120초 × 창 배율. 출력 예약(4096)이 들어가 짧은 글도 창이 8192 이므로 배율은 2 다.
      // 숫자를 직접 적지 않고 같은 식에서 얻는다 — 종전의 `120_000` 고정은 창 정책이 바뀌자 이 테스트를
      // 타임아웃으로 죽였고, fake timer 가 남아 뒤따르는 테스트 3건까지 함께 쓰러뜨렸다.
      const ipcTimeoutMs = 120_000 * numCtxTimeoutScale(resolveNumCtx('', 'text'));
      expect(ipcTimeoutMs).toBe(240_000);
      await vi.advanceTimersByTimeAsync(ipcTimeoutMs - 1000);
      expect(mockElectronAPI.ai.abort, '상한 전에 끊겼다').not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;

      expect(mockElectronAPI.ai.abort).toHaveBeenCalledWith('test-uuid');
    } finally {
      vi.useRealTimers();
    }
  });
  // QA30(A-F5): main 은 출력 상한 도달을 거부가 아니라 **표식**으로 다룬다(토큰이 나온 뒤의
  // MAX_TOKENS/length 는 정상 완료로 resolve — 과차단 방지). 그 표식이 `ai:done` 의 두 번째
  // 인자로 오는데, 종전엔 preload 브리지와 이 클라이언트가 그것을 버려 호출자가 문장 중간에서
  // 끊긴 요약을 완주본과 구분할 수 없었다.
  it('summarize() 가 ai:done 의 truncated 표식을 lastTruncated 로 노출한다', async () => {
    let tokenCallback: ((id: string, token: string) => void) | null = null;
    let doneCallback: ((id: string, meta?: { truncated?: true }) => void) | null = null;
    mockElectronAPI.ai.onToken.mockImplementation((cb) => { tokenCallback = cb; return vi.fn(); });
    mockElectronAPI.ai.onDone.mockImplementation((cb) => { doneCallback = cb; return vi.fn(); });
    mockElectronAPI.ai.generate.mockImplementation(async (requestId: string) => {
      setTimeout(() => {
        tokenCallback?.(requestId, '잘린 본문');
        doneCallback?.(requestId, { truncated: true });
      }, 50);
      return { success: true };
    });

    const client = new AiClient(DEFAULT_SETTINGS);
    const tokens: string[] = [];
    for await (const token of client.summarize('test text', 'full')) tokens.push(token);

    // 잘려도 스트림 자체는 정상 완료다(거부가 아니라 표식) — 그 계약을 함께 못박는다.
    expect(tokens).toEqual(['잘린 본문']);
    expect(client.lastTruncated).toBe(true);
  });

  it('lastTruncated 는 run 단위로 sticky — 중간 청크가 잘리면 이후 청크가 덮지 않는다', async () => {
    // AiClient 는 요약 run 마다 새로 만들어지고(use-summarize.ts:803) 한 run 안에서 summarize()
    // 는 **청크마다** 호출된다. 호출마다 리셋하면 10청크 중 3번째가 잘렸을 때 마지막 청크가
    // 그 사실을 덮어써 사용자는 잘린 요약을 완주본으로 보게 된다.
    let tokenCallback: ((id: string, token: string) => void) | null = null;
    let doneCallback: ((id: string, meta?: { truncated?: true }) => void) | null = null;
    mockElectronAPI.ai.onToken.mockImplementation((cb) => { tokenCallback = cb; return vi.fn(); });
    mockElectronAPI.ai.onDone.mockImplementation((cb) => { doneCallback = cb; return vi.fn(); });

    const client = new AiClient(DEFAULT_SETTINGS);
    const chunk = async (truncated: boolean): Promise<void> => {
      mockElectronAPI.ai.generate.mockImplementation(async (requestId: string) => {
        setTimeout(() => {
          tokenCallback?.(requestId, '본문');
          doneCallback?.(requestId, truncated ? { truncated: true } : undefined);
        }, 50);
        return { success: true };
      });
      // 실제 호출부와 같은 형태: prepareSummarize() 로 id 를 먼저 받고 넘긴다.
      const requestId = client.prepareSummarize();
      for await (const _ of client.summarize('chunk', 'full', requestId)) { /* consume */ }
    };

    await chunk(false);
    expect(client.lastTruncated).toBe(false);
    await chunk(true);          // 중간 청크가 상한에 걸림
    expect(client.lastTruncated).toBe(true);
    await chunk(false);         // 이후 청크는 정상 — 그래도 잘림 사실은 남아야 한다
    expect(client.lastTruncated).toBe(true);

    // 새 run = 새 client 이므로 표식은 따라오지 않는다.
    expect(new AiClient(DEFAULT_SETTINGS).lastTruncated).toBe(false);
  });

  // QA33(H5): main 은 `inputTruncated`(컨텍스트 상한 초과로 프롬프트 **앞부분**이 잘림)를
  // QA32 부터 실어 보내고 있었는데, preload 타입에 필드가 없고 여기에 게터가 없어 렌더러에
  // 소비자가 전무했다. 출력 절단과 달리 이쪽은 system 섹션(인용 규칙)이 사라진 상태이고
  // `done_reason` 은 'stop' 이라 어떤 실패 신호도 나오지 않는다 — 무음 오답의 정의다.
  it('summarize() 가 ai:done 의 inputTruncated 를 lastInputTruncated 로 노출한다 (run sticky)', async () => {
    let tokenCallback: ((id: string, token: string) => void) | null = null;
    let doneCallback: ((id: string, meta?: { truncated?: true; inputTruncated?: true }) => void) | null = null;
    mockElectronAPI.ai.onToken.mockImplementation((cb) => { tokenCallback = cb; return vi.fn(); });
    mockElectronAPI.ai.onDone.mockImplementation((cb) => { doneCallback = cb; return vi.fn(); });

    const client = new AiClient(DEFAULT_SETTINGS);
    const chunk = async (inputTruncated: boolean): Promise<void> => {
      mockElectronAPI.ai.generate.mockImplementation(async (requestId: string) => {
        setTimeout(() => {
          tokenCallback?.(requestId, '본문');
          doneCallback?.(requestId, inputTruncated ? { inputTruncated: true } : undefined);
        }, 50);
        return { success: true };
      });
      const requestId = client.prepareSummarize();
      for await (const _ of client.summarize('chunk', 'full', requestId)) { /* consume */ }
    };

    await chunk(false);
    expect(client.lastInputTruncated).toBe(false);
    await chunk(true);
    expect(client.lastInputTruncated).toBe(true);
    await chunk(false);   // 뒤 청크가 정상이어도 그 요약은 온전하지 않다
    expect(client.lastInputTruncated).toBe(true);
    // 출력 절단과 **별개의** 축이다 — 한쪽이 다른 쪽을 켜서는 안 된다.
    expect(client.lastTruncated).toBe(false);
    expect(new AiClient(DEFAULT_SETTINGS).lastInputTruncated).toBe(false);
  });

  // QA36(R-4): main 은 본문 토큰이 나온 **뒤** 안전 필터·인용 거부(Gemini RECITATION·SAFETY, OpenAI
  // content_filter, Claude refusal)로 멈춘 응답을 거부가 아니라 `ai:done` 의 `blocked` 로 알린다
  // (이미 받은 본문을 버리지 않기 위해). 받는 자리가 없으면 멈춘 응답이 완성본으로 저장된다.
  it('summarize() 가 ai:done 의 blocked 를 lastBlocked 로 노출한다 (run sticky, 다른 축과 독립)', async () => {
    let tokenCallback: ((id: string, token: string) => void) | null = null;
    let doneCallback: ((id: string, meta?: StreamDoneMeta) => void) | null = null;
    mockElectronAPI.ai.onToken.mockImplementation((cb) => { tokenCallback = cb; return vi.fn(); });
    mockElectronAPI.ai.onDone.mockImplementation((cb) => { doneCallback = cb; return vi.fn(); });

    const client = new AiClient(DEFAULT_SETTINGS);
    const chunk = async (blocked: boolean): Promise<void> => {
      mockElectronAPI.ai.generate.mockImplementation(async (requestId: string) => {
        setTimeout(() => {
          tokenCallback?.(requestId, '본문');
          doneCallback?.(requestId, blocked ? { blocked: true } : undefined);
        }, 50);
        return { success: true };
      });
      const requestId = client.prepareSummarize();
      for await (const _ of client.summarize('chunk', 'full', requestId)) { /* consume */ }
    };

    await chunk(false);
    expect(client.lastBlocked).toBe(false);
    await chunk(true);
    expect(client.lastBlocked).toBe(true);
    await chunk(false); // 뒤 청크가 정상이어도 이 run 의 결과는 온전하지 않다
    expect(client.lastBlocked).toBe(true);
    expect(client.lastTruncated).toBe(false);
    expect(client.lastInputTruncated).toBe(false);
    expect(new AiClient(DEFAULT_SETTINGS).lastBlocked).toBe(false);
  });
});
