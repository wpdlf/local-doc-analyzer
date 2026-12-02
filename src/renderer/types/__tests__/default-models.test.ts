import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SETTINGS,
  DEFAULT_OLLAMA_MODEL,
  LEGACY_DEFAULT_OLLAMA_MODEL,
  INITIAL_INSTALL_MODELS,
  KOREAN_RECOMMENDED_MODELS,
  OPTIONAL_KOREAN_MODEL,
  matchesModel,
  missingInitialModels,
  legacyModelToKeep,
  installedDefaultInsteadOf,
} from '../index';

// 기본 모델을 gemma3 → gemma4:e2b 로 바꾸면서 세운 규칙.
// 핵심은 "새 기기는 새 모델을 받고, 종전 모델이 깔린 기기는 아무것도 강제로 받지 않는다" 이다.
// 바꾸기 전 코드는 첫 설치 목록에서 빠진 모델을 매 기동 백그라운드로 받았으므로(ensureDefaultModels),
// 상수만 바꾸면 기존 사용자 전원이 업데이트 직후 4.6GB 를 받게 된다.

describe('기본 모델 상수', () => {
  it('기본 모델은 태그까지 적은 gemma4:e2b 다 — bare gemma4 는 latest(e4b, 6.6GB)로 받아진다', () => {
    expect(DEFAULT_OLLAMA_MODEL).toBe('gemma4:e2b');
    expect(LEGACY_DEFAULT_OLLAMA_MODEL).toBe('gemma3');
  });

  it('기본 설정 · 첫 설치 목록 · 추천 목록이 같은 기본 모델을 가리킨다', () => {
    expect(DEFAULT_SETTINGS.model).toBe(DEFAULT_OLLAMA_MODEL);
    expect(INITIAL_INSTALL_MODELS as readonly string[]).toEqual([DEFAULT_OLLAMA_MODEL, 'nomic-embed-text']);
    expect(KOREAN_RECOMMENDED_MODELS).toContain(DEFAULT_OLLAMA_MODEL);
  });

  it('종전 기본 모델도 추천 목록에 남는다 — 빠지면 gemma3 을 쓰는 기존 사용자에게 한국어 문서마다 모델 변경 안내가 뜬다', () => {
    expect(KOREAN_RECOMMENDED_MODELS).toContain(LEGACY_DEFAULT_OLLAMA_MODEL);
  });

  it('태그가 다른 gemma4 는 기본 모델이 아니다', () => {
    expect(matchesModel('gemma4:e2b', DEFAULT_OLLAMA_MODEL)).toBe(true);
    for (const other of ['gemma4:latest', 'gemma4:e4b', 'gemma4:12b', 'gemma4:e2b-it-qat', 'gemma4']) {
      expect(matchesModel(other, DEFAULT_OLLAMA_MODEL), other).toBe(false);
    }
  });
});

describe('missingInitialModels — 아직 받아야 하는 모델', () => {
  it('새 기기: 기본 모델과 임베딩 모델을 둘 다 받는다', () => {
    expect(missingInitialModels([])).toEqual(['gemma4:e2b', 'nomic-embed-text']);
  });

  it('둘 다 있으면 받을 것이 없다', () => {
    expect(missingInitialModels(['gemma4:e2b', 'nomic-embed-text:latest'])).toEqual([]);
  });

  it('종전 기본 모델이 깔린 기기는 새 기본 모델을 받지 않는다', () => {
    expect(missingInitialModels(['gemma3:latest', 'nomic-embed-text:latest'])).toEqual([]);
    expect(missingInitialModels(['gemma3:4b', 'nomic-embed-text:latest'])).toEqual([]);
  });

  it('그래도 임베딩 모델이 빠졌으면 그것은 받는다', () => {
    expect(missingInitialModels(['gemma3:latest'])).toEqual(['nomic-embed-text']);
  });

  it('gemma3n 은 gemma3 이 아니다 — 새 기본 모델을 받는다', () => {
    expect(missingInitialModels(['gemma3n:e4b', 'nomic-embed-text:latest'])).toEqual(['gemma4:e2b']);
  });

  it('다른 모델만 있는 기기는 기본 모델을 받는다 (종전 동작 그대로)', () => {
    expect(missingInitialModels(['llama3.2:latest', 'nomic-embed-text:latest'])).toEqual(['gemma4:e2b']);
  });

  it('선택 설치 모델은 종전 모델이 있어도 그대로 요구된다', () => {
    const wanted = [...INITIAL_INSTALL_MODELS, OPTIONAL_KOREAN_MODEL];
    expect(missingInitialModels(['gemma3:latest', 'nomic-embed-text:latest'], wanted)).toEqual([OPTIONAL_KOREAN_MODEL]);
  });
});

