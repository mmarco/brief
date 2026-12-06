/**
 * The Contact page's "Contact details" pane (add-contact-ask-and-reply D149; contact-conversation spec "The rail
 * reads as facts and keeps identity corrections"): Profile, Groups, Needs your attention, Identities and a
 * footer, in that order. Name in Brief and Relationship are always-visible fields that save on Enter or on
 * leaving them, save nothing when unchanged, and restore the saved value on Escape. Done saves a field still
 * being edited and closes only when that save succeeds. Every change stays in Brief (Apple and Google Contacts
 * are never edited) and refreshes the page; a change that fails keeps the typed value and says why. While a
 * Contact decision is pending (`held`) every write waits. The page owns the decisions, the Attach state and the
 * Reset and Delete dialogs; the pane only renders their controls.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { brief } from '../../lib/brief.js';
import { RootLink as Link } from '../NavigationLink.js';
import { AttentionSetting } from '../attention/AttentionSetting';
import { attentionSourceLabel } from '../../../../shared/web/attention';
import type { ContactDetail } from '../../../../shared/web/types.js';
import type { ContactComposition } from '../../../../shared/web/contactComposition.js';
import type { ContactGroupsView, LevelSource } from '../../../../shared/web/contactManagement.js';
import { LEVEL_LABEL } from '../../../../shared/web/contactManagement.js';
import { Button, InlineAction } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';
import { Icon } from '../ui/Icon.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.js';
import { ContactIdentities, type ContactIdentitiesProps } from '../ContactIdentities.js';
import { AttachIdentityForm } from './AttachIdentityForm.js';
import { GroupPills } from './GroupPills.js';
import { RelationshipInput } from './RelationshipInput.js';
import {
  ContactNameReview,
  approvalAttentionLine,
  reviewIdentityOf,
  type ReviewIdentity,
} from './ContactNameReview.js';
import { ContactNameLinkReview } from './ContactNameLinkReview.js';
import { holdStyle } from '../../lib/holdStyle.js';
import '../../styles/contact-management.css';

/** Where a Contact's level comes from, in a sentence. */
export function levelSourceText(source: LevelSource | undefined, level: ContactDetail['level']): string {
  if (!level) return '';
  const name = LEVEL_LABEL[level];
  if (source?.kind === 'personal') return `${name} · Set directly`;
  if (source?.kind === 'favorites') return `${name} · From Favorites`;
  if (!source || source.kind === 'everyone') return `Level: ${name.toLowerCase()}, from Everyone else.`;
  if (source.kind === 'services') return `Level: ${name.toLowerCase()}, from Services.`;
  if (source.kind === 'unknown') return `Level: ${name.toLowerCase()}, from Unknown contact.`;
  return `Level: ${name.toLowerCase()}, from ${source.name}.`;
}

type Field = 'name' | 'relationship';

export type ContactDetailsPaneProps = {
  contact: ContactDetail;
  groups: ContactGroupsView | null;
  /** The Contact's identities and corrections; null while unread or unavailable. */
  composition: ContactComposition | null;
  compositionError: string | null;
  /** A Contact decision is in flight or its regrouping is pending: every write waits. */
  held: boolean;
  decisionPending: boolean;
  decisionError: string | null;
  /** A Contact the user created is deleted; one Brief built is reset or hidden. */
  created: boolean;
  hidden: boolean;
  /** The Attach identity form is open. */
  attaching: boolean;
  /** Counts the header's Edit presses: each one puts the cursor in Relationship. */
  editRequest?: number | undefined;
  mergeRequest?: number | undefined;
  /** Counts the header's Edit presses while the pane is open: each one is Done (saves, then `onDone`). */
  doneRequest?: number | undefined;
  /** How many name suggestions the Contact holds (null while unread or unavailable): a named Contact with any offers
   *  them behind Suggested names (align-contact-page-with-mocks D1, D3). */
  suggestionCount?: number | null | undefined;
  /** A name review linked this identity to another Contact: the page follows it there. */
  onLinked(targetContactId: string): void;
  /** After a saved change: re-read the Contact. */
  onChanged(): void;
  /** Done, once a field still being edited is saved. */
  onDone(): void;
  onAttach(open: boolean): void;
  /** An identity was attached: the page re-reads the Contact and its conversation. */
  onAttached(): void;
  onReset(): void;
  onDelete(): void;
  onHide(): void;
} & Pick<ContactIdentitiesProps, 'onSplit' | 'onSetKind' | 'onMerge' | 'onUndo' | 'onDetach' | 'searchContacts'>;

