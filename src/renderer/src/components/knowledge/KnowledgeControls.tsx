import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { KnowledgeLayout } from '../../../../shared/web/knowledge';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';

const layouts = [
  ['inbox', 'Inbox', 'view_agenda'],
  ['table', 'Table', 'table_rows'],
  ['gallery', 'Gallery', 'grid_view'],
  ['conversations', 'Conversations', 'forum'],
] as const;
const key = 'brief.knowledge.';
function read(name: string) {
  try {
    return window.localStorage.getItem(key + name);
  } catch {
    return null;
  }
}
function remember(name: string, value: string) {
  try {
    window.localStorage.setItem(key + name, value);
  } catch {
    /* The current window still has the choice. */
  }
}

export function useKnowledgeLayout() {
  const [layout, setLayout] = useState<KnowledgeLayout>(
    () => layouts.find(([id]) => id === read('layout'))?.[0] ?? 'inbox',
  );
  const [visible, setVisible] = useState(() => read('context') !== 'hidden');
  const [overlay, setOverlay] = useState(false);
  const [compact, setCompact] = useState(false);
  const host = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const node = host.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setCompact(entry.contentRect.width < 1060);
      if (entry.contentRect.width >= 1060) setOverlay(false);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  function chooseLayout(next: KnowledgeLayout) {
    setLayout(next);
    remember('layout', next);
  }
  function toggleMessage() {
    if (compact) {
      setOverlay(!overlay);
      return;
    }
    remember('context', visible ? 'hidden' : 'shown');
    setVisible(!visible);
    if (visible) toggleRef.current?.focus();
  }
  return { host, layout, chooseLayout, compact, showMessage: compact ? overlay : visible, toggleMessage, toggleRef };
}
type ToggleRef = { toggleRef: RefObject<HTMLButtonElement> };
export function KnowledgeControls({
  layout,
  onChange,
  enabled,
  show,
  toggle,
  toggleRef,
}: ToggleRef & {
  layout: KnowledgeLayout;
  onChange: (layout: KnowledgeLayout) => void;
  enabled: boolean;
  show: boolean;
  toggle: () => void;
}) {
  const label = show && enabled ? 'Hide message' : 'Show message';
  return (
    <div className="knowledge-controls">
      <div role="group" aria-label="Knowledge layout">
        {layouts.map(([id, title, icon]) => (
          <Button
            className="knowledge-layout-option"
            key={id}
            size="compact"
            variant="ghost"
            aria-label={title + ' view'}
            title={title}
            aria-pressed={layout === id}
            onClick={() => onChange(id)}
          >
            <Icon name={icon} size={16} />
            <span className="knowledge-layout-label">{title}</span>
          </Button>
        ))}
      </div>
      <Button
        ref={toggleRef}
        size="compact"
        variant="secondary"
        disabled={!enabled}
        aria-expanded={enabled && show}
        aria-label={label}
        onClick={toggle}
      >
        <Icon name="dock_to_right" size={17} />
        {label}
      </Button>
    </div>
  );
}
export function KnowledgeContext({
  compact,
  onClose,
  toggleRef,
  children,
}: ToggleRef & { compact: boolean; onClose: () => void; children: ReactNode }) {
  if (!compact)
    return (
      <aside aria-label="Source message" className="knowledge-context">
        {children}
      </aside>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="knowledge-context knowledge-overlay"
        showClose={false}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          requestAnimationFrame(() => toggleRef.current?.focus());
        }}
      >
        <DialogTitle className="brief-visually-hidden">Source message</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
