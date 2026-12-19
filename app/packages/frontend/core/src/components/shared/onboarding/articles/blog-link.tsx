import { link } from './blocks.css';

export const BlogLink = () => {
  if (!BUILD_CONFIG.changelogUrl) return null;
  return (
    <a className={link} href={BUILD_CONFIG.changelogUrl}>
      Release notes
    </a>
  );
};