export function ContactDetailsPane(props: ContactDetailsPaneProps): JSX.Element {
  const { contact, groups, composition, held, created, hidden, onChanged, editRequest = 0, doneRequest = 0 } = props;
  const id = useId();
  const savedName = contact.profile?.name ?? '';
  const savedRelationship = contact.relationship ?? '';
  const [name, setName] = useState(savedName);
  const [relationship, setRelationship] = useState(savedRelationship);
  const [error, setError] = useState<string | null>(null);
  const [newGroup, setNewGroup] = useState<string | null>(null);
  // The value each field last saved, ahead of the page's re-read, and the save each field has in flight.
  const saved = useRef<Record<Field, string>>({ name: savedName, relationship: savedRelationship });
  const inFlight = useRef<Partial<Record<Field, { value: string; done: Promise<boolean> }>>>({});
  const pane = useRef<HTMLDivElement>(null);
  const relationshipField = useRef<HTMLDivElement>(null);
  // Name review (D1): open from the start for a Contact without an approved name, and kept open through its approval
  // result; a named Contact opens it from the Suggested names disclosure. The pane remounts for another Contact.
  const reviewFrom = reviewIdentityOf(contact);
  const [reviewing, setReviewing] = useState(contact.nameKnown === false);
  // Opened for an unnamed Contact: the review keeps its place, and its approval result, after the name is approved.
  const unnamedReview = useRef(contact.nameKnown === false).current;
  const unnamedOpen = !!reviewFrom && unnamedReview && reviewing;
  const [linkIdentity, setLinkIdentity] = useState<ReviewIdentity | null>(null);
  const [reviewFocus, setReviewFocus] = useState(0);
  // The named Contact's "Suggested names" disclosure, apart from the unnamed review, so a Contact approved here can still
  // reach its other suggestions after Done.
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  // Back from the link review: the name review that replaces it takes the cursor (it was the one that opened it).
  const [focusOnReturn, setFocusOnReturn] = useState(false);
  // A re-read brings each field its saved value, unless the user is still typing in it: a save of one field must
  // not wipe what was typed in the other. Another Contact resets both.
  const shownContact = useRef(contact.id);
  useEffect(() => {
    const previous = saved.current.name;
    const another = shownContact.current !== contact.id;
    saved.current.name = savedName;
    setName((typed) => (another || typed.trim() === previous ? savedName : typed));
  }, [contact.id, savedName]);
  useEffect(() => {
    const previous = saved.current.relationship;
    const another = shownContact.current !== contact.id;
    saved.current.relationship = savedRelationship;
    setRelationship((typed) => (another || typed.trim() === previous ? savedRelationship : typed));
  }, [contact.id, savedRelationship]);
  useEffect(() => {
    shownContact.current = contact.id;
    setError(null);
  }, [contact.id]);
  // Done pressed while a decision holds the details: the typed values wait, and the pane says so.
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!held) setWaiting(false);
  }, [held]);
  // The header's Edit: put the cursor in Relationship. Only a press made while this Contact is shown counts: the
  // page keeps its count when the route moves to another Contact, and this pane remounts then.
  const handledRequest = useRef(editRequest);
  useEffect(() => {
    if (editRequest === handledRequest.current) return;
    handledRequest.current = editRequest;
    // A Contact without a name starts at its name review; any other at Relationship.
    if (contact.nameKnown === false && reviewFrom) setReviewFocus((n) => n + 1);
    else relationshipField.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [editRequest]);

  /**
   * Saves a field's typed value, unless it is the saved one or already being saved; answers whether the field
   * now holds a saved value. A failure keeps the typed value and says why.
   */
  const commit = (field: Field, value: string = field === 'name' ? name : relationship): Promise<boolean> => {
    const next = value.trim();
    // While a Contact decision is pending every write waits (a merge's fold would drop it).
    if (held) return Promise.resolve(next === saved.current[field]);
    const running = inFlight.current[field];
    if (running?.value === next) return running.done;
    if (!running && next === saved.current[field]) return Promise.resolve(true);
    setError(null);
    const done = brief()
      .updateContactProfile(contact.id, field === 'name' ? { name: next || null } : { relationship: next || null })
      .then(
        () => {
          saved.current[field] = next;
          onChanged();
          return true;
        },
        (err: unknown) => {
          setError(err instanceof Error ? err.message : String(err));
          return false;
        },
      )
      .finally(() => {
        if (inFlight.current[field]?.done === done) delete inFlight.current[field];
      });
    inFlight.current[field] = { value: next, done };
    return done;
  };
  const restoreOnEscape =
    (field: Field) =>
    (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (field === 'name') setName(saved.current.name);
      else setRelationship(saved.current.relationship);
      setError(null);
    };
  /** Leaves the field being edited, waits for its save, and closes only when every field is saved. */
  const finish = async (): Promise<void> => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && pane.current?.contains(active)) active.blur();
    if (held && (name.trim() !== saved.current.name || relationship.trim() !== saved.current.relationship)) {
      setWaiting(true);
      return;
    }
    const results = await Promise.all([commit('name'), commit('relationship')]);
    if (results.every(Boolean)) props.onDone();
  };
  // The header's Edit pressed again while the pane is open: the same as Done, so a field being edited is saved first and
  // a failed save keeps the pane open with its reason (contact-conversation "Activating Edit again").
  const handledDone = useRef(doneRequest);
  useEffect(() => {
    if (doneRequest === handledDone.current) return;
    handledDone.current = doneRequest;
    void finish();
  }, [doneRequest]);
  /** Saves a group change; a failure says why. */
  const saveGroup = (run: () => Promise<unknown>): void => {
    setError(null);
    void run().then(onChanged, (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  const mine = new Set((contact.groups ?? []).map((g) => g.id));
  const others = (groups?.groups ?? []).filter((g) => g.origin !== 'imported' && !mine.has(g.id));
  const cardName = contact.profile?.cardName;
  // Clear is pressed before the field loses focus, so leaving the field does not save the typed value first.
  const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();
  const approvalLine = approvalAttentionLine(
    contact.attention,
    contact.inheritedAttention,
    contact.status === 'known' ? 'known' : 'unknown',
  );
  // `from` is where the review sits (the unnamed Profile review or the disclosure); its status follows the Contact, so
  // an approved name never reads "Not approved yet".
  const review = (from: 'unnamed' | 'disclosure', identity: ReviewIdentity): JSX.Element => (
    <ContactNameReview
      contactId={contact.id}
      identifier={identity.value}
      identity={identity}
      attention={contact.attention}
      inherited={contact.inheritedAttention}
      name={contact.displayName}
      status={contact.nameKnown === false ? 'unnamed' : 'named'}
      focusRequest={reviewFocus}
      focusOnMount={focusOnReturn}
      onChanged={onChanged}
      onLink={(identity) => {
        setFocusOnReturn(false);
        setLinkIdentity(identity);
      }}
      onCancel={() => (from === 'unnamed' ? setReviewing(false) : setSuggestionsOpen(false))}
    />
  );
  return (
    <div className="brief-contact__pane" data-testid="contact-details" ref={pane}>
      <header className="brief-contact__pane-head">
        <h2 id={`${id}-title`}>Contact details</h2>
        <Button variant="secondary" size="compact" data-testid="contact-details-done" onClick={() => void finish()}>
          Done
        </Button>
      </header>
      <p className="brief-cm-hint">Changes stay in Brief. Apple and Google Contacts are never changed.</p>
      {waiting ? (
        <p role="status" className="brief-contact__notice" data-testid="contact-details-waiting">
          Regrouping this Contact; your changes are kept and can be saved when it finishes.
        </p>
      ) : null}
      {error ? (
        <p className="brief-cm-error" role="alert" data-testid="contact-details-error">
          Could not save: {error}
        </p>
      ) : null}
      <fieldset disabled={held} data-testid="contact-details-hold" style={holdStyle(held)}>
        <section
          className="brief-contact__pane-section"
          aria-labelledby={`${id}-profile`}
          data-testid="contact-profile"
        >
          <h3 className="brief-contact__pane-title" id={`${id}-profile`}>
            Profile
          </h3>
          {reviewFrom && linkIdentity ? (
            <ContactNameLinkReview
              contactId={contact.id}
              identity={linkIdentity}
              onCancel={() => {
                setFocusOnReturn(true);
                setLinkIdentity(null);
              }}
              onChanged={(targetId) => {
                setLinkIdentity(null);
                props.onLinked(targetId);
              }}
            />
          ) : null}
          {unnamedOpen && reviewFrom && !linkIdentity ? review('unnamed', reviewFrom) : null}
          {!unnamedOpen && !linkIdentity ? (
            <>
              <div onKeyDown={restoreOnEscape('name')}>
                <FormField
                  className="brief-cm-field"
                  controlId={`${id}-name`}
                  label="Name in Brief"
                  description={
                    <>
                      Used in Brief only; leave it empty to use the automatic name.
                      {cardName && cardName !== savedName ? ` The card says “${cardName}”.` : ''}
                    </>
                  }
                >
                  {(attributes) => (
                    <input
                      {...attributes}
                      value={name}
                      placeholder={contact.displayName}
                      maxLength={120}
                      data-testid="contact-name-input"
                      onChange={(e) => setName(e.target.value)}
                      onBlur={() => void commit('name')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void commit('name');
                        }
                      }}
                    />
                  )}
                </FormField>
              </div>
              {reviewFrom && !linkIdentity && (props.suggestionCount ?? 0) > 0 ? (
                <details
                  className="brief-name-review__disclosure"
                  data-testid="contact-name-suggestions"
                  open={suggestionsOpen}
                  onToggle={(event) => setSuggestionsOpen((event.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary>Suggested names</summary>
                  {suggestionsOpen ? review('disclosure', reviewFrom) : null}
                </details>
              ) : null}
            </>
          ) : null}
          <div ref={relationshipField} onKeyDown={restoreOnEscape('relationship')}>
            <RelationshipInput
              id={`${id}-relationship`}
              label="Relationship"
              value={relationship}
              onChange={setRelationship}
              onCommit={() => void commit('relationship')}
              hint="Shown under the name everywhere in Brief."
              labelAction={
                relationship || savedRelationship ? (
                  <Button
                    variant="ghost"
                    size="compact"
                    className="brief-cm-field__clear"
                    disabled={held}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      setRelationship('');
                      void commit('relationship', '');
                    }}
                  >
                    Clear
                  </Button>
                ) : null
              }
            />
          </div>
        </section>

        <section className="brief-contact__pane-section" aria-labelledby={`${id}-groups`}>
          <div className="brief-contact__detail-head">
            <h3 className="brief-contact__pane-title" id={`${id}-groups`}>
              Groups
            </h3>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <InlineAction
                  type="button"
                  size="small"
                  strong
                  data-testid="contact-add-to-group"
                  aria-label="Add to group"
                >
                  <Icon name="add" size={14} /> Add to group
                </InlineAction>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {others.map((group) => (
                  <DropdownMenuItem
                    key={group.id}
                    onSelect={() => saveGroup(() => brief().addContactToGroup(group.id, contact.id))}
                  >
                    {group.name}
                  </DropdownMenuItem>
                ))}
                {others.length ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={() => setNewGroup('')}>New group…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {contact.groups?.length ? (
            <div className="brief-group-pills">
              <GroupPills
                groups={contact.groups}
                onRemove={(group) => saveGroup(() => brief().removeContactFromGroup(group.id, contact.id))}
              />
            </div>
          ) : (
            <p className="brief-contact__fact">In no group</p>
          )}
          {newGroup !== null ? (
            <form
              className="brief-cm-row"
              onSubmit={(e) => {
                e.preventDefault();
                const text = newGroup.trim();
                if (!text) return;
                saveGroup(async () => {
                  const group = await brief().createContactGroup(text);
                  await brief().addContactToGroup(group.id, contact.id);
                  setNewGroup(null);
                });
              }}
            >
              <div className="brief-cm-field">
                <label htmlFor={`${id}-new-group`}>New group</label>
                <input
                  id={`${id}-new-group`}
                  value={newGroup}
                  onChange={(e) => setNewGroup(e.target.value)}
                  maxLength={60}
                  autoFocus
                />
              </div>
              <div className="brief-contact__detail-actions" style={{ alignSelf: 'end' }}>
                <Button type="submit" size="compact">
                  Create and add
                </Button>
                <Button variant="ghost" size="compact" onClick={() => setNewGroup(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : null}
          <p className="brief-cm-hint" data-testid="contact-level">
            {levelSourceText(contact.levelSource, contact.level)}
          </p>
        </section>

        <section className="brief-contact__pane-section" aria-labelledby={`${id}-attention`}>
          <h3 className="brief-contact__pane-title" id={`${id}-attention`}>
            Needs your attention
          </h3>
          {contact.attention ? (
            <AttentionSetting
              key={contact.id}
              label={`${contact.displayName} needs your attention`}
              value={contact.attention.level}
              explicit={contact.attention.explicit}
              provenance={attentionSourceLabel(contact.attention.source)}
              onSave={async (level) => {
                await brief().setContactAttention(contact.id, level);
                onChanged();
              }}
              onReset={async () => {
                await brief().setContactAttention(contact.id, null);
                onChanged();
              }}
              after={
                <>
                  {' · '}
                  <Link to="/contacts?view=attention">Priority rules</Link>
                </>
              }
            />
          ) : (
            <p className="brief-cm-hint">Attention preference unavailable.</p>
          )}
          {contact.nameKnown === false && approvalLine ? (
            // What approving the name does here (align-contact-page-with-mocks D2): the review has no control of its own.
            <p className="brief-cm-hint" data-testid="contact-approval-attention">
              {approvalLine}
            </p>
          ) : null}
        </section>

        <section
          className="brief-contact__pane-section"
          aria-labelledby={`${id}-identities`}
          data-testid="contact-details-identities"
        >
          <div className="brief-contact__detail-head">
            <h3 className="brief-contact__pane-title" id={`${id}-identities`}>
              Identities
            </h3>
            {props.attaching ? null : (
              <InlineAction
                type="button"
                size="small"
                strong
                disabled={held}
                onClick={() => props.onAttach(true)}
                data-testid="contact-attach"
              >
                Attach identity…
              </InlineAction>
            )}
          </div>
          {props.decisionPending ? (
            <p role="status" className="brief-contact__notice" data-testid="contact-decision-pending">
              Saved. Regrouping this Contact; the identities below update when it finishes.
            </p>
          ) : null}
          {props.decisionError ? (
            <p role="alert" data-testid="contact-decision-error">
              Could not update this Contact: {props.decisionError}
            </p>
          ) : null}
          {props.compositionError ? (
            <p role="status" data-testid="contact-composition-error">
              Identity details unavailable: {props.compositionError}
            </p>
          ) : null}
          {props.attaching ? (
            <AttachIdentityForm
              contactId={contact.id}
              contactName={contact.displayName}
              onCancel={() => props.onAttach(false)}
              onDone={props.onAttached}
            />
          ) : null}
          {composition ? (
            <ContactIdentities
              key={contact.id}
              composition={composition}
              // A decision on either Contact of a pending merge holds the corrections here too,
              // so no second decision is made on the old grouping (refactoring-roadmap-2026-10 D8).
              busy={held}
              mergeRequest={props.mergeRequest}
              onSplit={props.onSplit}
              onMerge={props.onMerge}
              onSetKind={props.onSetKind}
              onUndo={props.onUndo}
              onDetach={props.onDetach}
              searchContacts={props.searchContacts}
            />
          ) : null}
        </section>

        {/* Text actions, Answer Blue and underlined on hover, pinned to the pane's foot (align-contact-page-with-mocks). */}
        <footer className="brief-contact__pane-footer" data-testid="contact-details-footer">
          {created ? (
            <InlineAction
              type="button"
              className="brief-contact__footer-action"
              disabled={held}
              onClick={props.onDelete}
              data-testid="contact-delete"
            >
              Delete contact…
            </InlineAction>
          ) : (
            <>
              <InlineAction
                type="button"
                className="brief-contact__footer-action"
                disabled={held}
                onClick={props.onReset}
                data-testid="contact-reset"
              >
                Reset details…
              </InlineAction>
              {hidden ? null : (
                <InlineAction
                  type="button"
                  className="brief-contact__footer-action"
                  disabled={held}
                  onClick={props.onHide}
                  data-testid="contact-hide"
                >
                  Hide from People
                </InlineAction>
              )}
            </>
          )}
        </footer>
      </fieldset>
    </div>
  );
}
