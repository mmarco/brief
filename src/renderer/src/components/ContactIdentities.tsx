/**
 * Why this Contact is one person, and how to change it (canonical-contact-dedup).
 *
 * The identities are grouped by where they come from: one section per source
 * account, each housing the addresses, numbers, handles and cards of this
 * Contact seen there, with the items each takes part in. In an address book
 * the Contact's cards hold the identities they list. An identity seen in
 * several sources appears in each and says where else it is; its corrections
 * (a row's menu) act on it everywhere. Every identity still says which rule
 * attached it and to what, in the user's words, so a merge the system guessed
 * is legible — and each can be pulled back out. Nothing here decides anything:
 * the rules live in the database layer and each action re-reads the composition.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  ContactCardFieldLine,
  ContactComposition,
  ContactDecision,
  ContactDecisionVersion,
  ContactIdentityKey,
  ContactIdentityView,
} from '../../../shared/web/contactComposition.js';
import type { ContactSummary } from '../../../shared/web/types.js';
import { CONTENT_SOURCE_LABELS } from './content/sourceLabels.js';
import { SourceLogo } from './ui/SourceLogo.js';
import { Icon } from './ui/Icon.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './ui/dropdown-menu.js';
import { Button, IconButton } from './ui/button.js';
import { Segmented } from './ui/segmented.js';
import { MergeContactDialog } from './contacts/MergeContactDialog.js';

/** A source's name on an identity: the Content names, plus the two card sources. */
const SOURCE_NAMES: Record<string, string> = {
  ...CONTENT_SOURCE_LABELS,
  'apple-contacts': 'Apple Contacts',
  'google-contacts': 'Google Contacts',
};

const KIND_LABEL: Record<ContactIdentityView['kind'], string> = {
  email: 'Email',
  phone: 'Phone',
  handle: 'Handle',
  card: 'Contact card',
};

/** Address books lead: their cards are who the person is; the record sources follow. */
const ADDRESS_BOOKS = ['apple-contacts', 'google-contacts'];

/** One identity in one source section: the items it takes part in there and, under a card, the card's own label for it. */
export interface SourceRow {
  identity: ContactIdentityView;
  records: number;
  cardLabel: string | null;
}
/** One of this Contact's cards in a source section, holding the identities it lists. */
export interface SourceCard {
  recordId: string;
  name: string;
  identity: ContactIdentityView | null;
  rows: SourceRow[];
  details: ContactCardFieldLine[];
}
/** One source account and everything of this Contact seen there. */
export interface SourceSection {
  key: string;
  source: string | null;
  accountId: string | null;
  account: string | null;
  cards: SourceCard[];
  rows: SourceRow[];
  records: number;
}

const identityKey = (identity: { kind: string; value: string }): string => `${identity.kind}\u0000${identity.value}`;
const byRecords = (a: SourceRow, b: SourceRow): number =>
  b.records - a.records ||
  a.identity.kind.localeCompare(b.identity.kind) ||
  a.identity.value.localeCompare(b.identity.value);

/**
 * The composition, grouped by source account: each section's cards hold the
 * identities they list, the rest are its loose rows, and identities seen
 * nowhere yet (attached by hand, or their source disconnected) close the list.
 */
