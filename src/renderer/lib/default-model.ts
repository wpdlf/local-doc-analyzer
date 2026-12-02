import { useAppStore } from './store';
import { legacyModelToKeep, installedDefaultInsteadOf } from '../types';
import { t } from './i18n';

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

/**
 * 설정의 모델이 아예 깔려 있지 않으면 설치된 기본 모델로 바꿔 저장하고, 바꾸기 전 이름을 돌려준다. 아니면 null.
 *
 * QA36: 저장해 둔 모델('gemma3' 등)을 지운 기기는 첫 요약이 "모델 미설치" 로 실패했다 — `keepLegacyDefaultModel`
 * 은 설정이 새 기본값일 때만 본다. 판정은 `installedDefaultInsteadOf`(types): 설정의 모델이 깔려 있으면 손대지
 * 않고, 기본 모델이 하나도 없으면 아무 모델로나 바꾸지 않는다. 같은 두 자리(기동 · 설치 마법사 완료)가 부른다.
 */
export function switchToInstalledDefaultModel(installed: readonly string[]): string | null {
  const { settings, settingsLoadFailed, updateSettings } = useAppStore.getState();
  // keepLegacyDefaultModel 과 같은 가드 — 읽지 못한 설정의 스토어 값은 사용자의 설정이 아니다(저장도 봉인돼 있다).
  if (settingsLoadFailed || settings.provider !== 'ollama') return null;
  const instead = installedDefaultInsteadOf(settings.model, installed);
  if (!instead) return null;
  updateSettings({ ...settings, model: instead });
  return settings.model;
}

/** 바꿨다는 알림 문구 — 기동은 바로, 설치 마법사는 본 화면으로 넘어갈 때 띄운다. */
export function modelSwitchedMessage(from: string): string {
  return t('setup.modelSwitched', { from, to: useAppStore.getState().settings.model });
}
