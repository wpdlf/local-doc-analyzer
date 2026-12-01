import { useAppStore } from './store';
import { legacyModelToKeep } from '../types';

/**
 * 기존 설치면 쓰던 모델을 설정에 고정한다. 고정했으면 그 이름을, 아니면 null 을 돌려준다.
 *
 * 판정은 `legacyModelToKeep`(types) 이 한다 — 설정의 모델이 새 기본값인데 그 모델은 없고 종전 기본 모델만
 * 깔려 있을 때. 여기서는 그 결과를 스토어와 settings.json 에 반영한다(`updateSettings` 가 저장까지 한다).
 * main 은 요청마다 settings.json 에서 모델을 읽으므로 화면만 바꿔서는 소용이 없다.
 *
 * 설치된 모델 목록을 아는 두 자리가 부른다: 기동(App 의 init)과 설치 마법사의 완료 시점.
 */
export function keepLegacyDefaultModel(installed: readonly string[]): string | null {
  const { settings, settingsLoadFailed, updateSettings } = useAppStore.getState();
  // 설정을 읽지 못한 기동의 스토어 값은 기본값이지 사용자의 설정이 아니다 — 그것을 근거로 고정하지 않는다.
  // (저장도 봉인돼 있어, 부르면 "저장을 중단했습니다" 배너만 기동 직후에 뜬다.)
  if (settingsLoadFailed) return null;
  if (settings.provider !== 'ollama') return null;
  const keep = legacyModelToKeep(settings.model, installed);
  if (!keep) return null;
  updateSettings({ ...settings, model: keep });
  return keep;
}
