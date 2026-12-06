/**
 * Linking a WhatsApp account (add-whatsapp-source): the unofficial-client
 * notice first, then the code main relays (a module matrix, drawn here as SVG
 * elements, never markup from a string), swapped each time WhatsApp rotates
 * it, then the linked number or a specific reason. Cancel stops the pairing.
 */
import { Button } from '../ui/button.js';
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import {
  WHATSAPP_PAIR_MESSAGES,
  WHATSAPP_SCAN_STEPS,
  WHATSAPP_UNOFFICIAL_NOTICE,
  type WhatsappPairingEvent,
} from '../../../../shared/web/whatsappPairing.js';

const QUIET = 4;
/** One path for every dark module: small, and safe (numbers only). */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  let d = '';
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
    }),
  );
  return d;
}

export function QrCode({ modules, label }: { modules: boolean[][]; label: string }): JSX.Element {
  const size = modules.length + QUIET * 2;
  return (
    <svg
      className="whatsapp-pair__qr"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      width={240}
      height={240}
      shapeRendering="crispEdges"
      data-testid="whatsapp-qr"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={qrPath(modules)} fill="#000" />
    </svg>
  );
}

type View =
  | { state: 'starting' }
  | { state: 'code'; modules: boolean[][]; rotation: number }
  | { state: 'connected' }
  | { state: 'linked'; number: string }
  | { state: 'failed'; message: string };

export function WhatsappPairDialog({
  relink,
  onCancel,
  onClose,
}: {
  /** Link again: the number the phone must be on. */
  relink?: string | undefined;
  onCancel: () => void;
  onClose: () => void;
}): JSX.Element {
  const [view, setView] = useState<View>({ state: 'starting' });
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(
    () =>
      brief().onWhatsappPairing?.((event: WhatsappPairingEvent) => {
        setView((prev) => {
          switch (event.state) {
            case 'starting':
              return { state: 'starting' };
            case 'code':
              return { state: 'code', modules: event.modules, rotation: prev.state === 'code' ? prev.rotation + 1 : 1 };
            case 'connected':
              return { state: 'connected' };
            case 'linked':
              return { state: 'linked', number: event.number };
            case 'failed':
              return {
                state: 'failed',
                message:
                  event.error === 'account-mismatch' && event.expectedNumber
                    ? `${WHATSAPP_PAIR_MESSAGES['account-mismatch']} (${event.expectedNumber})`
                    : WHATSAPP_PAIR_MESSAGES[event.error],
              };
            case 'cancelled':
              return prev;
          }
        });
      }),
    [],
  );
  const done = view.state === 'connected' || view.state === 'linked' || view.state === 'failed';
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') (done ? onClose : onCancel)();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [done, onCancel, onClose]);
  return (
    <div className="explainer-modal__backdrop" role="presentation" data-testid="whatsapp-pair-backdrop">
      <div
        className="explainer-modal whatsapp-pair"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whatsapp-pair-title"
        data-testid="whatsapp-pair-dialog"
      >
        <h2 id="whatsapp-pair-title" className="explainer-modal__title">
          {relink ? `Link WhatsApp again for ${relink}` : 'Add WhatsApp account'}
        </h2>
        <p className="explainer-modal__body" data-testid="whatsapp-unofficial-notice">
          {WHATSAPP_UNOFFICIAL_NOTICE}
        </p>
        {view.state === 'starting' ? (
          <p className="explainer-modal__body" role="status">
            Preparing a code…
          </p>
        ) : null}
        {view.state === 'code' ? (
          <>
            <p className="explainer-modal__body">{WHATSAPP_SCAN_STEPS}</p>
            <div className="whatsapp-pair__code" aria-live="polite">
              <QrCode modules={view.modules} label="WhatsApp linking code" />
              {view.rotation > 1 ? (
                <p className="muted" data-testid="whatsapp-qr-rotated">
                  WhatsApp refreshed the code; scan this one.
                </p>
              ) : null}
            </div>
          </>
        ) : null}
        {view.state === 'connected' ? (
          <p className="explainer-modal__body" role="status" data-testid="whatsapp-connected">
            Linked on your phone. WhatsApp is sending your chat history to Brief; this can take a few minutes. You can
            close this and keep using Brief.
          </p>
        ) : null}
        {view.state === 'linked' ? (
          <p className="explainer-modal__body" role="status" data-testid="whatsapp-linked">
            Linked {view.number}. Brief is importing your chats; older history and media continue in the background.
          </p>
        ) : null}
        {view.state === 'failed' ? (
          <p className="explainer-modal__body" role="alert" data-testid="whatsapp-pair-error">
            {view.message}
          </p>
        ) : null}
        <div className="explainer-modal__actions">
          {done ? (
            <Button
              type="button"
              ref={cancelRef}
              variant="default"
              className="explainer-modal__primary"
              onClick={onClose}
              data-testid="whatsapp-pair-close"
            >
              Close
            </Button>
          ) : (
            <Button
              type="button"
              ref={cancelRef}
              variant="secondary"
              className="explainer-modal__secondary"
              onClick={onCancel}
              data-testid="whatsapp-pair-cancel"
            >
              Cancel
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
