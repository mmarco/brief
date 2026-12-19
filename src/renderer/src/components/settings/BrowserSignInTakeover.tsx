import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BROWSER_PROVIDER_NAMES,
  type BrowserProvider,
  type BrowserSignInProgress,
} from '../../../../shared/web/browserSession';
import { BrowserSignInTakeoverContext, type BrowserSignInIntent } from '../../lib/browserSignInTakeoverContext';
import { brief } from '../../lib/brief';
import { useBrowserSignInProgressList } from '../../lib/useBrowserSignInProgress';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { Icon } from '../ui/Icon';
import './browser-sign-in-takeover.css';

interface TakeoverView {
  phase: 'opening' | 'open' | 'checking';
  provider: BrowserProvider | undefined;
  multipleAccounts?: boolean;
  cancelling?: boolean;
}

const headings = {
  opening: 'Browser is loading…',
  open: 'Finish signing in',
  checking: 'Checking your sign-in…',
};

function instructions({ phase, provider, multipleAccounts }: TakeoverView): string {
  if (phase === 'checking') return 'Brief is checking which account signed in.';
  const signIn = multipleAccounts
    ? 'Sign in to the accounts you want to repair in Chrome.'
    : provider === 'whatsapp'
      ? 'Scan the QR code in Chrome with WhatsApp on your phone.'
      : provider === 'apple'
        ? 'Sign in to your Apple Account in Chrome.'
        : provider
          ? `Sign in to ${BROWSER_PROVIDER_NAMES[provider]} in Chrome.`
          : 'Sign in to your account in Chrome.';
  return `${signIn} Then close the Chrome window to return to Brief.`;
}

export function BrowserSignInTakeover({
  view,
  onCancel,
  onRestoreFocus,
}: {
  view: TakeoverView | null;
  onCancel(): void;
  onRestoreFocus?(): void;
}): JSX.Element {
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (view?.phase === 'checking' || view?.cancelling) title.current?.focus();
  }, [view?.phase, view?.cancelling]);
  return (
    <Dialog open={Boolean(view)}>
      {view && (
        <DialogContent
          className="brief-sign-in-takeover"
          data-testid="browser-sign-in-takeover"
          aria-modal="true"
          showClose={false}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            title.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!onRestoreFocus) return;
            event.preventDefault();
            onRestoreFocus();
          }}
        >
          <section className="brief-sign-in-takeover__body">
            {view.phase === 'open' ? (
              <Icon name="open_in_browser" size={24} />
            ) : (
              <span aria-hidden="true" className="brief-sign-in-takeover__spinner" />
            )}
            <div role="status" aria-atomic="true">
              <DialogTitle
                ref={title}
                tabIndex={-1}
                className="brief-sign-in-takeover__title"
                data-testid="browser-sign-in-heading"
              >
                {headings[view.phase]}
              </DialogTitle>
              <DialogDescription className="brief-sign-in-takeover__description">
                {instructions(view)}
              </DialogDescription>
            </div>
            {view.phase !== 'checking' && (
              <footer className="brief-sign-in-takeover__actions">
                <Button variant="secondary" disabled={view.cancelling} onClick={onCancel}>
                  Cancel
                </Button>
              </footer>
            )}
          </section>
        </DialogContent>
      )}
    </Dialog>
  );
}

interface PendingSignIn {
  intent: BrowserSignInIntent;
  requestId: string;
}

type ActiveSignIn = BrowserSignInProgress & { phase: TakeoverView['phase'] };

function isActive(progress: BrowserSignInProgress): progress is ActiveSignIn {
  return progress.phase !== 'done' && progress.mode !== 'choose';
}

function useSignInSession(rememberFocus: () => void) {
  const snapshot = useRef<readonly BrowserSignInProgress[]>([]);
  const settled = useRef(new Set<string>());
  const pendingRef = useRef<PendingSignIn | null>(null);
  const [pending, setPending] = useState<PendingSignIn | null>(null);
  const current = useCallback(
    (list: readonly BrowserSignInProgress[]) =>
      list.filter((entry): entry is ActiveSignIn => isActive(entry) && !settled.current.has(entry.requestId ?? '')),
    [],
  );
  const isBlocked = useCallback(() => pendingRef.current !== null || current(snapshot.current).length > 0, [current]);
  const receive = useCallback(
    (next: readonly BrowserSignInProgress[]) => {
      const active = current(next);
      if (active.length > 0 && !isBlocked()) rememberFocus();
      snapshot.current = next;
      for (const requestId of settled.current) {
        if (!next.some((entry) => entry.requestId === requestId && isActive(entry))) settled.current.delete(requestId);
      }
    },
    [current, isBlocked, rememberFocus],
  );
  const progress = useBrowserSignInProgressList({ onProgress: receive });
  const list = current(progress);
  const active = pending ? list.find((entry) => entry.requestId === pending.requestId) : list[0];
  const finishing =
    pending && progress.some((entry) => entry.requestId === pending.requestId && entry.phase === 'done');

  const run = useCallback(
    async <T,>(intent: BrowserSignInIntent, work: (requestId: string) => Promise<T>) => {
      if (isBlocked()) return;
      rememberFocus();
      const request = { intent, requestId: crypto.randomUUID() };
      pendingRef.current = request;
      setPending(request);
      try {
        return await work(request.requestId);
      } finally {
        // The effect has settled even if the renderer missed its final progress event.
        if (snapshot.current.some((entry) => entry.requestId === request.requestId && isActive(entry))) {
          settled.current.add(request.requestId);
        }
        pendingRef.current = null;
        setPending(null);
      }
    },
    [isBlocked, rememberFocus],
  );

  const context = useMemo(() => ({ isBlocked, run }), [isBlocked, run]);
  return { active, pending, finishing, context };
}

