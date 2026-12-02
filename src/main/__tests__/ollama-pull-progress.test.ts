import { describe, it, expect } from 'vitest';
import { stripAnsi, extractLastLine, toProgressEvent, extractPullError, needsNewerOllama } from '../ollama-pull-progress';

/**
 * R37 P6 (v0.18.23) — `ollama pull` 출력 파싱 회귀 가드 (QA M5).
 *
 * OllamaManager 는 electron import 로 vitest 가 직접 import 불가(R15 H1 / R28 P2 회귀 영역).
 * pull 진행 파싱은 ps-quote 와 동일하게 별도 순수 모듈로 분리해 여기서 가드한다.
 */
describe('stripAnsi', () => {
  it('색상/커서 ANSI 시퀀스를 제거한다', () => {
    expect(stripAnsi('\x1b[32mpulling\x1b[0m')).toBe('pulling');
    expect(stripAnsi('\x1b[2K\x1b[1Gpulling 50%')).toBe('pulling 50%');
  });

  it('ANSI 가 없으면 원문 유지', () => {
    expect(stripAnsi('plain text')).toBe('plain text');
  });
});

describe('extractLastLine', () => {
  it('\\r 로 덮어쓴 진행 출력에서 마지막 줄만 취한다', () => {
    // ollama 는 같은 줄을 \r 로 갱신 — 마지막 진행률이 최종.
    const raw = 'pulling 10%\rpulling 50%\rpulling 90%';
    expect(extractLastLine(raw)).toBe('pulling 90%');
  });

  it('\\r 과 \\n 혼용을 모두 분할한다', () => {
    expect(extractLastLine('pulling manifest\npulling abc 30%\r')).toBe('pulling abc 30%');
  });

  it('끝의 공백 줄/개행을 무시하고 마지막 실데이터 줄 반환', () => {
    expect(extractLastLine('success\n\n   \n')).toBe('success');
  });

  it('ANSI 가 섞여 있어도 정리 후 마지막 줄 추출', () => {
    expect(extractLastLine('\x1b[2K pulling 5%\r\x1b[2K pulling 80%')).toBe('pulling 80%');
  });

  it('빈 입력은 빈 문자열', () => {
    expect(extractLastLine('')).toBe('');
    expect(extractLastLine('\r\n  \r\n')).toBe('');
  });
});

// R44(R43 후속 F3): 한국어 완성 문자열 → 구조화 이벤트로 전환. renderer i18n 의
// mainprog.<key> 와 키가 일치해야 한다 (i18n.ts 양쪽 동기 갱신).
describe('toProgressEvent', () => {
  it('"pulling <hash> ... NN%" 에서 퍼센트를 추출해 pulling 이벤트로 변환', () => {
    expect(toProgressEvent('pulling a1b2c3 100% ▕████▏ 1.2 GB')).toEqual({ key: 'pulling', params: { percent: '100%' } });
    expect(toProgressEvent('pulling deadbeef  37%')).toEqual({ key: 'pulling', params: { percent: '37%' } });
  });

  it('pulling manifest → pullingManifest', () => {
    expect(toProgressEvent('pulling manifest')).toEqual({ key: 'pullingManifest' });
  });

  it('verifying → verifying', () => {
    expect(toProgressEvent('verifying sha256 digest')).toEqual({ key: 'verifying' });
  });

  it('writing → writing', () => {
    expect(toProgressEvent('writing manifest')).toEqual({ key: 'writing' });
  });

  it('success → success', () => {
    expect(toProgressEvent('success')).toEqual({ key: 'success' });
  });

  it('퍼센트 없는 pulling <hash> 는 preparing', () => {
    expect(toProgressEvent('pulling a1b2c3d4')).toEqual({ key: 'preparing' });
  });

  it('매핑되지 않는 줄은 raw passthrough', () => {
    expect(toProgressEvent('Error: connection refused')).toEqual({ key: 'raw', params: { text: 'Error: connection refused' } });
  });

  it('대소문자 무관하게 상태를 인식한다', () => {
    expect(toProgressEvent('VERIFYING sha256')).toEqual({ key: 'verifying' });
    expect(toProgressEvent('Success')).toEqual({ key: 'success' });
  });
});

/**
 * 내려받기가 실패하면 종전에는 "exit code: 1" 만 보였다 — Ollama 가 사유를 적어 주는데도.
 * 기본 모델이 gemma4:e2b 가 되면서 그 사유가 중요해졌다: 이 모델은 Ollama 0.30.9 이상이 있어야 받아지고,
 * 그보다 오래된 Ollama 는 "새 버전이 필요하다" 는 말과 함께 거절한다. 사유를 버리면 사용자에게는
 * "디스크 공간과 네트워크를 확인하세요" 만 남는다.
 */
