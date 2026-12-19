import clsx from 'clsx';
import type { FC } from 'react';

import { OrdinMark } from '../ordin-brand';
import { authHeaderWrapper } from './share.css';

export const AuthHeader: FC<{
  title: string;
  subTitle?: string;
  className?: string;
}> = ({ title, subTitle, className }) => {
  return (
    <div className={clsx(authHeaderWrapper, className)}>
      <p>
        <OrdinMark className="logo" />
        {title}
      </p>
      <p>{subTitle}</p>
    </div>
  );
};
