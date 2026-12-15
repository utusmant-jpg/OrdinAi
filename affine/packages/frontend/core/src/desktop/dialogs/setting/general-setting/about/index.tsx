import { Switch } from '@affine/component';
import {
  SettingHeader,
  SettingRow,
  SettingWrapper,
} from '@affine/component/setting-components';
import { currentVersionAtom } from '@affine/core/components/hooks/use-app-updater';
import { appIconMap, appNames } from '@affine/core/utils/channel';
import { useI18n } from '@affine/i18n';
import { useAtomValue } from 'jotai';

import { useAppSettingHelper } from '../../../../../components/hooks/affine/use-app-setting-helper';
import * as styles from './style.css';

export const AboutAffine = () => {
  const t = useI18n();
  const { appSettings, updateSettings } = useAppSettingHelper();
  const version = useAtomValue(currentVersionAtom) ?? BUILD_CONFIG.appVersion;
  const channel = BUILD_CONFIG.appBuildType;
  const appName = appNames[channel];
  return (
    <>
      <SettingHeader
        title={t['com.affine.aboutAFFiNE.title']()}
        subtitle={t['com.affine.aboutAFFiNE.subtitle']()}
        data-testid="about-title"
      />
      <SettingWrapper title={t['com.affine.aboutAFFiNE.version.title']()}>
        <SettingRow
          name={appName}
          desc={version}
          className={styles.appImageRow}
        >
          <img src={appIconMap[channel]} alt={appName} width={56} height={56} />
        </SettingRow>
        <SettingRow
          name={t['com.affine.aboutAFFiNE.version.editor.title']()}
          desc={BUILD_CONFIG.editorVersion}
        />
        {BUILD_CONFIG.ordinServerUrl && (
          <SettingRow
            name={t['com.affine.telemetry.enable']()}
            desc={t['com.affine.telemetry.enable.desc']()}
          >
            <Switch
              checked={appSettings.enableTelemetry !== false}
              onChange={enabled => updateSettings('enableTelemetry', enabled)}
            />
          </SettingRow>
        )}
      </SettingWrapper>
    </>
  );
};