interface SignInCancellation {
  target: PendingSignIn | number;
  sent: boolean;
}

function useSignInCancel(active: ActiveSignIn | undefined, pending: PendingSignIn | null) {
  const [cancel, setCancel] = useState<SignInCancellation | null>(null);
  const target = pending ?? active?.attemptId;
  const cancelling = cancel !== null && cancel.target === target;

  useLayoutEffect(() => {
    if (!cancel) return;
    if (!cancelling) {
      setCancel(null);
      return;
    }
    if (!active || active.phase === 'checking' || active.attemptId === undefined || cancel.sent) return;
    cancel.sent = true;
    const retry = () => setCancel((current) => (current === cancel ? null : current));
    void brief()
      .browserSignInCancel(active.attemptId)
      .then((accepted) => {
        if (!accepted) retry();
      }, retry);
  }, [active, cancel, cancelling]);

  return {
    cancelling,
    requestCancel: () => {
      if (!cancelling && target !== undefined && active?.phase !== 'checking') {
        setCancel({ target, sent: false });
      }
    },
  };
}

function useSignInInputBoundary(isBlocked: () => boolean): void {
  useLayoutEffect(() => {
    // Capture before shell shortcuts. Radix owns focus traversal inside the dialog.
    const blockShortcut = (event: KeyboardEvent) => {
      if (!isBlocked()) return;
      const modified = event.altKey || event.ctrlKey || event.metaKey;
      const inDialog = event.target instanceof Element && event.target.closest('.brief-sign-in-takeover');
      const activation = event.key === 'Enter' || event.key === ' ';
      if (!modified && (event.key === 'Tab' || (inDialog && activation))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const blockMouseHistory = (event: MouseEvent) => {
      if (!isBlocked() || (event.button !== 3 && event.button !== 4)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', blockShortcut, true);
    window.addEventListener('auxclick', blockMouseHistory, true);
    return () => {
      window.removeEventListener('keydown', blockShortcut, true);
      window.removeEventListener('auxclick', blockMouseHistory, true);
    };
  }, [isBlocked]);
}

interface SignInFocusOrigin {
  trigger: HTMLElement;
  region: HTMLElement | null;
}

function focusSignInOrigin(shell: HTMLDivElement | null, origin: SignInFocusOrigin | null): void {
  const heading = 'h1, h2, h3, [role="heading"]';
  const targets = [
    origin?.trigger,
    origin?.region?.querySelector<HTMLElement>('[role="status"]'),
    origin?.region?.querySelector<HTMLElement>(heading),
    ...Array.from(shell?.querySelectorAll<HTMLElement>(heading) ?? []),
    shell?.querySelector<HTMLElement>('main, [role="main"]'),
  ];
  for (const target of targets) {
    if (!target?.isConnected) continue;
    const temporaryTabIndex = !target.hasAttribute('tabindex') && target.tabIndex < 0;
    if (temporaryTabIndex) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (document.activeElement === target) {
      if (temporaryTabIndex) target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
      return;
    }
    if (temporaryTabIndex) target.removeAttribute('tabindex');
  }
}

export function BrowserSignInTakeoverScope({ children }: { children: ReactNode }): JSX.Element {
  const shell = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<SignInFocusOrigin | null>(null);
  const rememberFocus = useCallback(() => {
    const trigger = document.activeElement;
    returnFocus.current =
      trigger instanceof HTMLElement && trigger !== document.body
        ? { trigger, region: trigger.closest('section, main, [role="main"]') }
        : null;
  }, []);
  const { active, pending, finishing, context } = useSignInSession(rememberFocus);
  const { cancelling, requestCancel } = useSignInCancel(active, pending);
  useSignInInputBoundary(context.isBlocked);
  const intent = pending?.intent;
  const accountCount = active?.repairAccountCount ?? (intent?.mode === 'repair' ? intent.accountCount : 1);
  const open = Boolean(active || pending);
  const view = open
    ? ({
        phase: active?.phase ?? (finishing ? 'checking' : 'opening'),
        provider: active?.provider ?? intent?.provider,
        multipleAccounts: accountCount > 1,
        cancelling,
      } as const)
    : null;

  return (
    <BrowserSignInTakeoverContext.Provider value={context}>
      <div ref={shell} className="brief-sign-in-shell" {...(open ? { inert: '' } : {})}>
        {children}
      </div>
      <BrowserSignInTakeover
        view={view}
        onCancel={requestCancel}
        onRestoreFocus={() => {
          if (context.isBlocked()) return;
          focusSignInOrigin(shell.current, returnFocus.current);
          returnFocus.current = null;
        }}
      />
    </BrowserSignInTakeoverContext.Provider>
  );
}