export function sourceSections(composition: ContactComposition): SourceSection[] {
  const sections = new Map<string, SourceSection>();
  const recordsIn = new Map<string, Map<string, number>>();
  const cardsView = new Map(composition.cards.map((card) => [card.recordId, card]));
  const unplaced: SourceRow[] = [];
  const sectionOf = (source: string, accountId: string, account: string): SourceSection => {
    const key = `${source}\u0000${accountId}`;
    let section = sections.get(key);
    if (!section) {
      section = { key, source, accountId, account, cards: [], rows: [], records: 0 };
      sections.set(key, section);
    }
    return section;
  };
  const cardOf = (section: SourceSection, recordId: string): SourceCard => {
    let card = section.cards.find((c) => c.recordId === recordId);
    if (!card) {
      const view = cardsView.get(recordId);
      const own = composition.identities.find((i) => i.kind === 'card' && i.value === recordId) ?? null;
      card = {
        recordId,
        name: view?.name ?? own?.label ?? 'Contact card',
        identity: own,
        rows: [],
        details: view?.details ?? [],
      };
      section.cards.push(card);
    }
    return card;
  };
  for (const identity of composition.identities) {
    if (!identity.seenIn.length) {
      unplaced.push({ identity, records: identity.records, cardLabel: null });
      continue;
    }
    for (const seen of identity.seenIn) {
      const section = sectionOf(seen.source, seen.accountId, seen.account);
      if (seen.cardRecordId === null) {
        const counts = recordsIn.get(section.key) ?? new Map<string, number>();
        counts.set(identityKey(identity), seen.records);
        recordsIn.set(section.key, counts);
        continue;
      }
      const card = cardOf(section, seen.cardRecordId);
      if (identity.kind === 'card' && identity.value === seen.cardRecordId) continue;
      if (card.rows.some((r) => identityKey(r.identity) === identityKey(identity))) continue;
      const own = cardsView
        .get(seen.cardRecordId)
        ?.identifiers.find((i) => i.kind === identity.kind && i.value === identity.value);
      card.rows.push({ identity, records: 0, cardLabel: own?.label ?? null });
    }
  }
  for (const section of sections.values()) {
    const counts = recordsIn.get(section.key) ?? new Map<string, number>();
    const onCards = new Set<string>();
    for (const card of section.cards)
      for (const row of card.rows) {
        row.records = counts.get(identityKey(row.identity)) ?? 0;
        onCards.add(identityKey(row.identity));
      }
    for (const identity of composition.identities)
      if (counts.has(identityKey(identity)) && !onCards.has(identityKey(identity)))
        section.rows.push({ identity, records: counts.get(identityKey(identity))!, cardLabel: null });
    for (const card of section.cards) card.rows.sort(byRecords);
    section.rows.sort(byRecords);
    section.records = Math.max(0, ...counts.values());
  }
  const ordered = [...sections.values()].sort((a, b) => {
    const book = (s: SourceSection): number => {
      const at = ADDRESS_BOOKS.indexOf(s.source ?? '');
      return at < 0 ? ADDRESS_BOOKS.length : at;
    };
    return (
      book(a) - book(b) ||
      b.records - a.records ||
      sourceName(a.source).localeCompare(sourceName(b.source)) ||
      (a.account ?? '').localeCompare(b.account ?? '')
    );
  });
  // Every source group is headed by its source and its account (align-contact-page-with-mocks).
  if (unplaced.length)
    ordered.push({
      key: 'unplaced',
      source: null,
      accountId: null,
      account: null,
      cards: [],
      rows: unplaced.sort(byRecords),
      records: 0,
    });
  return ordered;
}

const sourceName = (source: string | null): string =>
  source === null ? 'Not in any source yet' : (SOURCE_NAMES[source] ?? source);

/** "Also in WhatsApp and Apple Contacts": the other sections an identity appears in, named once each. */
export function alsoIn(identity: ContactIdentityView, here: SourceSection, all: readonly SourceSection[]): string {
  const names = [
    ...new Set(
      all
        .filter(
          (s) =>
            s !== here &&
            (s.rows.some((r) => r.identity === identity) ||
              s.cards.some((c) => c.identity === identity || c.rows.some((r) => r.identity === identity))),
        )
        .map((s) => sourceName(s.source)),
    ),
  ];
  return names.length ? `Also in ${listNames(names)}` : '';
}

/** The one-line reason, naming the identity it was attached to. */
export function reasonText(identity: ContactIdentityView, others: readonly ContactIdentityView[]): string {
  // A shared identity names who else holds it; one the user attached says so (add-contact-management).
  if (identity.shared) {
    const names = identity.shared.holders.map((h) => h.name);
    const label = identity.shared.label ? ` as \u201c${identity.shared.label}\u201d` : '';
    return `Shared${label} with ${names.length ? listNames(names) : 'another Contact'}.`;
  }
  if (identity.origin === 'attached') return 'Attached by you.';
  const target = identity.attachedTo
    ? others.find((o) => o.kind === identity.attachedTo!.kind && o.value === identity.attachedTo!.value)
    : undefined;
  // Name the other identity by the person it carries, so the sentence reads
  // "shares the phone +1… with Bob Smith" rather than repeating the number.
  const name = target ? (target.displayName ?? target.value) : '';
  switch (identity.attachedRule) {
    case 'root':
      return 'This is who the Contact was built around.';
    case 'same-card':
      return `On the contact card ${name}.`;
    case 'shared-email':
      return `Shares the email address ${identity.attachedTo?.value ?? ''} with ${name}.`;
    // Two cards on one shared number join when their first names agree (D125).
    case 'shared-phone':
      return identity.attachedTo?.kind === 'card'
        ? `Same phone number and first name as ${name}.`
        : `Shares the phone number ${identity.attachedTo?.value ?? ''} with ${name}.`;
    case 'same-name':
      return `Carries the same name as ${name}.`;
    case 'user-merge':
      return 'You merged this in.';
    case 'user-attach':
      return 'Attached by you.';
    case 'shared':
      return 'Shared with other Contacts.';
  }
}

