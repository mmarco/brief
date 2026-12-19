/** The Inbox sender popover combines the displayed identity with any applicable attention controls. */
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
import type { ContactDetail } from '../../../../shared/web/types';
import { AttentionSetting } from '../attention/AttentionSetting';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { LevelMark } from '../LevelMark';
import { InlineAction } from '../ui/button';
import { Icon } from '../ui/Icon';
import { SourceLogo } from '../ui/SourceLogo';
import { ContactProfileLinks } from '../ContactProfileHover';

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
  contacts = [],
  identity,
  loadedProfile,
  contactError = null,
  priorities,
  onSave,
  onReset,
}: {
  source: InspectionSource;
  /** "Work", "EF Tours Tech · #tds-traveling-band", "Saved in Brief": what the row does not already name. */
  place: string | null;
  /** The one resolved Contact whose attention setting the user may edit. */
  contact: ContactAttention | null;
  contactName: string | null;
  /** Trusted Contacts of the sender identity shown by this row. */
  contacts?: readonly { id: string; displayName: string }[];
  identity?: string | undefined;
  /** Reuse the page's read when the editable sender and shown profile are the same Contact. */
  loadedProfile?: { detail: ContactDetail | null | undefined } | undefined;
  /** Why the one Contact's setting could not be read. */
  contactError?: string | null | undefined;
  /** The priorities that the row's message matches, in group order; empty or absent with no match or matching off. */
  priorities?: readonly RecordAttentionPriority[] | undefined;
  onSave(level: AttentionLevel): Promise<unknown>;
  onReset(): Promise<unknown>;
}): JSX.Element {
  const sourceLine = (
    <span className="inbox-sender-card__head" data-testid="inbox-sender-card-head">
      <SourceLogo source={source} size={14} />
      <span className="inbox-sender-card__place">
        {[CONTENT_SOURCE_LABELS[source], place].filter(Boolean).join(' · ')}
      </span>
    </span>
  );
  const name = contactName ?? 'this sender';
  return (
    <div className="inbox-sender-card" data-testid="inbox-sender-card">
      <div className="inbox-sender-card__identity">
        {contacts.length ? (
          <ContactProfileLinks
            sourceLine={sourceLine}
            contacts={contacts}
            identity={identity}
            loadedProfile={loadedProfile}
          />
        ) : contact && contactName ? (
          <strong>{contactName}</strong>
        ) : null}
        {!contacts.length && sourceLine}
      </div>
      {contact || contactError || priorities?.length ? (
        <div className="inbox-sender-card__body" data-testid="inbox-sender-card-body">
          {contact ? (
            <div className="inbox-sender-card__setting">
              <AttentionSetting
                heading="Attention rules"
                label={`Show messages from ${name}`}
                value={contact.level}
                explicit={contact.explicit}
                onSave={onSave}
                onReset={onReset}
                fullWidth
              />
            </div>
          ) : null}
          {contactError ? (
            <p role="alert" className="brief-cm-error">
              The attention setting is unavailable: {contactError}
            </p>
          ) : null}
          {priorities?.length ? <MatchedPriorities priorities={priorities} /> : null}
          {contact ? <SenderRuleHelp name={name} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function MatchedPriorities({ priorities }: { priorities: readonly RecordAttentionPriority[] }): JSX.Element {
  return (
    <div className="inbox-sender-card__matches">
      <span>{priorities.length === 1 ? 'Matched priority' : 'Matched priorities'}</span>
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
    </div>
  );
}

function SenderRuleHelp({ name }: { name: string }): JSX.Element {
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  return (
    <>
      <div className="inbox-sender-card__help-line">
        <InlineAction
          size="small"
          className="inbox-sender-card__help-toggle"
          aria-expanded={helpOpen}
          aria-controls={helpOpen ? helpId : undefined}
          data-testid="inbox-sender-card-help-toggle"
          onClick={() => setHelpOpen(!helpOpen)}
        >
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
    </>
  );
}
