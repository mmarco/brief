import { useContext } from 'react';
import { createPortal } from 'react-dom';
import { Button, InlineAction } from '../ui/button';
import { brief } from '../../lib/brief';
import { showToast } from '../../lib/openInSource';
import { ReaderSourceLinkContext, ReaderSourceLinkOwnerContext } from '../inbox/readerMailHeader';
/**
 * Building blocks every source's detail view composes. They hold no source
 * rules: which facts, roles, states and actions a detail shows is decided by
 * that source's own view (MailDetail, MessageDetail, AppleNotesDetailView).
 */
import { DrilldownLink as Link } from '../NavigationLink.js';
import { contextLabel } from '../content/RowBadges.js';
import { contactName, type InspectionSource, type PartyContact } from '../../../../shared/web/sourceInspection';
import type { SharedIdentity } from '../../../../shared/web/contactManagement';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { formatRecordDate } from '../../lib/listDate.js';
import { useReaderPresentation } from './readerPresentation';
import { Icon } from '../ui/Icon.js';
import { ContactProfileHover, type UnresolvedIdentity } from '../ContactProfileHover.js';

/** `fetch`: the user chose Download or Recover media on this attachment. */
export type AttachmentAction = 'retry' | 'cancel' | 'reveal' | 'fetch' | 'save-copy';
export type OnAttachment = (id: string, action: AttachmentAction) => void;

/**
 * Source, account, context and the source's own facts, then the title and
 * date. Embedded beside a list, the pane's source bar already names the
 * source, account and date: the header keeps the context and facts and sets
 * the subject in the Title role.
 */
export function DetailHeader({
  source,
  accountLabel,
  context,
  facts = [],
  title,
  timestamp,
  allDay,
}: {
  source: InspectionSource;
  accountLabel: string | null;
  context: string;
  facts?: Array<string | null>;
  title: string;
  timestamp: number | null;
  /** An all-day calendar occurrence: `timestamp` is its date key, shown as the date alone. */
  allDay?: boolean | undefined;
}): JSX.Element {
  const presentation = useReaderPresentation();
  if (presentation === 'embedded') {
    const line = facts.filter(Boolean).join(' · ');
    if (!line) return <></>;
    return (
      <header className="content-detail__header content-detail__header--embedded">
        {line ? <p className="muted">{line}</p> : null}
      </header>
    );
  }
  return (
    <header className="content-detail__header">
      <h1>{title}</h1>
      <p className="muted">
        {[CONTENT_SOURCE_LABELS[source], accountLabel, contextLabel(context), ...facts].filter(Boolean).join(' · ')}
      </p>
      <p>{timestamp === null ? 'Date not recorded' : formatRecordDate(timestamp, allDay === true)}</p>
    </header>
  );
}

/**
 * One party as a reader shows it (canonical-contact-display). `text` is what
 * the source recorded (a name and address, a number, a handle); when a Contact
 * holds the party's identity, the party opens it, and a verified Contact's name
 * (contactName) replaces that text, the recorded text staying a hover hint. An
 * unverified name keeps the recorded text, address and all, in view, so a
 * sender cannot pose as someone the user knows. The user reads as "Me",
 * with their own address or handle as the `hint`.
 */
export interface PartyValue {
  text: string;
  contact?: PartyContact | null | undefined;
  shared?: SharedIdentity | null | undefined;
  /** Shown on hover instead of beside the text: the user's own address or handle. */
  hint?: string | null | undefined;
  /** Facts after the person: a response, a role, a room. */
  note?: string | null | undefined;
  /** The recorded identity to preview when no Contact holds it (messaging-polish D1). */
  unresolved?: UnresolvedIdentity | undefined;
}
export type PartyRow = [term: string, value: string | PartyValue];

const partyValue = (value: string | PartyValue): PartyValue => (typeof value === 'string' ? { text: value } : value);

/** What a party reads as: its Contact's name when it has one, else the recorded text, then its notes. */
export function partyText(value: string | PartyValue): string {
  const v = partyValue(value);
  const who = contactName(v.contact) ?? v.text;
  return v.note ? `${who} · ${v.note}` : who;
}

