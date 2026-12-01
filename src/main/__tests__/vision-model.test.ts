import { describe, it, expect } from 'vitest';
import { isOllamaVisionModel, pickOllamaVisionModel } from '../vision-model';

/**
 * 이미지 분석 · OCR 에 쓸 Ollama 모델 고르기.
 *
 * 종전에는 이 판정이 index.ts 의 IPC 핸들러 안에 이름 목록으로 있었다(핸들러가 이 결과로 호출하는지는 ipc-handlers.test 가 본다). 기본 모델(gemma4:e2b)이 이미지를
 * 읽을 수 있는데도 이름 목록에 없어, 기본 설치만 한 사용자는 문서의 그림이 늘 건너뛰어지고 스캔 PDF 는 열리지 않았다.
 */
describe('isOllamaVisionModel', () => {
  it.each(['llava', 'llava:13b', 'llava-llama3:latest', 'llama3.2-vision:11b', 'bakllava', 'moondream:latest'])(
    '전용 Vision 모델 %s', (model) => { expect(isOllamaVisionModel(model)).toBe(true); },
  );

  it.each(['gemma4:e2b', 'gemma4', 'gemma4:e4b', 'gemma4:latest', 'Gemma4:E2B'])(
    '이미지를 읽는 요약 모델 %s', (model) => { expect(isOllamaVisionModel(model)).toBe(true); },
  );

  // 이름이 비슷할 뿐인 모델, 그리고 이미지를 못 읽는 모델(Ollama 의 capabilities 에 vision 이 없다: exaone3.5 · llama3.2).
  it.each(['', 'exaone3.5', 'llama3.2', 'llama3.2:latest', 'phi3', 'gemma4x:1b', 'gemma40', 'my-gemma4:e2b', 'nomic-embed-text'])(
    'Vision 모델이 아닌 %j', (model) => { expect(isOllamaVisionModel(model)).toBe(false); },
  );
});

describe('pickOllamaVisionModel', () => {
  it('선택한 모델이 이미지를 읽으면 그 모델을 쓴다 — 설치 목록은 보지 않는다', () => {
    expect(pickOllamaVisionModel('gemma4:e2b', [])).toBe('gemma4:e2b');
    expect(pickOllamaVisionModel('gemma4:e2b', ['llava:latest', 'gemma4:e2b'])).toBe('gemma4:e2b');
    expect(pickOllamaVisionModel('llava:13b', ['llava:latest'])).toBe('llava:13b');
  });

  it('선택한 모델이 이미지를 못 읽으면 설치된 전용 Vision 모델 중 첫째를 쓴다', () => {
    expect(pickOllamaVisionModel('exaone3.5', ['exaone3.5:latest', 'nomic-embed-text:latest', 'llava:latest', 'moondream:latest'])).toBe('llava:latest');
    expect(pickOllamaVisionModel('', ['llama3.2-vision:11b'])).toBe('llama3.2-vision:11b');
  });

  // 요약 모델을 일부러 다른 것으로 고른 사용자에게, 고르지 않은 요약 모델을 이미지 분석용으로 따로 올리지 않는다
  // (모델 두 개를 번갈아 싣게 된다). 전용 Vision 모델은 그 용도로 설치한 것이라 종전대로 대신 쓴다.
  it('이미지를 읽는 요약 모델은 대신 쓸 후보가 아니다', () => {
    expect(pickOllamaVisionModel('exaone3.5', ['exaone3.5:latest', 'gemma4:e2b'])).toBeNull();
    expect(pickOllamaVisionModel('exaone3.5', ['gemma4:e2b', 'llava:latest'])).toBe('llava:latest');
  });

  it('쓸 수 있는 모델이 없으면 null', () => {
    expect(pickOllamaVisionModel('exaone3.5', [])).toBeNull();
    expect(pickOllamaVisionModel('gemma3', ['gemma3:latest', 'nomic-embed-text:latest'])).toBeNull();
  });
});
