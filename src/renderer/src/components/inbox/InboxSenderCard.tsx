/**
 * The sender card's content (compact-inbox-density-and-controls D4; inbox-attention "The user can change the sender's
 * attention in the sender card"). The header names the source and what the row does not already name: the account,
 * channel or conversation, and on Drafts & Sent and Starred the place. For exactly one resolved Contact the body shows
 * "Show messages from <name>…", the existing AttentionSetting at full width (its pending guard, alert and Reset), the
 * priorities that the row's message matches (add-inbox-priorities, when there are any), then the What do these do?
 * disclosure. A shared, absent or ambiguous sender gets the header, and the matching priorities if any. The card shows no
 * reason, no provenance line and no group label. The page reads the Contact and saves; the card draws what it is given.
 */
import { useId, useState } from 'react';
import {
  ATTENTION_LABELS,
  ATTENTION_LEVELS,
  levelOfAttention,
  type AttentionLevel,
  type ContactAttention,
  type RecordAttentionPriority,
} from '../../../../shared/web/attention';
import type { InspectionSource } from '../../../../shared/web/sourceInspection';
import { AttentionSetting } from '../attention/AttentionSetting';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { LevelMark } from '../LevelMark';
import { InlineAction } from '../ui/button';
import { Icon } from '../ui/Icon';
import { SourceLogo } from '../ui/SourceLogo';

/** What each choice does to this sender's messages (the What do these do? lines). */
export function senderHelpLine(level: AttentionLevel, name: string): string {
  switch (level) {
    case 'always':
      return `Every message from ${name} waits in Needs your attention until you reply or mark it done.`;
    case 'priorities':
      return 'A message waits only when another rule is on Always, for example Direct messages, or when it matches one of your active priorities. Other messages go to For your information.';
    case 'never':
      return `Messages from ${name} go to Muted by rule. You can still read them there.`;
  }
}

export function InboxSenderCard({
  source,
  place,
  contact,
  contactName,
  contactError = null,
  priorities,
  onSave,
  onReset,
}: {
  source: InspectionSource;
  /** "Work", "EF Tours Tech · #tds-traveling-band", "Saved in Brief": what the row does not already name. */
  place: string | null;
  /** The one resolved Contact with an editable setting; null shows the header only. */
  contact: ContactAttention | null;
  contactName: string | null;
  /** Why the one Contact's setting could not be read. */
  contactError?: string | null | undefined;
  /** The priorities that the row's message matches, in group order; empty or absent with no match or matching off. */
  priorities?: readonly RecordAttentionPriority[] | undefined;
  onSave(level: AttentionLevel): Promise<unknown>;
  onReset(): Promise<unknown>;
}): JSX.Element {
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const name = contactName ?? 'this sender';
  // inbox-priorities "The sender card lists the matching priorities": plain lines with no control; nothing with no match.
  const matches = priorities?.length ? (
    <ul
      className="inbox-sender-card__priorities"
      aria-label="Matching priorities"
      data-testid="inbox-sender-card-priorities"
    >
      {priorities.map((priority) => (
        <li key={priority.id}>
          {priority.today ? (
            <>
              <strong className="inbox-sender-card__priority-today">Today:</strong>{' '}
            </>
          ) : null}
          {priority.text}
        </li>
      ))}
    </ul>
  ) : null;
  return (
    <div className="inbox-sender-card" data-testid="inbox-sender-card">
      <p className="inbox-sender-card__head" data-testid="inbox-sender-card-head">
        <SourceLogo source={source} size={14} />
        <span className="inbox-sender-card__place">
          {[CONTENT_SOURCE_LABELS[source], place].filter(Boolean).join(' · ')}
        </span>
      </p>
      {contact ? (
        <div className="inbox-sender-card__body" data-testid="inbox-sender-card-body">
          <p className="inbox-sender-card__title">{`Show messages from ${name}…`}</p>
          <div className="inbox-sender-card__setting">
            <AttentionSetting
              label={`Show messages from ${name}`}
              value={contact.level}
              explicit={contact.explicit}
              onSave={onSave}
              onReset={onReset}
              fullWidth
            />
          </div>
          {matches}
          <div className="inbox-sender-card__help-line">
            <InlineAction
              size="small"
              className="inbox-sender-card__help-toggle"
              aria-expanded={helpOpen}
              aria-controls={helpOpen ? helpId : undefined}
              data-testid="inbox-sender-card-help-toggle"
              onClick={() => setHelpOpen(!helpOpen)}
            >
              <Icon name="help" size={16} />
              <span className="inbox-sender-card__help-toggle-text">What do these do?</span>
              <Icon name={helpOpen ? 'expand_less' : 'expand_more'} size={16} />
            </InlineAction>
          </div>
          {helpOpen ? (
            <ul className="inbox-sender-card__help" id={helpId} data-testid="inbox-sender-card-help">
              {ATTENTION_LEVELS.map((level) => (
                <li key={level}>
                  <LevelMark level={levelOfAttention(level)} />
                  <strong className="inbox-sender-card__help-name">{ATTENTION_LABELS[level]}</strong>
                  <span className="inbox-sender-card__help-text">{senderHelpLine(level, name)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : contactError ? (
        <div className="inbox-sender-card__body" data-testid="inbox-sender-card-body">
          <p role="alert" className="brief-cm-error">
            The attention setting is unavailable: {contactError}
          </p>
          {matches}
        </div>
      ) : matches ? (
        <div className="inbox-sender-card__body" data-testid="inbox-sender-card-body">
          {matches}
        </div>
      ) : null}
    </div>
  );
}
