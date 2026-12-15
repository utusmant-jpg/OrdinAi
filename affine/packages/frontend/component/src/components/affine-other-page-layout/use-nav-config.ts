import { useI18n } from '@affine/i18n';
import { useMemo } from 'react';

export const useNavConfig = () => {
  const t = useI18n();
  return useMemo(
    () =>
      [
        {
          title: t['com.affine.other-page.nav.official-website'](),
          path: BUILD_CONFIG.githubUrl,
        },
        {
          title: t['com.affine.other-page.nav.contact-us'](),
          path: BUILD_CONFIG.discordUrl,
        },
      ].filter(link => link.path),
    [t]
  );
};
