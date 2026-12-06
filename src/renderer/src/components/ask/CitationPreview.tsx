import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type HTMLAttributes,
} from 'react';
import { DrilldownLink } from '../NavigationLink.js';
import type { ContextItem } from '../../../../shared/web/types.js';
import { Popover, PopoverAnchor, PopoverContent, PopoverArrow } from '../ui/popover.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from '../contentSourceStyles.js';
import { copyTitle, rowWhere } from '../../lib/searchRowText.js';
import { formatListDate } from '../../lib/listDate.js';
import { savedCopyMarkdownPreview } from '../markdown/markdown.js';
import { SOURCE_STATUS_LABELS, sourceStatusLabel } from '../SourceStatus.js';

type CopyMap = { copies: ReadonlyMap<string, ContextItem>; hrefs: ReadonlyMap<string, string> };
type ThreadActivation = (itemId: string, anchor: HTMLAnchorElement, keyboard: boolean) => void;
type Active = {
  occurrence: string;
  answerId: string;
  citationId: string;
  itemId: string;
  href: string;
  anchor: HTMLAnchorElement;
};
type PreviewOwner = {
  active: Active | null;
  cardId: string;
  show: (next: Active, touch?: boolean) => void;
  leave: () => void;
  enter: () => void;
  dismiss: (restoreFocus?: boolean) => void;
  focusCard: () => void;
  release: (anchor: HTMLAnchorElement) => void;
  blur: (target: EventTarget | null) => void;
  activate: (itemId: string, anchor: HTMLAnchorElement, keyboard: boolean) => boolean;
};
const Owner = createContext<PreviewOwner | null>(null);
/** Where keyboard focus enters a card: its first action, or a purged card's notice (it has no action). */
const CARD_FOCUS = 'a, [data-testid="citation-preview-purged"]';
const Scope = createContext<{ answerId: string; copies: ReadonlyMap<string, ContextItem> | undefined } | null>(null);

export function CitationPreviewScope({
  answerId,
  copies,
  children,
}: {
  answerId: string;
  copies: ReadonlyMap<string, ContextItem> | undefined;
  children: ReactNode;
}): JSX.Element {
  const value = useMemo(() => ({ answerId, copies }), [answerId, copies]);
  return <Scope.Provider value={value}>{children}</Scope.Provider>;
}

