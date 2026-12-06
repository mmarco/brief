import type { CSSProperties } from 'react';

/**
 * The style of a `<fieldset disabled>` that holds controls while a Contact decision is pending. Native fieldsets
 * hold controls the holder does not own: disabled descendants take no click or focus, and no pointer events reach
 * them, so a menu that opens on pointerdown stays shut. `display: contents` leaves the layout as it was.
 */
export function holdStyle(held: boolean): CSSProperties {
  return {
    display: 'contents',
    border: 0,
    padding: 0,
    margin: 0,
    minWidth: 0,
    ...(held ? { pointerEvents: 'none' as const } : {}),
  };
}
