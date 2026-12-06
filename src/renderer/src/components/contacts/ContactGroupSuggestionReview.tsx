/**
 * The review of one suggested Group (refresh-people-and-suggest-groups D7, D8): its name, reason, evidence and
 * coverage, the editable members with the contact search always visible, and the priority chosen before Create group.
 * Every edit is the durable draft main keeps by compare-and-swap; nothing here is optimistic. Create group commits the
 * name, members and priority in one step and shows success only from main's receipt.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { brief } from '../../lib/brief.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button, InlineAction } from '../ui/button.js';
import { Segmented } from '../ui/segmented.js';
import { contentHref } from '../../lib/openContent.js';
import { formatListDate } from '../../lib/listDate.js';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { LEVEL_LABEL } from '../../../../shared/web/contactManagement.js';
import {
  GROUP_SUGGESTION_LIMITS,
  type GroupMemberCandidate,
  type GroupSuggestionDetail,
  type GroupSuggestionDraftPatch,
  type GroupSuggestionLevel,
  type GroupSuggestionReceipt,
} from '../../../../shared/web/contactGroupSuggestions.js';

const PRIORITIES: GroupSuggestionLevel[] = ['forward', 'usual', 'quiet'];
const LIMIT = GROUP_SUGGESTION_LIMITS.reviewMembersMax;

const codeOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A refusal from main in the user's words; null for an unknown failure (the result is not confirmed). */
export function suggestionRefusal(code: string): string | null {
  if (/name-taken/.test(code)) return 'A group with that name exists. Choose another name.';
  if (/name-required/.test(code)) return 'Give the group a name.';
  if (/name-too-long/.test(code)) return 'Keep the group name to 60 characters.';
  if (/draft-changed|suggestion-changed/.test(code))
    return 'This suggestion changed in another window. Review the updated draft, then create the group.';
  if (/members-changed|invalid-member/.test(code))
    return 'Some members changed: they were merged, hidden or removed. Review the members, then create the group.';
  if (/evidence-unavailable/.test(code))
    return 'Its supporting conversations are no longer available, so this suggestion cannot be created. Your edits are kept.';
  if (/members-required/.test(code)) return 'Add at least one member to create this group.';
  if (/too-many-members/.test(code)) return `A group can have up to ${LIMIT} members.`;
  return null;
}

