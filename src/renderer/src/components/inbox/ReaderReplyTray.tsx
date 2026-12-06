import { ReaderLayoutContext } from '../../lib/inboxReaderAnchor';
import {
  forwardRef,
  useContext,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ComposerPresentation } from '../../lib/composerPresentation';
import { Button, IconButton } from '../ui/button';
import { ComposerTip } from '../compose/ComposerControls';
import { Icon } from '../ui/Icon';

export interface ReaderReplyTrayHandle {
  reveal(afterReveal?: () => void): void;
}

/**
 * The closed opener's visible text (compact-inbox-density-and-controls D9): "Reply to <first name>…" (or "Reply all
 * to <first name>…") when the label names one person (`person`: a mail sender or a 1:1 chat), in the chat form
 * "Reply to <name>…" or the mail form "Reply to <name> · <date>" (MailReplyBox). An address shows whole. A group,
 * channel or several-person label shows whole, and so does any other label. The full label stays the accessible name.
 */
function shortReplyLabel(label: string, person: boolean): string {
  if (!person) return label;
  const match = /^(Reply(?: all)? to) (.+?)(?:…| · .*)$/su.exec(label);
  if (!match) return label;
  const name = match[2]!.trim();
  const first = name.includes('@') ? name : name.split(/\s+/u)[0]!;
  return `${match[1]} ${first}…`;
}

/** Hiding this presentation never closes or replaces its source-owned composer. */
export const ReaderReplyTray = forwardRef<
  ReaderReplyTrayHandle,
  {
    label: string;
    inlineChat?: boolean;
    inlineActions?: ReactNode;
    /** The label names one person (a mail sender or a 1:1 chat): the closed opener shows the first name only. */
    person?: boolean | undefined;
    presentation: ComposerPresentation;
    children: ReactNode;
    canSend?: boolean | undefined;
    notice?: ReactNode;
    onOpenFocus?: (() => void) | undefined;
  }
>(function ReaderReplyTray(
  {
    label,
    person = false,
    presentation,
    children,
    canSend = true,
    notice,
    onOpenFocus,
    inlineActions,
    inlineChat = false,
  },
  ref,
) {
  const layout = useContext(ReaderLayoutContext);
  const preserve = (change: () => void) => (layout ? layout.preserve(change) : change());
  const [disclosed, setExpanded] = useState(false);
  const expanded = inlineChat || disclosed;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const opener = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const returningFocus = useRef(false);
  const inlineButtons = useRef<HTMLDivElement>(null);
  const lastInlineAction = useRef(0);
  const pending = useRef<Array<() => void>>([]);
  const id = useId();
  const focusEditor = () =>
    editor.current
      ?.querySelector<HTMLElement>('textarea, [contenteditable="true"], input')
      ?.focus({ preventScroll: true });
  const reveal = (afterReveal = onOpenFocus ?? focusEditor): void => {
    if (expandedRef.current) afterReveal();
    else {
      pending.current.push(afterReveal);
      if (inlineActions) setExpanded(true);
      else preserve(() => setExpanded(true));
    }
  };
  useImperativeHandle(ref, () => ({ reveal }));
  useLayoutEffect(() => {
    if (!expanded) {
      if (returningFocus.current) {
        returningFocus.current = false;
        const restore = inlineButtons.current?.querySelectorAll('button')[lastInlineAction.current] ?? opener.current;
        restore?.focus({ preventScroll: true });
      }
      return;
    }
    const requests = pending.current;
    pending.current = [];
    for (const afterReveal of requests) afterReveal();
    if (requests.length && inlineActions) {
      const handle = requestAnimationFrame(() =>
        editor.current?.closest('.inline-mail-reply')?.scrollIntoView?.({ block: 'nearest' }),
      );
      return () => cancelAnimationFrame(handle);
    }
  }, [expanded]);
  const collapse = (): void => {
    if (presentation.blockingError) return;
    returningFocus.current = true;
    preserve(() => setExpanded(false));
  };
  useLayoutEffect(() => {
    if (!layout || !expanded || inlineChat) return;
    const dismiss = () => collapse();
    layout.dismissReply = dismiss;
    return () => {
      if (layout.dismissReply === dismiss) layout.dismissReply = null;
    };
  });
  return (
    <section
      className={`reader-reply-tray${expanded ? ' reader-reply-tray--expanded' : ''}`}
      aria-label="Reply tray"
      onKeyDown={(event) => {
        if (
          inlineChat ||
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !expanded
        )
          return;
        if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"][data-state="open"]')) return;
        event.preventDefault();
        event.stopPropagation();
        collapse();
      }}
    >
      {notice}
      {!expanded && presentation.statusText && (
        <p className="reader-reply-tray__status" role="status">
          {presentation.statusText}
        </p>
      )}
      {!expanded && presentation.blockingError && (
        <p className="reader-reply-tray__status" role="alert">
          {presentation.blockingError}
        </p>
      )}
      <div className="reader-reply-tray__head" hidden={!expanded || inlineChat}>
        <span>{label}</span>
        <ComposerTip label="Collapse reply (Esc)">
          <IconButton variant="ghost" size="compact" label="Collapse reply" onClick={collapse}>
            <Icon name={inlineActions ? 'close' : 'expand_more'} size={18} />
          </IconButton>
        </ComposerTip>
      </div>
      <div
        className="reader-reply-tray__editor"
        id={id}
        ref={editor}
        hidden={!expanded}
        data-testid="reader-reply-editor"
      >
        {children}
      </div>
      {inlineActions && !expanded && (
        <div
          className="inline-mail-actions"
          ref={inlineButtons}
          onFocusCapture={(event) => {
            const buttons = [...event.currentTarget.querySelectorAll('button')];
            if (event.target instanceof HTMLButtonElement)
              lastInlineAction.current = Math.max(0, buttons.indexOf(event.target));
          }}
        >
          {inlineActions}
        </div>
      )}
      <Button
        ref={opener}
        variant="secondary"
        className={`reader-reply-tray__opener${canSend ? ' reader-reply-tray__opener--ready' : ''}`}
        aria-label={presentation.hasDraft ? `Continue reply. ${label}` : label}
        data-testid="reader-reply-opener"
        aria-controls={id}
        aria-expanded={expanded}
        hidden={expanded || !!inlineActions}
        onClick={() => reveal()}
      >
        <Icon name="reply" size={18} />
        <span className="reader-reply-tray__opener-label">
          {presentation.hasDraft ? 'Continue reply' : shortReplyLabel(label, person)}
        </span>
        <Icon name="expand_less" size={18} />
      </Button>
    </section>
  );
});
