import type { CSSProperties } from 'react';
import './source-logo.css';

interface IconProps {
  name: string;
  label?: string;
  size?: number;
  filled?: boolean;
  className?: string;
}

/** Local Material Symbols. Decorative by default; named when it conveys meaning. */
export function Icon({ name, label, size = 20, filled = false, className = '' }: IconProps): JSX.Element {
  const style: CSSProperties = { fontSize: size, fontVariationSettings: `'FILL' ${filled ? 1 : 0}` };
  return (
    <span
      className={`brief-icon ${className}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={style}
    >
      {name}
    </span>
  );
}