export function ContactGroupSuggestionReview({
  suggestionId,
  onClose,
}: {
  suggestionId: string;
  onClose(): void;
}): JSX.Element {
  const id = useId();
  const [detail, setDetail] = useState<GroupSuggestionDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const nameDirty = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const [receipt, setReceipt] = useState<GroupSuggestionReceipt | null>(null);
  const requestId = useRef<string>(crypto.randomUUID());
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GroupMemberCandidate[] | null>(null);
  const [searchError, setSearchError] = useState(false);
  const searchSeq = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const removeRefs = useRef(new Map<string, HTMLButtonElement>());
  const [focusAfter, setFocusAfter] = useState<{ index: number } | null>(null);
  /** The draft revision main last confirmed, and one queue: draft saves never race each other. */
  const revision = useRef(0);
  const saves = useRef<Promise<unknown>>(Promise.resolve());

  const load = useCallback(async (): Promise<GroupSuggestionDetail | null> => {
    try {
      const next = await brief().getContactGroupSuggestion({ suggestionId });
      if (next) revision.current = next.draft.revision;
      setDetail(next);
      setLoadError(next ? null : 'This suggestion is no longer available.');
      if (next && !nameDirty.current) setName(next.draft.name);
      return next;
    } catch (err) {
      setLoadError(codeOf(err));
      return null;
    }
  }, [suggestionId]);
  useEffect(() => {
    void load();
  }, [load]);

  const runSearch = useCallback(
    (text: string) => {
      const seq = ++searchSeq.current;
      if (!text.trim()) {
        setResults(null);
        setSearchError(false);
        return;
      }
      void brief()
        .searchGroupMemberCandidates({ suggestionId, query: text, limit: 25 })
        .then(
          (page) => {
            if (seq !== searchSeq.current) return;
            setResults(page.items);
            setSearchError(false);
          },
          () => {
            if (seq !== searchSeq.current) return;
            setResults([]);
            setSearchError(true);
          },
        );
    },
    [suggestionId],
  );

  /**
   * Save one draft edit by compare-and-swap, after any save in flight (a blur save and Create group's save run one
   * after the other). A conflict reloads the draft and keeps the typed name.
   */
  const save = useCallback(
    (patch: GroupSuggestionDraftPatch): Promise<boolean> => {
      const run = saves.current.then(async () => {
        if (patch.name !== undefined && !nameDirty.current) return true;
        // A name save runs on blur, often as the pointer presses Create group: clearing a shown problem then would move
        // the button away before the click lands. Other edits are clicks that already landed, so they clear it.
        if (patch.name === undefined) setProblem(null);
        try {
          const draft = await brief().saveContactGroupSuggestionDraft({
            suggestionId,
            expectedRevision: revision.current,
            patch,
          });
          revision.current = draft.revision;
          setDetail((current) => (current ? { ...current, draft, memberCount: draft.members.length } : current));
          // Members changed: read the new Contact mapping, so Create group sends what the user now sees.
          if (patch.add?.length || patch.remove?.length) await load();
          if (patch.name !== undefined) nameDirty.current = false;
          return true;
        } catch (err) {
          const code = codeOf(err);
          setProblem(
            /draft-changed/.test(code)
              ? 'This draft changed in another window. It is updated here; your typed name is kept. Save it again to apply it.'
              : (suggestionRefusal(code) ?? `The change could not be saved: ${code}`),
          );
          await load();
          return false;
        }
      });
      saves.current = run.catch(() => undefined);
      return run;
    },
    [load, suggestionId],
  );

  useEffect(() => {
    if (!focusAfter || !detail) return;
    const members = detail.draft.members;
    const target = members[Math.min(focusAfter.index, members.length - 1)];
    (target ? removeRefs.current.get(target.contactId) : searchRef.current)?.focus();
    setFocusAfter(null);
  }, [focusAfter, detail]);

  if (loadError && !detail)
    return (
      <section className="brief-people__section" data-testid="group-suggestion-review">
        <p role="alert" className="brief-people__notice">
          {loadError}{' '}
          <Button variant="ghost" size="compact" type="button" onClick={() => void load()}>
            Retry
          </Button>
        </p>
        <InlineAction size="small" onClick={onClose}>
          Back to groups
        </InlineAction>
      </section>
    );
  if (!detail)
    return (
      <p role="status" className="brief-people__empty" data-testid="group-suggestion-review">
        Loading suggestion…
      </p>
    );

  const members = detail.draft.members;
  const full = members.length >= LIMIT;
  const pending = detail.state === 'pending';
  const canCreate = pending && detail.evidenceAvailable && members.length > 0 && !busy && !receipt;
  const coverage = detail.coverage;

  const create = async (): Promise<void> => {
    if (creating.current || !canCreate) return;
    creating.current = true;
    setBusy(true);
    setProblem(null);
    try {
      // The Contact mapping the user reviewed; a change since (a merge, a hidden member) needs review again (D7).
      const reviewed = detail.contactsRevision;
      if (!(await save({ name }))) return;
      await saves.current;
      const current = await load();
      if (!current) return;
      if (current.contactsRevision !== reviewed) {
        setProblem(suggestionRefusal('members-changed'));
        return;
      }
      const result = await brief().acceptContactGroupSuggestion({
        suggestionId,
        expectedSuggestionRevision: current.revision,
        expectedDraftRevision: current.draft.revision,
        expectedContactsRevision: current.contactsRevision,
        requestId: requestId.current,
      });
      setReceipt(result);
    } catch (err) {
      const refusal = suggestionRefusal(codeOf(err));
      setProblem(
        refusal ??
          'Brief could not confirm the result. The group may not have been created. Create group again to check: it is never created twice.',
      );
      if (refusal) await load();
    } finally {
      creating.current = false;
      setBusy(false);
    }
  };

  return (
    <section
      className="brief-people__section brief-group-review"
      aria-labelledby={`${id}-title`}
      data-testid="group-suggestion-review"
    >
      <InlineAction size="small" onClick={onClose}>
        Back to groups
      </InlineAction>
      <div className="brief-people__section-head">
        <h2 id={`${id}-title`}>Review suggested group</h2>
        <span className="brief-cm-hint">
          {receipt ? 'Saved' : 'Not saved'}
          {detail.previousInstructions ? ' · Based on previous instructions' : ''}
        </span>
      </div>

      <label className="brief-group-review__field">
        <span>Group name</span>
        <input
          value={name}
          maxLength={60}
          disabled={!pending || !!receipt}
          onChange={(e) => {
            nameDirty.current = true;
            setName(e.target.value);
          }}
          onBlur={() => {
            if (nameDirty.current && name !== detail.draft.name) void save({ name });
          }}
          data-testid="suggestion-name"
        />
      </label>

      {detail.reason ? <p className="brief-group-review__reason">{detail.reason}</p> : null}
      {!detail.evidenceAvailable ? (
        <p role="status" className="brief-people__notice">
          Its supporting conversations are no longer available. Your edits are kept, but this suggestion cannot be
          created. You can create a group yourself in Groups.
        </p>
      ) : null}

      <ul
        className="brief-group-review__evidence"
        data-testid="suggestion-evidence"
        aria-label="Supporting conversations"
      >
        {detail.evidence.map((e) => {
          const label = [
            CONTENT_SOURCE_LABELS[e.source as keyof typeof CONTENT_SOURCE_LABELS] ?? e.source,
            e.accountLabel,
            e.date !== null ? formatListDate(e.date, false, Date.now()) : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li key={e.recordId}>
              {e.available ? (
                <Link to={contentHref(e.recordId)}>{e.title ?? 'Conversation'}</Link>
              ) : (
                'No longer available'
              )}
              <span className="brief-cm-hint"> · {label}</span>
            </li>
          );
        })}
      </ul>
      <p className="brief-cm-hint" data-testid="suggestion-coverage">
        Based on {coverage.selectedRecords.toLocaleString()} records from{' '}
        {coverage.selectedConversations.toLocaleString()} conversations in the last {coverage.windowDays} days.
        {coverage.partial ? ' A sample: other and older conversations were not analyzed.' : ''}
        {coverage.importingAccounts ? ' Some accounts were still importing.' : ''}
      </p>

      <h3 className="brief-group-review__subhead">
        Members{' '}
        <span data-testid="suggestion-member-count">{`${members.length.toLocaleString()} ${members.length === 1 ? 'member' : 'members'}`}</span>
      </h3>
      <ul className="brief-group-review__members" data-testid="suggestion-members">
        {members.map((m, index) => (
          <li key={m.contactId}>
            <span>
              {m.displayName}
              {m.origin === 'added' ? <span className="brief-cm-hint">Added by you</span> : null}
              {m.status === 'unknown' ? <span className="brief-cm-hint"> · Unknown contact</span> : null}
              {!m.available ? <span className="brief-cm-hint"> · Changed: merged, hidden or removed</span> : null}
            </span>
            <InlineAction
              size="small"
              ref={(el: HTMLButtonElement | null) => {
                if (el) removeRefs.current.set(m.contactId, el);
                else removeRefs.current.delete(m.contactId);
              }}
              disabled={!pending || !!receipt}
              aria-label={`Remove ${m.displayName}`}
              onClick={() =>
                void save({ remove: [m.contactId] }).then((ok) => {
                  if (ok) setFocusAfter({ index });
                  runSearch(query);
                })
              }
            >
              Remove
            </InlineAction>
          </li>
        ))}
      </ul>
      {members.length === 0 ? (
        <p role="status" className="brief-cm-hint">
          Add at least one member to create this group.
        </p>
      ) : null}

      <label className="brief-group-review__field">
        <span>Search contacts</span>
        <input
          ref={searchRef}
          type="search"
          value={query}
          maxLength={256}
          disabled={!pending || !!receipt}
          placeholder="Find a contact to add"
          onChange={(e) => {
            setQuery(e.target.value);
            runSearch(e.target.value);
          }}
          data-testid="suggestion-search"
        />
      </label>
      {query.trim() ? (
        <ul className="brief-group-review__results" data-testid="suggestion-results" aria-label="Matching contacts">
          {full ? (
            <li role="status" className="brief-cm-hint">
              A group can have up to {LIMIT} members. Remove someone to add another.
            </li>
          ) : null}
          {searchError ? (
            <li role="status" className="brief-cm-hint">
              Search is unavailable right now. Try again.
            </li>
          ) : results === null ? (
            <li role="status" className="brief-cm-hint">
              Searching…
            </li>
          ) : results.length === 0 ? (
            <li className="brief-cm-hint">No matching contacts.</li>
          ) : (
            results.map((c) => (
              <li key={c.contactId}>
                <span>
                  {c.displayName}
                  {c.status === 'unknown' ? <span className="brief-cm-hint"> · Unknown contact</span> : null}
                </span>
                <InlineAction
                  size="small"
                  strong
                  disabled={full}
                  aria-label={`Add ${c.displayName}`}
                  onClick={() => void save({ add: [c.contactId] }).then(() => runSearch(query))}
                >
                  Add
                </InlineAction>
              </li>
            ))
          )}
        </ul>
      ) : null}

      <Segmented<GroupSuggestionLevel>
        label="Priority for this group"
        value={detail.draft.level}
        onChange={(level) => void save({ level })}
        options={PRIORITIES.map((level) => ({ value: level, label: LEVEL_LABEL[level] }))}
      />
      <p className="brief-cm-hint" data-testid="suggestion-priority-note">
        This priority applies right away when you create the group, through your existing rules. A personal choice on a
        Contact still wins, Unknown contacts keep their default, and among Groups the most attentive one wins.
      </p>

      {problem ? (
        <p role="alert" className="brief-cm-error" data-testid="suggestion-problem">
          {problem}
        </p>
      ) : null}
      {receipt ? (
        <p role="status" className="brief-people__notice">
          <span data-testid="suggestion-receipt">{`Created ${receipt.groupName} with ${receipt.memberCount.toLocaleString()} ${receipt.memberCount === 1 ? 'member' : 'members'}. Priority: ${LEVEL_LABEL[receipt.level]}.`}</span>{' '}
          <Link to={`/contacts?view=all&group=${encodeURIComponent(receipt.groupId)}`}>Show members</Link> ·{' '}
          <Link to="/contacts?view=all&list=groups">Manage in Groups</Link>
        </p>
      ) : detail.state === 'accepted' ? (
        <p role="status" className="brief-people__notice">
          This suggestion is already saved as a group.
        </p>
      ) : detail.state === 'dismissed' ? (
        <p role="status" className="brief-people__notice">
          This suggestion was dismissed.
        </p>
      ) : (
        <div className="brief-people__actions">
          <Button type="button" disabled={!canCreate} onClick={() => void create()} data-testid="suggestion-create">
            Create group
          </Button>
          <Button
            variant="ghost"
            type="button"
            disabled={busy}
            onClick={() =>
              void brief()
                .dismissContactGroupSuggestion({ suggestionId, expectedRevision: detail.revision })
                .then(onClose, (err: unknown) => setProblem(suggestionRefusal(codeOf(err)) ?? codeOf(err)))
            }
          >
            Dismiss
          </Button>
        </div>
      )}
    </section>
  );
}
