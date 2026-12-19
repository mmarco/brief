/**
 * The original view of a mail body (native-email-rendering D1, D6, D7): the stored HTML as its sender designed it,
 * prepared by main and shown in a script-free `srcdoc` frame. The frame's sandbox has `allow-same-origin` only, so the
 * email cannot run code, and this component can read its document to size it and to catch link activation. Images
 * load from main's `brief-email-image:` slots; the frame's own CSP refuses everything else.
 *
 * The frame grows to the email's height, so the reader scrolls as one page; only a wider-than-pane email scrolls
 * sideways, inside the frame. The email shows on its own light surface in both themes, with its own colors.
 * Leaving the reader releases the email's image grant, which cancels downloads no other reader needs.
 *
 * While main prepares the document, a quiet placeholder holds the place (never a flash of the Markdown body). When main
 * returns none (a body the original view does not show), `fallback` shows: the Markdown body the reader showed before.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '../ui/dialog';
import { HttpLinkReview, httpsAlternative } from '../markdown/MarkdownViewer';
import { brief } from '../../lib/brief.js';
import { TOAST_EVENT, type ToastDetail } from '../../lib/openInSource.js';
import { EMAIL_IMAGE_SLOT_ATTRIBUTE, type EmailOriginal } from '../../../../shared/web/types.js';

const OPENABLE = /^(?:https|mailto):/i;

async function openEmailLink(href: string): Promise<void> {
  try {
    await brief().openExternal(href);
  } catch {
    const detail: ToastDetail = { message: `Could not open ${href}` };
    window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail }));
  }
}

type State = { kind: 'loading' } | { kind: 'shown'; original: EmailOriginal } | { kind: 'none' };

export function EmailOriginalView({
  recordId,
  fallback,
  notice,
  onInlineAttachments,
}: {
  recordId: string;
  /** What shows when main prepares no original view: the reader's Markdown body. */
  fallback: ReactNode;
  /** A body-status notice shown above the email (a partial body). */
  notice?: ReactNode;
  /** Stored attachment IDs of the inline parts the email shows in place (D12). */
  onInlineAttachments?: ((ids: string[]) => void) | undefined;
}): JSX.Element {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [review, setReview] = useState<{ address: string; alternative: string } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const usedRef = useRef(onInlineAttachments);
  usedRef.current = onInlineAttachments;

  useEffect(() => {
    let current = true;
    let grant: string | null = null;
    setReview(null);
    setState({ kind: 'loading' });
    // Any failure, including an unavailable bridge, leaves the Markdown body in place.
    Promise.resolve()
      .then(() => brief().emailOriginal(recordId))
      .then(
        (original) => {
          if (!current) {
            if (original)
              void brief()
                .releaseEmailOriginal(original.grant)
                .catch(() => undefined);
            return;
          }
          grant = original?.grant ?? null;
          setState(original ? { kind: 'shown', original } : { kind: 'none' });
          usedRef.current?.(original?.inlineAttachmentIds ?? []);
        },
        () => {
          if (current) setState({ kind: 'none' });
        },
      );
    return () => {
      current = false;
      if (grant)
        void brief()
          .releaseEmailOriginal(grant)
          .catch(() => undefined);
    };
  }, [recordId]);

  useEffect(() => {
    const element = frame.current;
    if (!element || state.kind !== 'shown') return;
    return watchEmailFrame(element, setReview);
  }, [state]);

  if (state.kind === 'loading')
    return (
      <div className="email-original email-original--loading" aria-busy="true" data-testid="email-original-loading" />
    );
  if (state.kind === 'none') return <>{fallback}</>;
  return (
    <>
      {notice}
      {review && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setReview(null);
          }}
        >
          <HttpLinkReview {...review} />
        </Dialog>
      )}
      <div className="email-original" data-testid="email-original">
        <iframe
          ref={frame}
          className="email-original__frame"
          title="Email"
          name={state.original.frameName}
          sandbox="allow-same-origin"
          srcDoc={state.original.html}
        />
      </div>
    </>
  );
}

function fitEmailFrame(element: HTMLIFrameElement) {
  // Request only the images the email displays: one with no box (display:none, or inside a hidden element) keeps
  // its slot until a resize shows it, such as a mobile-only copy in a narrow pane (D4).

  const doc = element.contentDocument;
  if (!doc) return;
  for (const img of doc.querySelectorAll<HTMLImageElement>(`img[${EMAIL_IMAGE_SLOT_ATTRIBUTE}]`)) {
    if (img.getClientRects().length === 0) continue;
    const slot = img.getAttribute(EMAIL_IMAGE_SLOT_ATTRIBUTE) ?? '';
    img.removeAttribute(EMAIL_IMAGE_SLOT_ATTRIBUTE);
    if (slot.startsWith('brief-email-image://')) img.setAttribute('src', slot);
  }

  const root = doc.documentElement;
  if (!root) return;
  // Measure without the previous viewport minimum. A wide table can also reserve a
  // horizontal scrollbar, which must fit below the last line of the message.
  element.style.height = '0px';
  element.style.height = `${root.scrollHeight}px`;
  const missing = root.scrollHeight - root.clientHeight;
  if (root.clientHeight && missing > 0) element.style.height = `${element.clientHeight + missing}px`;
}

function watchEmailFrame(
  element: HTMLIFrameElement,
  setReview: (review: { address: string; alternative: string }) => void,
) {
  const fit = () => fitEmailFrame(element);
  let observer: ResizeObserver | null = null;
  const click = (event: MouseEvent): void => {
    const target = event.target as Element | null;
    const link = target?.closest?.('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = (link.getAttribute('href') ?? '').trim();
    const alternative = httpsAlternative(href);
    if (alternative) setReview({ address: href, alternative });
    else if (OPENABLE.test(href)) void openEmailLink(href);
  };
  let attachedTo: Document | null = null;
  const detach = (): void => {
    observer?.disconnect();
    observer = null;
    attachedTo?.removeEventListener('click', click);
    attachedTo?.removeEventListener('auxclick', click);
    attachedTo?.removeEventListener('load', fit, true);
    attachedTo = null;
  };
  // Once per document: the frame's initial blank document can report complete before the email's commits.
  const attach = (): void => {
    const doc = element.contentDocument;
    if (!doc || doc === attachedTo) return;
    detach();
    attachedTo = doc;
    fit();
    doc.addEventListener('click', click);
    doc.addEventListener('auxclick', click);
    // Images change the height as they arrive; `load` does not bubble, so it is caught on the way down.
    doc.addEventListener('load', fit, true);
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(fit);
      observer.observe(doc.documentElement);
      if (doc.body) observer.observe(doc.body);
    }
  };
  element.addEventListener('load', attach);
  if (element.contentDocument?.readyState === 'complete') attach();
  return () => {
    element.removeEventListener('load', attach);
    detach();
  };
}