describe('legacyModelToKeep — 기존 설치는 쓰던 모델을 그대로 쓴다', () => {
  // 설정을 한 번도 저장하지 않은 사용자는 settings.json 에 model 이 없다. 그 사용자가 업데이트하면
  // 설정의 모델이 새 기본값(gemma4:e2b)으로 읽히는데 그 모델은 깔려 있지 않다 → 요약이 404 로 실패한다.
  it('설정이 새 기본값인데 그 모델은 없고 종전 모델만 있으면 종전 모델을 쓴다', () => {
    expect(legacyModelToKeep('gemma4:e2b', ['gemma3:latest', 'nomic-embed-text:latest'])).toBe('gemma3');
    expect(legacyModelToKeep('gemma4:e2b', ['gemma3'])).toBe('gemma3');
  });

  it('latest 가 아닌 태그만 깔려 있으면 그 이름을 그대로 쓴다 — bare gemma3 은 latest 를 찾아 404 다', () => {
    expect(legacyModelToKeep('gemma4:e2b', ['gemma3:12b', 'nomic-embed-text:latest'])).toBe('gemma3:12b');
  });

  it('새 기본 모델이 깔려 있으면 손대지 않는다', () => {
    expect(legacyModelToKeep('gemma4:e2b', ['gemma3:latest', 'gemma4:e2b'])).toBeNull();
  });

  it('사용자가 다른 모델을 골랐으면 손대지 않는다', () => {
    expect(legacyModelToKeep('exaone3.5', ['gemma3:latest'])).toBeNull();
    expect(legacyModelToKeep('gemma3', ['gemma3:latest'])).toBeNull();
    expect(legacyModelToKeep('gemma4:e4b', ['gemma3:latest'])).toBeNull();
  });

  it('종전 모델도 없으면(새 기기 · 다른 모델만 있는 기기) 손대지 않는다', () => {
    expect(legacyModelToKeep('gemma4:e2b', [])).toBeNull();
    expect(legacyModelToKeep('gemma4:e2b', ['llama3.2:latest'])).toBeNull();
    expect(legacyModelToKeep('gemma4:e2b', ['gemma3n:e4b'])).toBeNull();
  });
});

// QA36: 설정을 한 번이라도 저장한 기존 사용자(model 'gemma3' 이 settings.json 에 있다)가 Ollama 를 다시 깔거나
// 모델을 지우면, 설치 마법사는 새 기본 모델을 받는데 설정은 'gemma3' 그대로라 첫 요약이 "모델 미설치" 로 실패했다.
// legacyModelToKeep 은 저장값이 새 기본값일 때만 보므로 이 경우를 못 본다.
describe('installedDefaultInsteadOf — 설정의 모델이 깔려 있지 않을 때 대신 쓸 기본 모델', () => {
  it('설정의 모델이 없고 새 기본 모델이 있으면 새 기본 모델', () => {
    expect(installedDefaultInsteadOf('gemma3', ['gemma4:e2b', 'nomic-embed-text:latest'])).toBe(DEFAULT_OLLAMA_MODEL);
    expect(installedDefaultInsteadOf('exaone3.5', ['gemma4:e2b'])).toBe(DEFAULT_OLLAMA_MODEL);
  });

  it('설정의 모델이 깔려 있으면 null — gemma3 이 깔린 기존 사용자는 그대로 둔다(v1.13.0 결정)', () => {
    expect(installedDefaultInsteadOf('gemma3', ['gemma3:latest', 'gemma4:e2b', 'nomic-embed-text:latest'])).toBeNull();
    expect(installedDefaultInsteadOf('exaone3.5', ['exaone3.5:latest', 'gemma4:e2b'])).toBeNull();
    expect(installedDefaultInsteadOf('gemma4:e2b', ['gemma4:e2b'])).toBeNull();
  });

  it('새 기본 모델이 없으면 깔려 있는 종전 기본 모델 — legacyModelToKeep 과 같은 이름 규칙', () => {
    expect(installedDefaultInsteadOf('exaone3.5', ['gemma3:latest', 'nomic-embed-text:latest'])).toBe(LEGACY_DEFAULT_OLLAMA_MODEL);
    expect(installedDefaultInsteadOf('exaone3.5', ['gemma3:4b'])).toBe('gemma3:4b');
    expect(installedDefaultInsteadOf('gemma4:e2b', ['gemma3:latest'])).toBe(legacyModelToKeep('gemma4:e2b', ['gemma3:latest']));
  });

  it('대신할 기본 모델이 없으면 null — 아무 모델로나 바꾸지 않는다', () => {
    expect(installedDefaultInsteadOf('gemma3', ['nomic-embed-text:latest'])).toBeNull();
    expect(installedDefaultInsteadOf('gemma3', ['llama3.2:latest', 'gemma3n:e4b'])).toBeNull();
    expect(installedDefaultInsteadOf('gemma3', [])).toBeNull();
  });

  it('콜론 경계로 판정한다 — gemma3n 은 gemma3 이 아니다', () => {
    expect(installedDefaultInsteadOf('gemma3', ['gemma3n:e4b', 'gemma4:e2b'])).toBe(DEFAULT_OLLAMA_MODEL);
  });
});
