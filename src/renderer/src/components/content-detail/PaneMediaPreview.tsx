import type { ControllerRef } from 'yet-another-react-lightbox';
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { PaneGallery } from './PaneGallery';
import { RecoveredPreviewActions } from './PreviewFileActions';
import './pane-media-preview.css';

export interface PreviewItem {
  accountId: string;
  recordId: string;
  displayId: string;
  fileId: string;
}
interface PreviewRequest {
  items: readonly PreviewItem[];
  selectedRecordId: string;
  selectedFileId: string;
}
interface Selection {
  items: readonly PreviewItem[];
  index: number;
  trigger: HTMLElement;
  readerKey: string;
}
interface Pane {
  open(request: PreviewRequest, trigger: HTMLElement): void;
  item: PreviewItem | undefined;
  actions: HTMLElement | null;
  setDetached(gone: boolean): void;
}
const Context = createContext<Pane | null>(null);
export const usePanePreview = () => useContext(Context);

/** Actions stay owned by the live message. A recycled row cannot leave stale callbacks behind. */
export function PreviewActions({ recordId, children }: { recordId: string; children: ReactNode }) {
  const pane = usePanePreview();
  const target = pane?.item?.recordId === recordId ? pane.actions : null;
  const notify = pane?.setDetached;
  useLayoutEffect(() => {
    if (!target || !notify) return;
    notify(false);
    return () => notify(true);
  }, [target, notify]);
  return target ? createPortal(children, target) : null;
}

/** Place immediately inside the non-scrolling reader. Keep the existing flex/grid children intact. */
export function PaneMediaPreview({ readerKey, children }: { readerKey: string | undefined; children: ReactNode }) {
  const inherited = usePanePreview();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [detached, setDetached] = useState(false);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const current = selection?.readerKey === readerKey ? selection : null;
  const item = current?.items[current.index];
  useLayoutEffect(() => {
    if (selection && !current) setSelection(null);
  }, [selection, current]);
  function open(request: PreviewRequest, trigger: HTMLElement) {
    const index = request.items.findIndex(
      (i) => i.recordId === request.selectedRecordId && i.fileId === request.selectedFileId,
    );
    if (index >= 0 && readerKey !== undefined) {
      setDetached(false);
      setSelection({ items: request.items, index, trigger, readerKey });
    }
  }
  return (
    <Context.Provider value={readerKey === undefined ? inherited : { open, item, actions, setDetached }}>
      {children}
      {current &&
        item &&
        actions &&
        detached &&
        createPortal(
          <RecoveredPreviewActions key={item.recordId} item={item} album={current.items.length > 1} />,
          actions,
        )}
      {current && item && (
        <PreviewLayer
          selection={current}
          item={item}
          actions={setActions}
          close={() => setSelection(null)}
          select={(index) => {
            if (current.items[index] && index !== current.index) setSelection({ ...current, index });
          }}
        />
      )}
    </Context.Provider>
  );
}

function PreviewLayer({
  selection,
  item,
  actions,
  close,
  select,
}: {
  selection: Selection;
  item: PreviewItem;
  actions(node: HTMLElement | null): void;
  close(): void;
  select(index: number): void;
}) {
  const controller = useRef<ControllerRef>(null);
  const surface = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [full, setFull] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const clear = () => clearTimeout(timer.current);
  const { trigger } = selection;
  useLayoutEffect(() => {
    const root = surface.current!;
    const parent = root.parentElement!;
    const position = parent.style.position;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    // At high zoom Chat can scroll the reader itself, including its header.
    const overflow = parent.style.overflow;
    const scrollTop = parent.scrollTop;
    parent.style.overflow = 'hidden';
    const align = () => {
      root.style.top = parent.scrollTop + 'px';
      root.style.bottom = -parent.scrollTop + 'px';
    };
    align();
    parent.addEventListener('scroll', align);
    const covered = new Set<HTMLElement>();
    function cover() {
      for (const node of parent.children)
        if (node instanceof HTMLElement && node !== root && !node.inert) {
          node.inert = true;
          covered.add(node);
        }
    }
    cover();
    const observer = new MutationObserver(cover);
    observer.observe(parent, { childList: true });
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      parent.removeEventListener('scroll', align);
      parent.style.position = position;
      parent.style.overflow = overflow;
      parent.scrollTop = scrollTop;
      for (const node of covered) node.inert = false;
      clear();
    };
  }, []);
  function dismiss() {
    const parent = surface.current!.parentElement!;
    const target =
      trigger.isConnected && parent.contains(trigger)
        ? trigger
        : (parent.querySelector<HTMLElement>('h1,h2,h3,[role="heading"]') ?? parent);
    flushSync(close);
    if (!target.isConnected) return;
    if (target !== trigger && !target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  function changeMode(next: boolean) {
    clear();
    if (next) surface.current?.focus({ preventScroll: true });
    else toggle.current?.focus({ preventScroll: true });
    setFull(next);
    setQuiet(next);
  }
  function reveal(event: React.PointerEvent<HTMLElement>) {
    if (!full) return;
    setQuiet(false);
    clear();
    if ((event.target as Element).closest('button,video,[role="menu"]')) return;
    timer.current = setTimeout(() => {
      const root = surface.current;
      if (!root || root.querySelector('button:focus,video:focus,[aria-expanded="true"],[data-state="open"]')) return;
      setQuiet(true);
    }, 2500);
  }
  // Message actions are React portals. Listen on their physical pane so Escape
  // cannot reach the conversation when the file menu returns focus.
  useLayoutEffect(() => {
    const root = surface.current!;
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (
        event.defaultPrevented ||
        target.closest('[role="menu"],[role="dialog"],input,textarea,[contenteditable="true"]')
      )
        return;
      if (full) {
        clear();
        if (quiet) flushSync(() => setQuiet(false));
        if (quiet && event.key === 'Tab') {
          event.preventDefault();
          toggle.current?.focus({ preventScroll: true });
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (full) changeMode(false);
        else dismiss();
      } else if (
        !target.closest('.yarl__container') &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'ArrowRight') controller.current?.next();
        else controller.current?.prev();
      }
    }
    root.addEventListener('keydown', onKey, true);
    return () => root.removeEventListener('keydown', onKey, true);
  });
  return (
    <section
      ref={surface}
      tabIndex={-1}
      aria-label="Attachment preview"
      className="pane-media-preview"
      data-testid="pane-media-preview"
      data-album-member={item.recordId}
      data-full={full || undefined}
      data-quiet={quiet || undefined}
      onPointerMove={reveal}
      onPointerDown={reveal}
    >
      <div className="pane-media-preview__bar">
        <div className="pane-media-preview__actions" ref={actions} />
        <IconButton
          ref={toggle}
          label={full ? 'Exit full screen' : 'Full screen'}
          title={full ? 'Exit full screen' : 'Full screen'}
          onClick={() => changeMode(!full)}
        >
          <Icon name={full ? 'fullscreen_exit' : 'fullscreen'} />
        </IconButton>
        <IconButton ref={closeButton} label="Close preview" title="Close preview" onClick={dismiss}>
          <Icon name="close" />
        </IconButton>
      </div>
      <PaneGallery
        controller={controller}
        item={item}
        index={selection.index}
        count={selection.items.length}
        onIndexChange={select}
      />
    </section>
  );
}
