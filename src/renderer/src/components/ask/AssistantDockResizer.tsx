/**
 * The Assistant dock's left border as a resize handle (assistant-dock "The dock width is adjustable"). A drag to the
 * left widens the dock. While the pointer moves, the width goes straight to the shell's `--assistant-dock-width`, so
 * the dock and its top-bar header follow without a render; the store takes the width when the drag ends.
 */
import { useRef, useState } from 'react';
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MIN_WIDTH,
  clampDockWidth,
  dockWidthLimit,
  setDockWidth,
  useDockWidth,
} from '../../lib/assistantDockWidth';

const STEP = 16;

export function AssistantDockResizer(): JSX.Element {
  const stored = useDockWidth();
  const drag = useRef<{ x: number; width: number; latest: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const limit = dockWidthLimit(window.innerWidth);
  const width = clampDockWidth(stored, window.innerWidth);
  const choose = (next: number): void => setDockWidth(clampDockWidth(next, window.innerWidth));
  const handle = useRef<HTMLDivElement>(null);
  const shell = (node: Element | null): HTMLElement | null => node?.closest<HTMLElement>('.shell__main') ?? null;
  const end = (keep: boolean): void => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    setDragging(false);
    // A press without a move keeps the width (it is also the first half of a double-click).
    const next = keep && state.latest !== state.width ? state.latest : stored;
    // The shell's value is the saved width again, so React's style and the DOM agree after every drag.
    shell(handle.current)?.style.setProperty('--assistant-dock-width', `${next}px`);
    if (next !== stored) setDockWidth(next);
  };
  return (
    <div
      ref={handle}
      className="assistant-dock-resizer"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize Assistant"
      aria-controls="assistant-dock"
      aria-valuemin={DOCK_MIN_WIDTH}
      aria-valuemax={limit}
      aria-valuenow={width}
      title="Drag to resize. Double-click to reset."
      data-dragging={dragging || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const dock = event.currentTarget.parentElement;
        if (!dock) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const start = dock.getBoundingClientRect().width;
        drag.current = { x: event.clientX, width: start, latest: start };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        // No button held: the drag ended without a release reaching the handle.
        if (!state || event.buttons === 0) return;
        state.latest = clampDockWidth(state.width + (state.x - event.clientX), window.innerWidth);
        shell(event.currentTarget)?.style.setProperty('--assistant-dock-width', `${state.latest}px`);
      }}
      onPointerUp={(event) => event.currentTarget.releasePointerCapture?.(event.pointerId)}
      onPointerCancel={() => end(false)}
      // The one place a drag ends: a release, a cancel, or the dock hidden while the border moves (Escape).
      onLostPointerCapture={() => end(true)}
      onDoubleClick={() => setDockWidth(DOCK_DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        const next =
          event.key === 'ArrowLeft'
            ? width + STEP
            : event.key === 'ArrowRight'
              ? width - STEP
              : event.key === 'Home'
                ? DOCK_MIN_WIDTH
                : event.key === 'End'
                  ? limit
                  : null;
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        choose(next);
      }}
    />
  );
}