/** "Ana", "Ana and Pedro", "Ana, Pedro and João". */
export function listNames(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export interface ContactIdentitiesProps {
  composition: ContactComposition;
  busy?: boolean;
  mergeRequest?: number | undefined;
  onSplit: (identity: ContactIdentityKey) => void;
  onSetKind: (kind: 'person' | 'service') => void;
  /**
   * A merge the user confirmed was recorded (Merge with…'s confirmation, MergeContactDialog): the
   * regrouping is pending. Nothing is recorded before the user confirms the preview.
   */
  onMerge: (otherContactId: string, result: { pending: true }) => void;
  /** Detach an identity the user attached or one several Contacts share (add-contact-management). */
  onDetach?: ((identity: ContactIdentityKey) => void) | undefined;
  /**
   * Undo one listed correction, naming the version listed (its kind, time and every row: a split's cuts)
   * so main can refuse a stale one.
   */
  onUndo: (version: ContactDecisionVersion) => void;
  searchContacts: (query: string, signal: AbortSignal) => Promise<ContactSummary[]>;
}

/** "a", "a and b", "a, b and c". */
function listOf(keys: readonly ContactIdentityKey[]): string {
  const values = keys.map((k) => k.value);
  return values.length < 2 ? (values[0] ?? '') : `${values.slice(0, -1).join(', ')} and ${values.at(-1)!}`;
}

/** One correction in words: a merge or a one-cut split names its two identities; a split's sides otherwise. */
function correctionSentence(decision: ContactDecision): string {
  if (decision.a.length === 1 && decision.b.length === 1)
    return `You said ${listOf(decision.a)} and ${listOf(decision.b)} are ${
      decision.decision === 'merge' ? 'the same person' : 'not the same person'
    }.`;
  return `You said ${listOf(decision.a)} ${decision.a.length > 1 ? 'are' : 'is'} ${
    decision.decision === 'merge' ? 'the same person' : 'not the same person'
  } as ${listOf(decision.b)}.`;
}

export function ContactIdentities(props: ContactIdentitiesProps): JSX.Element {
  const panelId = useId();
  const { composition, busy = false, mergeRequest = 0 } = props;
  const [picking, setPicking] = useState(false);
  /** The Contact chosen in Merge with…, while its confirmation is open. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<ContactSummary[]>([]);
  const [searchError, setSearchError] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Merge with… always opens on an empty search: a result read before a merge, split or Undo may name a Contact ID
   * that now redirects, and picking it would be refused as "already one Contact" (BUG-010).
   */
  const openPicker = useCallback((): void => {
    searchAbort.current?.abort();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setQuery('');
    setMatches([]);
    setSearchError(false);
    setPicking(true);
  }, []);
  const handledMergeRequest = useRef(mergeRequest);
  useEffect(() => {
    if (handledMergeRequest.current === mergeRequest) return;
    handledMergeRequest.current = mergeRequest;
    if (!busy) openPicker();
  }, [busy, mergeRequest, openPicker]);
  const canSplit = composition.identities.length > 1;
  const sections = sourceSections(composition);

  useEffect(
    () => () => {
      searchAbort.current?.abort();
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    [],
  );

  const search = (text: string): void => {
    searchAbort.current?.abort();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setQuery(text);
    setSearchError(false);
    // Results from the previous query must not remain actionable while this
    // query is in flight: choosing one would merge the wrong Contact.
    setMatches([]);
    if (text.trim().length < 2) return;
    const controller = new AbortController();
    searchAbort.current = controller;
    searchTimer.current = setTimeout(() => {
      searchTimer.current = null;
      void props
        .searchContacts(text, controller.signal)
        .then((found) => {
          if (!controller.signal.aborted) setMatches(found.filter((c) => c.id !== composition.contactId).slice(0, 8));
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setMatches([]);
            setSearchError(true);
          }
        });
    }, 150);
  };

  /** The corrections of one identity, in a menu: they act on it in every source it appears in. */
  const actions = (identity: ContactIdentityView, labelId: string, elsewhere: boolean): JSX.Element | null => {
    const detachable =
      (identity.origin === 'attached' || identity.origin === 'shared') && identity.kind !== 'card' && !!props.onDetach;
    if (!detachable && !canSplit) return null;
    const where = elsewhere ? 'Applies in every source it appears in.' : null;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={busy}>
          <IconButton
            type="button"
            label="Corrections"
            className="contact-identities__menu"
            aria-describedby={labelId}
            data-testid={`identity-actions-${identity.kind}-${identity.value}`}
          >
            <Icon name="more_horiz" size={18} />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="contact-identities__menu-content">
          {where ? <DropdownMenuLabel className="contact-identities__menu-note">{where}</DropdownMenuLabel> : null}
          {detachable ? (
            <DropdownMenuItem
              data-testid={`detach-${identity.kind}-${identity.value}`}
              onSelect={() => props.onDetach!({ kind: identity.kind, value: identity.value })}
            >
              Detach from this Contact
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              data-testid={`split-${identity.kind}-${identity.value}`}
              onSelect={() => props.onSplit({ kind: identity.kind, value: identity.value })}
            >
              Not the same person
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const row = (section: SourceSection, index: number, item: SourceRow, card: SourceCard | null): JSX.Element => {
    const { identity } = item;
    const slack = identity.kind === 'handle' && identity.sources.includes('slack');
    const named = !!identity.displayName?.trim();
    const labelId = `${panelId}-${index}-${identity.kind}-${encodeURIComponent(identity.value)}`;
    const also = alsoIn(identity, section, sections);
    // Under its own card, "on the contact card …" says nothing the card does not already show.
    const reason =
      card && identity.attachedRule === 'same-card' && identity.attachedTo?.value === card.recordId
        ? ''
        : reasonText(identity, composition.identities);
    const facts = [
      `${KIND_LABEL[identity.kind]}${item.cardLabel ? ` (${item.cardLabel})` : ''}`,
      item.records > 0 ? `${item.records.toLocaleString()} item${item.records === 1 ? '' : 's'}` : null,
      also || null,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <li
        key={`${identity.kind}:${identity.value}`}
        className="contact-identities__item"
        data-testid={`identity-${identity.kind}-${identity.value}`}
      >
        <div className="contact-identities__line">
          {slack ? (
            <span className="contact-identities__slack-text" id={labelId}>
              <span className="contact-identities__slack-primary">
                {named ? identity.label : `Slack ID: ${identity.value}`}
              </span>
              <span className="contact-identities__slack-secondary">
                {named ? `Slack ID: ${identity.value}` : 'Name not supplied'}
              </span>
            </span>
          ) : (
            <span className="contact-identities__value" id={labelId}>
              {identity.kind === 'card' ? identity.label : identity.value}
            </span>
          )}
          {actions(identity, labelId, !!also)}
        </div>
        <p className="contact-identities__facts">{facts}</p>
        {reason ? <p className="contact-identities__reason">{reason}</p> : null}
      </li>
    );
  };

  return (
    <section className="contact-identities" data-testid="contact-identities">
      <header className="contact-identities__header">
        <Segmented
          label="Person or Service"
          testId="contact-kind"
          value={composition.kind === 'service' ? 'service' : 'person'}
          onChange={props.onSetKind}
          options={[
            { value: 'person', label: 'Person', disabled: busy },
            { value: 'service', label: 'Service', disabled: busy },
          ]}
        />
        <p className="contact-identities__kind">How Brief treats this contact.</p>
      </header>

      {composition.created ? (
        <p className="muted" data-testid="contact-created">
          You created this Contact in Brief.
        </p>
      ) : null}
      {composition.identities.length === 0 ? (
        <p className="muted">No address, number or handle yet. Attach one to bring in its records.</p>
      ) : null}

      {sections.map((section, index) => {
        const headingId = `${panelId}-source-${index}`;
        return (
          <section
            key={section.key}
            className="contact-identities__source"
            aria-labelledby={headingId}
            data-testid={`identity-source-${section.source ?? 'none'}`}
          >
            <h3 className="contact-identities__source-head" id={headingId}>
              {section.source ? <SourceLogo source={section.source} size={16} /> : <Icon name="link_off" size={16} />}
              <span className="contact-identities__source-name">{sourceName(section.source)}</span>
              {section.account ? <span className="contact-identities__source-account">{section.account}</span> : null}
            </h3>
            {section.cards.map((card) => {
              const cardLabelId = `${panelId}-${index}-card-${encodeURIComponent(card.recordId)}`;
              const cardAlso = card.identity ? alsoIn(card.identity, section, sections) : '';
              const cardReason =
                card.identity && card.identity.attachedRule !== 'root'
                  ? reasonText(card.identity, composition.identities)
                  : '';
              return (
                <div key={card.recordId} className="contact-identities__card" data-testid={`card-${card.recordId}`}>
                  <div className="contact-identities__card-head" data-testid={`identity-card-${card.recordId}`}>
                    <div className="contact-identities__line">
                      <span className="contact-identities__card-name" id={cardLabelId}>
                        {card.name}
                      </span>
                      {card.identity ? actions(card.identity, cardLabelId, !!cardAlso) : null}
                    </div>
                    <p className="contact-identities__facts">
                      {[section.source === 'slack' ? 'Slack profile' : 'Card', cardAlso || null]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {cardReason ? <p className="contact-identities__reason">{cardReason}</p> : null}
                  </div>
                  {card.rows.length ? (
                    <ul className="contact-identities__list contact-identities__list--card">
                      {card.rows.map((item) => row(section, index, item, card))}
                    </ul>
                  ) : null}
                  {card.details.length ? (
                    <details className="contact-identities__details">
                      <summary>Card details · {card.details.length}</summary>
                      <dl className="contact-identities__fields">
                        {card.details.map((field, at) => [
                          <dt key={`l${at}`}>{field.label}</dt>,
                          <dd key={`v${at}`}>{field.value}</dd>,
                        ])}
                      </dl>
                    </details>
                  ) : null}
                </div>
              );
            })}
            {section.rows.length ? (
              <ul className="contact-identities__list">
                {section.rows.map((item) => row(section, index, item, null))}
              </ul>
            ) : null}
          </section>
        );
      })}

      {composition.decisions.length ? (
        <section className="contact-identities__source" aria-labelledby={`${panelId}-decisions`}>
          <h3 className="contact-identities__source-head" id={`${panelId}-decisions`}>
            <Icon name="history" size={16} />
            <span className="contact-identities__source-name">Your corrections</span>
          </h3>
          <ul className="contact-identities__decisions">
            {composition.decisions.map((decision) => (
              <li
                key={`${decision.decision}-${decision.decidedAt}-${decision.pairs
                  .map((p) => `${p.a.kind}:${p.a.value}-${p.b.kind}:${p.b.value}`)
                  .join(',')}`}
              >
                <span className="muted">{correctionSentence(decision)}</span>
                <Button
                  variant="ghost"
                  size="compact"
                  disabled={busy}
                  onClick={() =>
                    props.onUndo({ decision: decision.decision, decidedAt: decision.decidedAt, pairs: decision.pairs })
                  }
                >
                  Undo
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {picking ? (
        <div className="contact-identities__merge">
          <label>
            Merge with
            <input
              type="search"
              value={query}
              placeholder="Search Contacts"
              onChange={(e) => search(e.currentTarget.value)}
            />
          </label>
          {searchError ? <p role="alert">Could not search Contacts. Try again.</p> : null}
          <ul>
            {matches.map((match) => (
              <li key={match.id}>
                <Button
                  variant="ghost"
                  size="compact"
                  disabled={busy}
                  onClick={() => {
                    setPicking(false);
                    setConfirming(match.id);
                  }}
                >
                  {match.displayName}
                </Button>
              </li>
            ))}
          </ul>
          <div>
            <Button variant="secondary" size="compact" onClick={() => setPicking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="contact-identities__merge-open">
          <Button variant="secondary" size="compact" disabled={busy} onClick={openPicker}>
            Merge with…
          </Button>
        </div>
      )}
      <MergeContactDialog
        contactId={composition.contactId}
        otherId={confirming}
        busy={busy}
        onClose={() => setConfirming(null)}
        onMerged={(other, result) => {
          setConfirming(null);
          props.onMerge(other, result);
        }}
      />
    </section>
  );
}