/** A text-only view of already-loaded evidence. No current-source or media authority. */
export function CitationPreviewCard({
  item,
  href,
  now,
  onActivate,
}: {
  item: ContextItem;
  href: string;
  now: number;
  onActivate?: ((event: import('react').MouseEvent<HTMLAnchorElement>) => void) | undefined;
}): JSX.Element {
  const entry = item.entry;
  const source = (SOURCE_STYLES[entry.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label;
  const where = rowWhere(entry.place);
  const excerpt = useMemo(() => savedCopyMarkdownPreview(entry, 180), [entry.bodyMd]);
  const date = typeof entry.timestamp === 'number' ? formatListDate(entry.timestamp, entry.allDay === true, now) : '';
  const opensThread = new URL(href, 'http://brief.local').searchParams.has('thread');
  if (item.lifecycle === 'deleted-from-brief') return <PurgedCitationCard />;
  const status = [
    entry.bodyStatus && entry.bodyStatus !== 'ok' ? `Body status: ${entry.bodyStatus}` : null,
    sourceStatusLabel(item.lifecycle),
    item.sourceRemoved && item.lifecycle !== 'deleted-at-source' ? 'Live source removed' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <p className="citation-preview__source">
        <SourceLogo source={entry.source} size={16} />
        <span>
          {source}
          {where ? ` › ${where}` : ''}
        </span>
      </p>
      <h2 className="citation-preview__title">
        <DrilldownLink to={href} data-testid="citation-preview-title" onClick={onActivate}>
          {entry.title?.trim() || copyTitle(entry, source)}
        </DrilldownLink>
      </h2>
      <p className="citation-preview__excerpt">{excerpt ? `“${excerpt}”` : 'No text in saved copy'}</p>
      <p className="citation-preview__meta">
        Saved copy · {item.sentAs === 'snippet' ? 'Snippet only' : 'Whole record'}
        {entry.bodyStatus && entry.bodyStatus !== 'ok' ? ` · Body status: ${entry.bodyStatus}` : ''}
        {item.lifecycle === 'deleted-at-source'
          ? ` · ${SOURCE_STATUS_LABELS['deleted-at-source']}`
          : item.sourceRemoved
            ? ' · Live source removed'
            : ''}
      </p>
      {status && (
        <p className="citation-preview__status" role="note" aria-label={status} title={status}>
          {status}
        </p>
      )}
      <div className="citation-preview__footer">
        <span>{date || 'Date unknown'}</span>
        <DrilldownLink to={href} data-testid="citation-preview-open" onClick={onActivate}>
          {opensThread
            ? ['slack', 'imessage', 'whatsapp', 'gmail', 'apple-mail', 'outlook-mail'].includes(entry.source) &&
              !entry.metadataLines.some((line) => line.startsWith('Slack profile:'))
              ? 'Open thread →'
              : 'Open content →'
            : 'Open saved copy →'}
        </DrilldownLink>
      </div>
    </>
  );
}

/**
 * A citation whose record was Deleted from Brief: its number and opaque identity stay, and the card says so with no
 * title, excerpt, date, attachment facts or saved-copy fallback (ask-source-snapshots "Purged citation preview").
 */
function PurgedCitationCard(): JSX.Element {
  return (
    <>
      <h2 className="citation-preview__title" data-testid="citation-preview-purged" tabIndex={-1}>
        {SOURCE_STATUS_LABELS['deleted-from-brief']}
      </h2>
      <p className="citation-preview__meta">
        The source content of this citation is no longer in Brief. The answer’s own words are unchanged.
      </p>
    </>
  );
}

/** One floating card for the entire Ask surface; maps remain the citation-link owner. */
export function CitationPreviewProvider({
  maps,
  readingRef,
  children,
  onOpenThread,
}: {
  maps: ReadonlyMap<string, CopyMap>;
  readingRef: RefObject<HTMLElement>;
  children: ReactNode;
  onOpenThread?: ThreadActivation | undefined;
}): JSX.Element {
  const [active, setActive] = useState<Active | null>(null);
  const [cardSize, setCardSize] = useState<'regular' | 'compact' | 'minimal' | 'tight'>('regular');
  const activeRef = useRef(active);
  activeRef.current = active;
  const cardRef = useRef<HTMLDivElement | null>(null);
  const cardId = useId();
  const suppressed = useRef<HTMLAnchorElement | null>(null);
  const pointerInside = useRef(false);
  const pinned = useRef(false);
  const focusPending = useRef(false);
  const fitObserver = useRef<ResizeObserver | null>(null);
  const fitFrame = useRef<number | null>(null);
  const setCardRef = useCallback((node: HTMLDivElement | null) => {
    fitObserver.current?.disconnect();
    fitObserver.current = null;
    if (fitFrame.current !== null) cancelAnimationFrame(fitFrame.current);
    fitFrame.current = null;
    cardRef.current = node;
    if (node) {
      const fit = (): void => {
        const available = parseFloat(
          getComputedStyle(node).getPropertyValue('--radix-popover-content-available-height'),
        );
        const base =
          available > 0 && available < 180 ? 'minimal' : available > 0 && available < 280 ? 'compact' : 'regular';
        const rendered = node.getAttribute('data-preview-size');
        const content = node.querySelector<HTMLElement>('.citation-preview__content');
        const overflowing = content !== null && content.scrollHeight > content.clientHeight + 1;
        // The minimum card may still be taller than Radix's collision space.
        // Compress only after measuring its rendered content, and keep that size
        // until there is enough room to show a fuller card again.
        const next =
          base === 'minimal' && (rendered === 'tight' || (rendered === 'minimal' && overflowing))
            ? 'tight'
            : rendered === 'tight' && available > 0 && available < 220
              ? 'tight'
              : base;
        if (next !== rendered) {
          setCardSize(next);
          fitFrame.current = requestAnimationFrame(fit);
        }
      };
      fitObserver.current = new ResizeObserver(fit);
      fitObserver.current.observe(node);
      fitObserver.current.observe(document.documentElement);
      fit();
    }
    if (node && focusPending.current) {
      focusPending.current = false;
      node.querySelector<HTMLElement>(CARD_FOCUS)?.focus();
    }
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const clear = (): void => {
    generation.current++;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const dismiss = (restoreFocus = false): void => {
    clear();
    const anchor = activeRef.current?.anchor;
    suppressed.current = anchor ?? null;
    pointerInside.current = false;
    pinned.current = false;
    focusPending.current = false;
    setActive(null);
    if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
  };
  const enter = (): void => {
    pointerInside.current = true;
    clear();
  };
  const leave = (): void => {
    pointerInside.current = false;
    clear();
    const current = activeRef.current;
    if (
      pinned.current ||
      !current ||
      current.anchor.contains(document.activeElement) ||
      cardRef.current?.contains(document.activeElement)
    )
      return;
    const ticket = generation.current;
    timer.current = setTimeout(() => {
      if (
        ticket === generation.current &&
        !current.anchor.contains(document.activeElement) &&
        !cardRef.current?.contains(document.activeElement)
      )
        dismiss();
    }, 400);
  };
  const owner = useMemo<PreviewOwner>(
    () => ({
      active,
      cardId,
      enter,
      leave,
      dismiss,
      activate: (itemId, anchor, keyboard) => {
        if (!onOpenThread) return false;
        dismiss();
        onOpenThread(itemId, anchor, keyboard);
        return true;
      },
      release: (anchor) => {
        if (suppressed.current === anchor) suppressed.current = null;
      },
      blur: (target) => {
        if (target instanceof Node && (activeRef.current?.anchor.contains(target) || cardRef.current?.contains(target)))
          return;
        if (!pointerInside.current) leave();
      },
      show: (next, touch = false) => {
        if (suppressed.current === next.anchor) return;
        clear();
        pinned.current = touch;
        setActive((previous) => (previous?.occurrence === next.occurrence ? previous : next));
      },
      focusCard: () => {
        const action = cardRef.current?.querySelector<HTMLElement>(CARD_FOCUS);
        if (action) action.focus();
        else focusPending.current = true;
      },
    }),
    [active, cardId, onOpenThread],
  );
  const copyMap = active ? maps.get(active.answerId) : undefined;
  const item = active ? copyMap?.copies.get(active.citationId) : undefined;
  const valid = !!(active && item?.id === active.itemId && copyMap?.hrefs.get(active.citationId) === active.href);
  // A virtual anchor keeps the original Link mounted (and focused) on open/replacement.
  const virtualRef = useMemo(() => ({ current: active?.anchor ?? null }), [active?.anchor]);

  useEffect(() => {
    if (active && !valid) dismiss();
    if (valid && focusPending.current) {
      const action = cardRef.current?.querySelector<HTMLElement>(CARD_FOCUS);
      if (action) {
        focusPending.current = false;
        action.focus();
      }
    }
  });
  useEffect(() => {
    if (!active) return;
    const onScroll = (event: Event): void => {
      const target = event.target;
      if (target instanceof Node && cardRef.current?.contains(target)) return;
      if (
        target === document ||
        target === readingRef.current ||
        (target instanceof Element && target.contains(active.anchor))
      )
        dismiss();
    };
    const observer = new MutationObserver(() => {
      if (!active.anchor.isConnected) dismiss();
    });
    observer.observe(readingRef.current ?? document.body, { childList: true, subtree: true });
    document.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('scroll', onScroll, true);
      clear();
    };
    // The anchor's lifetime owns these listeners; event handlers read current refs.
  }, [active?.anchor, readingRef]);
  useEffect(() => () => clear(), []);

  return (
    <Owner.Provider value={owner}>
      <Popover
        open={valid}
        modal={false}
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <PopoverAnchor virtualRef={virtualRef} />
        {children}
        {valid && active && item ? (
          <PopoverContent
            ref={setCardRef}
            id={cardId}
            className="citation-preview"
            data-testid="citation-preview"
            data-preview-size={cardSize}
            aria-label={
              item.lifecycle === 'deleted-from-brief'
                ? `Saved source: ${SOURCE_STATUS_LABELS['deleted-from-brief']}`
                : `Saved source: ${copyTitle(item.entry, (SOURCE_STYLES[item.entry.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label)}`
            }
            align="start"
            collisionBoundary={readingRef.current?.parentElement ?? readingRef.current}
            sideOffset={6}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={() => dismiss(cardRef.current?.contains(document.activeElement))}
            onInteractOutside={(event) => {
              if (active.anchor.contains(event.target as Node)) event.preventDefault();
            }}
            onPointerEnter={enter}
            onPointerLeave={leave}
            onFocusCapture={clear}
            onBlurCapture={(event) => owner.blur(event.relatedTarget)}
            onKeyDown={(event) => {
              if (event.key === 'Tab' && event.shiftKey && event.target === cardRef.current?.querySelector('a')) {
                event.preventDefault();
                active.anchor.focus();
              }
            }}
          >
            <div className="citation-preview__content">
              <CitationPreviewCard
                item={item}
                href={active.href}
                now={Date.now()}
                onActivate={(event) => {
                  if (
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey ||
                    !new URL(active.href, 'http://brief.local').searchParams.has('thread')
                  )
                    return;
                  if (owner.activate(item.id, active.anchor, event.detail === 0)) event.preventDefault();
                }}
              />
            </div>
            <PopoverArrow className="citation-preview__arrow" width={10} height={6} />
          </PopoverContent>
        ) : null}
      </Popover>
    </Owner.Provider>
  );
}

/** Used only by an AST-authorized pill; preview data never makes a token citable. */
export function useCitationPreview(
  citationId: string | undefined,
  href: string | null,
): HTMLAttributes<HTMLAnchorElement> | undefined {
  const owner = useContext(Owner);
  const scope = useContext(Scope);
  const occurrence = useId();
  const item = citationId ? scope?.copies?.get(citationId) : undefined;
  if (!owner || !scope || !item || !citationId || !href) return undefined;
  const show = (anchor: HTMLAnchorElement, touch = false): void =>
    owner.show({ occurrence, anchor, citationId, href, answerId: scope.answerId, itemId: item.id }, touch);
  return {
    'aria-expanded': owner.active?.occurrence === occurrence,
    'aria-controls': owner.active?.occurrence === occurrence ? owner.cardId : undefined,
    'aria-haspopup': 'dialog',
    onPointerEnter: (event) => {
      if (event.pointerType === 'mouse') {
        owner.enter();
        owner.release(event.currentTarget);
        show(event.currentTarget);
      }
    },
    // The pointer coming back to the citation whose card is open cancels its pending leave. When content shifting
    // under a still pointer removes the element it was over, Chromium sends only a pointerover (from that element's
    // parent) as the citation moves back, and React reports no enter for it, so the leave timer would dismiss the card.
    onPointerOver: (event) => {
      const from = event.relatedTarget;
      if (
        event.pointerType === 'mouse' &&
        owner.active?.occurrence === occurrence &&
        !(from instanceof Node && event.currentTarget.contains(from))
      )
        owner.enter();
    },
    onPointerLeave: (event) => {
      owner.release(event.currentTarget);
      owner.leave();
    },
    onFocus: (event) => show(event.currentTarget),
    onBlur: (event) => {
      owner.release(event.currentTarget);
      owner.blur(event.relatedTarget);
    },
    onPointerDown: (event) => {
      if (event.pointerType === 'touch') event.currentTarget.dataset.citationTouch = 'true';
      else delete event.currentTarget.dataset.citationTouch;
    },
    onClick: (event) => {
      if (
        event.currentTarget.dataset.citationTouch === 'true' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.button === 0
      ) {
        event.preventDefault();
        owner.release(event.currentTarget);
        show(event.currentTarget, true);
      } else if (
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        new URL(href, 'http://brief.local').searchParams.has('thread')
      ) {
        if (owner.activate(item.id, event.currentTarget, event.detail === 0)) event.preventDefault();
      }
    },
    onKeyDown: (event) => {
      delete event.currentTarget.dataset.citationTouch;
      if (
        event.key === 'ArrowDown' ||
        (event.key === 'Tab' && !event.shiftKey && owner.active?.occurrence === occurrence)
      ) {
        event.preventDefault();
        owner.release(event.currentTarget);
        show(event.currentTarget);
        owner.focusCard();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        owner.dismiss();
      }
    },
  };
}
