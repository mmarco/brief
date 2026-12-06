/**
 * Pre-prompt explainer modal — shown before the OS permission prompt
 * fires so users understand what we're about to ask for and why.
 *
 * macOS UX research consistently shows that an in-app explainer dropping
 * deny-rate by 10-30%. CLAUDE.md: "we tell the user what we're about to
 * ask for and why."
 *
 * One component, two copy variants (apple-contacts | apple-notes).
 * Notes is the harder ask because it requires Full Disk Access — there's
 * no programmatic prompt; the user has to grant it in System Settings.
 * The button text reflects that asymmetry.
 */

import { Button } from './ui/button.js';
import { useEffect, useRef } from 'react';

export type ExplainerConnectorId = 'apple-contacts' | 'apple-notes' | 'apple-calendar';

interface CopyBlock {
  title: string;
  paragraphs: string[];
  primary: string;
}

const COPY: Record<ExplainerConnectorId, CopyBlock> = {
  'apple-contacts': {
    title: 'Connect macOS Contacts',
    paragraphs: [
      'Brief imports Apple cards as a separate local source. They appear under Apple cards and contribute to consolidated Contacts, Search and Ask.',
      'We only read your contacts. We never modify or delete anything.',
      'Everything stays on your Mac.',
      'macOS will ask you to approve Contacts access next.',
    ],
    primary: 'Continue',
  },
  'apple-notes': {
    title: 'Connect Apple Notes',
    paragraphs: [
      'Brief reads one file (NoteStore.sqlite) to surface your notes alongside email and messages.',
      'We only read your notes. We never modify or delete anything.',
      'Everything stays on your Mac.',
      'macOS does not have a Notes-specific permission, so it requires Full Disk Access. We will open System Settings — turn Brief on, then come back here and click Connect.',
    ],
    primary: 'Open System Settings',
  },
  'apple-calendar': {
    title: 'Connect Apple Calendar',
    paragraphs: [
      'Brief reads your calendar events so contact pages, Content and Ask can show what is coming up.',
      'We only read events. We never create, change, or delete anything.',
      'Everything stays on your Mac.',
      'macOS will ask you to approve Calendars access next.',
    ],
    primary: 'Continue',
  },
};

interface ExplainerModalProps {
  connectorId: ExplainerConnectorId;
  onContinue: () => void;
  onCancel: () => void;
}

export function ExplainerModal({ connectorId, onContinue, onCancel }: ExplainerModalProps): JSX.Element {
  const copy = COPY[connectorId];
  const primaryRef = useRef<HTMLButtonElement>(null);

  // Focus the primary button on open + Esc to cancel. Standard modal a11y;
  // anything more (focus-trap) is over-engineering for a 2-button dialog.
  useEffect(() => {
    primaryRef.current?.focus();
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') onCancel();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="explainer-modal__backdrop" role="presentation" onClick={onCancel} data-testid="explainer-backdrop">
      <div
        className="explainer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="explainer-title"
        onClick={(e) => e.stopPropagation()}
        data-testid={`explainer-${connectorId}`}
      >
        <h2 id="explainer-title" className="explainer-modal__title">
          {copy.title}
        </h2>
        {copy.paragraphs.map((p, i) => (
          <p key={i} className="explainer-modal__body">
            {p}
          </p>
        ))}
        <div className="explainer-modal__actions">
          <Button type="button" onClick={onCancel} variant="secondary" className="explainer-modal__secondary">
            Cancel
          </Button>
          <Button
            type="button"
            ref={primaryRef}
            onClick={onContinue}
            variant="default"
            className="explainer-modal__primary"
          >
            {copy.primary}
          </Button>
        </div>
      </div>
    </div>
  );
}

// Re-exported for tests that want to assert the exact strings.
export { COPY as EXPLAINER_COPY };