describe('extractPullError', () => {
  // 실물(Ollama 0.40.4, 파이프로 띄운 `ollama pull <없는 모델>` 의 stderr 끝부분 그대로)
  const REAL = '\x1b[?2026h\x1b[?25l\x1b[1Gpulling manifest ⠴ \x1b[K\x1b[?25h\x1b[?2026l\x1b[?2026h\x1b[?25l\x1b[1Gpulling manifest \x1b[K\x1b[?25h\x1b[?2026l\nError: pull model manifest: file does not exist\n';

  it('마지막 Error: 줄의 사유를 꺼낸다', () => {
    expect(extractPullError(REAL)).toBe('pull model manifest: file does not exist');
  });

  it('사유가 여러 줄이면 한 줄로 잇는다', () => {
    const raw = 'pulling manifest\nError: pull model manifest: 412:\n\nThe model requires a newer version.\n\nDownload the latest version at:\n\n\thttps://example.invalid/download\n\n';
    expect(extractPullError(raw)).toBe('pull model manifest: 412: The model requires a newer version. Download the latest version at: https://example.invalid/download');
  });

  it('Error: 줄이 없으면 null — 진행 출력을 사유로 착각하지 않는다', () => {
    expect(extractPullError('')).toBeNull();
    expect(extractPullError('pulling manifest\rpulling abc123 40%\r')).toBeNull();
    // 줄 머리가 아닌 "Error:" 는 사유가 아니다
    expect(extractPullError('pulling manifest (last Error: none)\n')).toBeNull();
  });

  it('Error: 가 여러 번이면 마지막 것', () => {
    expect(extractPullError('Error: first\nretrying\nError: second\n')).toBe('second');
  });

  it('지나치게 길면 300자에서 자른다', () => {
    const out = extractPullError(`Error: ${'x'.repeat(1000)}\n`);
    expect(out).toHaveLength(300);
  });

  it('제어 문자가 남지 않는다', () => {
    const out = extractPullError('Error: \x1b[31mdisk full\x1b[0m\x1b[?25h\n') ?? '';
    expect(out).toBe('disk full');
    // CSI 가 아닌 제어 문자(벨 · 짝 없는 ESC)와 거듭된 공백도 한 칸으로
    expect(extractPullError('Error: disk\x07full   now\x1b\n')).toBe('disk full now');
  });
});

/**
 * QA36: 사유를 실어도 그것이 "Ollama 가 오래됐다" 는 뜻임을 앱이 몰랐다 — 마법사는 "디스크 공간과 네트워크를
 * 확인하세요" 를 힌트로 달고, "다시 시도" 는 Ollama 를 그대로 둔 채 같은 받기만 되풀이했다. 이 경우를 따로 가린다.
 */
describe('needsNewerOllama — 오래된 Ollama 라서 받지 못한 경우', () => {
  it('레지스트리의 412 거절(새 버전 필요)을 알아본다', () => {
    // Ollama 레지스트리가 412 와 함께 돌려주는 문구를 extractPullError 가 한 줄로 이은 모양
    const real = extractPullError('pulling manifest\nError: pull model manifest: 412:\n\nThe model you are attempting to pull requires a newer version of Ollama.\n\nPlease download the latest version at:\n\n\thttps://ollama.com/download\n\n') ?? '';
    expect(needsNewerOllama(real)).toBe(true);
    expect(needsNewerOllama('pull model manifest: 412: The model requires a newer version.')).toBe(true);
    // 문구가 바뀌어도 상태 코드만으로
    expect(needsNewerOllama('pull model manifest: 412: precondition failed')).toBe(true);
  });

  it('다른 사유는 아니다', () => {
    expect(needsNewerOllama('pull model manifest: file does not exist')).toBe(false);
    expect(needsNewerOllama('write: no space left on device')).toBe(false);
    expect(needsNewerOllama('max retries exceeded: unexpected EOF')).toBe(false);
    // 412 라는 숫자가 다른 자리에 있어도 아니다
    expect(needsNewerOllama('pulling 412 MB failed: connection reset')).toBe(false);
  });
});

// 실물(Ollama 0.40.4): 진행 프레임이 `\x1b[?2026h`(동기 출력) · `\x1b[?25l`(커서 숨김) 같은 `?` 붙은 시퀀스로
// 감싸여 온다. 종전 stripAnsi 는 `?` 를 몰라 이것을 남겼고, 줄 머리가 "pulling" 이 아니게 되어 매니페스트
// 단계의 프레임이 전부 원문 그대로(`[?2026h[?25lpulling manifest ⠋ …`) 화면에 나갔다.
describe('실물 프레임 — `?` 붙은 제어 시퀀스', () => {
  const SPINNER = '\x1b[?2026h\x1b[?25l\x1b[1Gpulling manifest ⠴ \x1b[K\x1b[?25h\x1b[?2026l';
  const DONE = '\x1b[?2026h\x1b[?25l\x1b[1Gpulling manifest \x1b[K\npulling 970aa74c0a90: 100% ▕██████████████████▏ 274 MB                         \x1b[K\nverifying sha256 digest \x1b[K\nwriting manifest \x1b[K\nsuccess \x1b[K\x1b[?25h\x1b[?2026l\n';

  it('stripAnsi 가 남기지 않는다', () => {
    expect(stripAnsi(SPINNER)).toBe('pulling manifest ⠴ ');
  });

  it('매니페스트 단계 프레임이 원문이 아니라 pullingManifest 로 간다', () => {
    expect(toProgressEvent(extractLastLine(SPINNER))).toEqual({ key: 'pullingManifest' });
    // 한 조각에 프레임이 여러 개 붙어 와도
    expect(toProgressEvent(extractLastLine(SPINNER + SPINNER))).toEqual({ key: 'pullingManifest' });
  });

  it('완료 프레임의 마지막 줄은 success', () => {
    expect(extractLastLine(DONE)).toBe('success');
  });

  it('내려받는 중 프레임에서 퍼센트를 읽는다', () => {
    const frame = '\x1b[?2026h\x1b[?25l\x1b[A\x1b[1Gpulling manifest \x1b[K\npulling 4e5f1c2d3a4b:  45% ▕████████          ▏ 2.1 GB/4.6 GB   31 MB/s   1m20s\x1b[K\x1b[?25h\x1b[?2026l';
    expect(toProgressEvent(extractLastLine(frame))).toEqual({ key: 'pulling', params: { percent: '45%' } });
  });
});
