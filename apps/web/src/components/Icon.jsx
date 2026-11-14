import { memo } from 'react';
import { hasIcon, ICON_PATHS } from '../theme/icons.js';

/** Design pictogram (theme/icons.js), inherited colour (currentColor), decorative by default. */
function Icon({ name, size = 16, className = '', title }) {
  const paths = ICON_PATHS[hasIcon(name) ? name : 'help'];
  return (
    <svg
      className={`icon ${className}`.trim()}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : 'true'}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

export default memo(Icon);