/** A person by their Contact, opening it; anyone else by the text the source recorded, with its hint on hover. */
export function PartyName({
  text,
  contact,
  shared,
  hint,
  unresolved,
  preserveText = false,
}: {
  text: string;
  contact?: PartyContact | null | undefined;
  shared?: SharedIdentity | null | undefined;
  hint?: string | null | undefined;
  /** The recorded identity to preview when no Contact holds it. */
  unresolved?: UnresolvedIdentity | undefined;
  preserveText?: boolean | undefined;
}): JSX.Element {
  if (shared?.holders.length)
    return (
      <ContactProfileHover
        contacts={shared.holders.map((holder) => ({ id: holder.id, displayName: holder.name }))}
        identity={text}
      >
        {text}
      </ContactProfileHover>
    );
  if (!contact) {
    const plain = hint ? <span title={hint}>{text}</span> : <>{text}</>;
    return unresolved ? (
      <ContactProfileHover contacts={[]} unresolved={unresolved}>
        {plain}
      </ContactProfileHover>
    ) : (
      plain
    );
  }
  const verifiedName = contactName(contact);
  const name = preserveText ? text : (verifiedName ?? text);
  // An unnamed or unverified Contact still opens, but its recorded text never outweighs a named person.
  return (
    <ContactProfileHover
      contacts={[{ id: contact.id, displayName: contact.name ?? name }]}
      identity={text}
      interactiveChild
    >
      <Link
        className={`content-inspector__person${verifiedName ? '' : ' content-inspector__person--unnamed'}`}
        to={`/contact/${encodeURIComponent(contact.id)}`}
        title={name === text ? undefined : text}
      >
        {name}
      </Link>
    </ContactProfileHover>
  );
}

/** One party: the person, then its notes. */
export function Party({ value }: { value: string | PartyValue }): JSX.Element {
  const v = partyValue(value);
  return (
    <>
      <PartyName text={v.text} contact={v.contact} shared={v.shared} hint={v.hint} unresolved={v.unresolved} />
      {v.note ? ` · ${v.note}` : null}
    </>
  );
}

/** Labeled parties (From, To, Participant…), in the order the source records them. */
export function Parties({ rows }: { rows: PartyRow[] }): JSX.Element | null {
  if (!rows.length) return null;
  return (
    <dl className="content-inspector__participants">
      {rows.map(([term, value], i) => (
        <div key={i}>
          <dt>{term}</dt>
          <dd>
            <Party value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A detail's "Open in …" control. In the shared reader frame it is an underlined link at the end of the frame's first
 * line (unify-inbox-reader-headers D1); `children` is the control the detail shows below its body anywhere else.
 */
export function ReaderSourceLink({
  label,
  onOpen,
  testId,
  children,
}: {
  label: string;
  onOpen: () => void;
  testId?: string | undefined;
  children: JSX.Element;
}): JSX.Element {
  const slot = useContext(ReaderSourceLinkContext);
  const owner = useContext(ReaderSourceLinkOwnerContext);
  if (!slot || !owner) return children;
  return createPortal(
    <InlineAction size="small" className="reader-source-link" data-testid={testId} onClick={onOpen}>
      {label}
    </InlineAction>,
    slot,
  );
}

export function OpenInSource({
  uri,
  source,
  onOpen,
}: {
  uri: string | null;
  source: InspectionSource;
  onOpen: (uri: string) => void;
}): JSX.Element | null {
  if (!uri) return null;
  const name = CONTENT_SOURCE_LABELS[source];
  const label = `Open in ${name}`;
  // From the header a failed open shows the existing toast and leaves the reader as it is (inbox-conversations "Open
  // fails"). The detail's own `onOpen` would replace the reader with the inspection error.
  const openFromHeader = (): void =>
    void brief()
      .openExternal(uri)
      .catch(() => showToast({ message: `Could not open ${name}.` }));
  return (
    <ReaderSourceLink label={label} onOpen={openFromHeader}>
      {/* Secondary, not the region's Primary (docs/DESIGN.md "Buttons"): it leaves Brief for the source. */}
      <Button
        variant="secondary"
        size="compact"
        type="button"
        className="content-detail__open"
        onClick={() => onOpen(uri)}
      >
        {label}
        <Icon name="open_in_new" size={16} />
      </Button>
    </ReaderSourceLink>
  );
}

/** Type, stored or declared size, and state of one attachment. */
export function AttachmentSummary({
  mimeType,
  size,
  bytes,
  state,
}: {
  mimeType: string;
  size: number | null;
  bytes: number | null;
  state: string;
}): JSX.Element {
  const amount =
    bytes !== null
      ? `${bytes.toLocaleString()} bytes stored`
      : size === null
        ? 'Size not recorded'
        : `${size.toLocaleString()} bytes`;
  return (
    <span>
      {mimeType} · {amount} · {state}
    </span>
  );
}

/** Safe stored identifiers and source fields, out of the main reading flow. */
export function ImportDetails({ fields }: { fields: Array<{ label: string; value: string }> }): JSX.Element {
  return (
    <details className="content-inspector__metadata">
      <summary>Import details</summary>
      <dl>
        {fields.map((f, i) => (
          <div key={i}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
