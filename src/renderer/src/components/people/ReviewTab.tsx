/**
 * People › Review (restructure-people-three-tabs D8-D9): one queue of decisions about who a sender is. New senders
 * get one card with four answers; a possible duplicate gets two; a suggested Group opens the existing review. Every
 * answer is an existing write. Skip writes nothing, and the last decision that has an undo can be undone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { levelOfAttention, type AttentionLevel } from '../../../../shared/web/attention';
import type { GroupSuggestionStatus } from '../../../../shared/web/contactGroupSuggestions';
import type { LevelSource } from '../../../../shared/web/contactManagement';
import type {
  PeopleReviewCounts,
  PeopleReviewItem,
  PeopleReviewPage,
  ReviewSection,
} from '../../../../shared/web/peopleReview';
import type { ContactSummary } from '../../../../shared/web/types.js';
import { brief } from '../../lib/brief.js';
import { formatListDate } from '../../lib/listDate.js';
import { useContactGroups } from '../../lib/useContactGroups.js';
import { refreshPeopleReviewCount } from '../../lib/usePeopleReviewCount.js';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged.js';
import { peopleHref } from '../../pages/peopleLocation.js';
import { ContactGroupSuggestionReview } from '../contacts/ContactGroupSuggestionReview.js';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { LevelMark } from '../LevelMark.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';
import { AddPerson } from './groupParts.js';
import { NameMatchCard } from './NameMatchCard.js';
import { resultLine, reviewAnswerKey, suggestionStatusText, type ReviewAnswer } from './peopleReview.js';

const SECTIONS: ReadonlyArray<{ id: ReviewSection; title: string }> = [
  { id: 'new-senders', title: 'New senders' },
  { id: 'same-person', title: 'Possibly the same person' },
  { id: 'suggested-groups', title: 'Suggested group' },
];
const refOf = (item: PeopleReviewItem): string =>
  item.kind === 'suggested-group'
    ? `suggestion:${item.suggestionId}`
    : item.kind === 'name-match'
      ? `name-match:${item.revision}`
      : `contact:${item.contactId}`;
const sourceLabel = (source: string | undefined): string =>
  CONTENT_SOURCE_LABELS[source as keyof typeof CONTENT_SOURCE_LABELS] ?? 'A source';
const reviewError = (err: unknown): string => {
  const message = err instanceof Error ? err.message : String(err);
  if (/stale-review|decision-changed|details-changed/.test(message))
    return 'This sender changed while the card was open. Check the card and answer again.';
  if (/name-required|invalid-name/.test(message)) return 'Give the person a name.';
  return message;
};

type ReviewUndo =
  | { kind: 'name'; receiptId: string; contactId: string; groupId?: string | undefined; label: string }
  | { kind: 'service'; contactId: string; label: string }
  | { kind: 'muted'; contactId: string; label: string };

export function ReviewTab({
  review,
  item,
  onItem,
}: {
  review: PeopleReviewCounts | null;
  /** The item the address names, as `contact:<id>`, `name-match:<id>` or `suggestion:<id>`. */
  item: string | null;
  onItem(ref: string | null): void;
}): JSX.Element {
  const [pages, setPages] = useState<Partial<Record<ReviewSection, PeopleReviewPage>>>({});
  const [more, setMore] = useState<ReadonlySet<ReviewSection>>(new Set());
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<string | null>(null);
  // An open Group suggestion stays open after it is created or dismissed, so its receipt stays readable.
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [extra, setExtra] = useState<PeopleReviewItem | null>(null);
  const [undo, setUndo] = useState<ReviewUndo | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [suggestionStatus, setSuggestionStatus] = useState<GroupSuggestionStatus | null>(null);
  useEffect(() => {
    if (typeof brief().getContactGroupSuggestionStatus !== 'function') return;
    let live = true;
    void brief()
      .getContactGroupSuggestionStatus()
      .then(
        (next) => live && setSuggestionStatus(next),
        () => undefined,
      );
    const off = brief().onContactGroupSuggestionStatus?.((next) => {
      setSuggestionStatus(next);
      if (next.run === 'succeeded') {
        setGeneration((n) => n + 1);
        refreshPeopleReviewCount();
      }
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);
  const suggestionNote = suggestionStatusText(suggestionStatus);
  const moreKey = [...more].sort().join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(
      SECTIONS.map(({ id }): Promise<PeopleReviewPage> => {
        const limit = more.has(id) ? 50 : 3;
        // Suggested Groups come from their own bounded read, the one the Group suggestion review uses.
        return id === 'suggested-groups'
          ? brief()
              .listContactGroupSuggestions({ limit })
              .then((page) => ({
                items: page.items.map((entry) => ({
                  kind: 'suggested-group' as const,
                  suggestionId: entry.id,
                  name: entry.name,
                  memberCount: entry.memberCount,
                })),
                nextCursor: page.nextCursor,
              }))
          : brief(loaded ? 'background' : 'foreground').listPeopleReview({ section: id, limit });
      }),
    ).then(
      (answers) => {
        if (!live) return;
        setPages(Object.fromEntries(SECTIONS.map(({ id }, index) => [id, answers[index]!])));
        setFailed(false);
        setLoaded(true);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [generation, moreKey]);
  const reload = useCallback(() => {
    setGeneration((n) => n + 1);
    refreshPeopleReviewCount('foreground');
  }, []);
  useSourceDataChanged(useCallback(() => setGeneration((n) => n + 1), []));
  // Review again: one sender by reference, also when it is outside the queue.
  useEffect(() => {
    if (!item) {
      setExtra(null);
      return;
    }
    const cut = item.indexOf(':');
    const kind = item.slice(0, cut),
      id = item.slice(cut + 1);
    if ((kind !== 'contact' && kind !== 'name-match' && kind !== 'suggestion') || !id) return;
    let live = true;
    void brief()
      .peopleReviewItem({ kind, id })
      .then(
        (found) => {
          if (!live) return;
          setExtra(found);
          setChosen(found ? refOf(found) : null);
          if (!found) setStatus('That item is no longer waiting.');
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [item, generation]);

  const queue = SECTIONS.flatMap(({ id }) => pages[id]?.items ?? []);
  const all = extra && !queue.some((entry) => refOf(entry) === refOf(extra)) ? [extra, ...queue] : queue;
  const current =
    all.find((entry) => refOf(entry) === chosen) ?? all.find((entry) => !skipped.has(refOf(entry))) ?? all[0] ?? null;
  const position = current ? all.findIndex((entry) => refOf(entry) === refOf(current)) : -1;
  const next = current ? (all.slice(position + 1).find((entry) => !skipped.has(refOf(entry))) ?? null) : null;
  const total = Math.max(review?.total ?? 0, all.length);
  const label = (entry: PeopleReviewItem): string =>
    entry.kind === 'suggested-group'
      ? entry.name
      : entry.kind === 'name-match'
        ? (entry.candidates[0]?.displayName ?? 'Similar names')
        : entry.kind === 'same-person'
          ? `${entry.target.displayName} and ${entry.identifier}`
          : (entry.suggestion?.name ?? entry.identifier);

  /** After a saved answer: forget the selection so the next item shows, and read the queue again. */
  const answered = (text: string, nextUndo: ReviewUndo | null): void => {
    setStatus(text);
    setUndo(nextUndo);
    setChosen(next ? refOf(next) : null);
    if (item) onItem(null);
    reload();
  };
  const runUndo = async (): Promise<void> => {
    if (!undo) return;
    try {
      if (undo.kind === 'name') {
        if (undo.groupId) await brief().removeContactFromGroup(undo.groupId, undo.contactId);
        await brief().undoContactNameReview(undo.receiptId);
      } else if (undo.kind === 'service') await brief().setContactKind(undo.contactId, 'person');
      else await brief().setContactAttention(undo.contactId, null);
      setStatus(`Undone: ${undo.label} is waiting again.`);
      setChosen(`contact:${undo.contactId}`);
      setUndo(null);
      reload();
    } catch (err) {
      setStatus(reviewError(err));
    }
  };

  return (
    <div className="brief-review" data-testid="people-review">
      <nav className="brief-review__queue" aria-label="Decisions that wait">
        {SECTIONS.map(({ id, title }) => {
          const page = pages[id];
          const count =
            id === 'new-senders'
              ? review?.newSenders
              : id === 'same-person'
                ? review?.samePerson
                : review?.suggestedGroups;
          return (
            <section key={id} className="brief-review__section" data-review-section={id}>
              <header className="brief-review__section-head">
                <h2 className="brief-review__section-title">{title}</h2>
                <span className="brief-board__count" data-testid="review-section-count">
                  {(count ?? page?.items.length ?? 0).toLocaleString()}
                </span>
              </header>
              <ul className="brief-review__rows">
                {(page?.items ?? []).map((entry) => {
                  const selected = current !== null && refOf(entry) === refOf(current);
                  return (
                    <li key={refOf(entry)}>
                      <button
                        type="button"
                        className={selected ? 'brief-review__row brief-review__row--selected' : 'brief-review__row'}
                        aria-current={selected ? 'true' : undefined}
                        data-review-item={refOf(entry)}
                        onClick={() => {
                          setChosen(refOf(entry));
                          setSuggestion(entry.kind === 'suggested-group' ? entry.suggestionId : null);
                          setStatus(null);
                        }}
                      >
                        <strong>{label(entry)}</strong>
                        <span>
                          {entry.kind === 'new-sender'
                            ? `${entry.messageCount.toLocaleString()} ${entry.messageCount === 1 ? 'message' : 'messages'}${
                                entry.latest ? ` · ${formatListDate(entry.latest.at, false, Date.now())}` : ''
                              }`
                            : entry.kind === 'name-match'
                              ? `${entry.candidates.length} contacts · Similar names`
                              : entry.kind === 'same-person'
                                ? `The same name on a ${sourceLabel(entry.suggestion.evidence[0]?.source)} record`
                                : `${entry.memberCount.toLocaleString()} ${entry.memberCount === 1 ? 'person' : 'people'}`}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {id === 'suggested-groups' && suggestionNote ? (
                <p role="status" className="brief-group__note" data-testid="review-suggestion-status">
                  {suggestionNote}
                </p>
              ) : null}
              {page?.nextCursor && !more.has(id) ? (
                <Button variant="ghost" size="compact" onClick={() => setMore((now) => new Set(now).add(id))}>
                  {Math.max(0, (count ?? 0) - (page?.items.length ?? 0)).toLocaleString()} more
                </Button>
              ) : null}
            </section>
          );
        })}
      </nav>
      <div className="brief-review__pane">
        {status ? (
          <p role="status" className="brief-people__notice" data-testid="review-status">
            {status}
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="brief-people__notice">
            The review queue could not be loaded.{' '}
            <Button variant="ghost" size="compact" onClick={reload}>
              Retry
            </Button>
          </p>
        ) : null}
        {review?.incomplete ? (
          <p role="status" className="brief-people__notice" data-testid="review-incomplete">
            Brief is still recognizing Contacts. More items can appear here.
          </p>
        ) : null}
        {suggestion ? (
          <ContactGroupSuggestionReview
            key={suggestion}
            suggestionId={suggestion}
            onClose={() => {
              setSuggestion(null);
              setChosen(null);
              reload();
            }}
          />
        ) : !loaded && !failed ? (
          <p role="status" className="brief-people__empty">
            Loading the review queue…
          </p>
        ) : current === null ? (
          failed || review?.incomplete ? null : (
            <p className="brief-people__empty" data-testid="review-empty">
              No decisions wait for you. <Link to={peopleHref({ tab: 'all' })}>Open All contacts</Link>
            </p>
          )
        ) : current.kind === 'suggested-group' ? (
          <p className="brief-people__empty">
            <Button variant="secondary" size="compact" onClick={() => setSuggestion(current.suggestionId)}>
              Review the suggested group {current.name}
            </Button>
          </p>
        ) : current.kind === 'name-match' ? (
          <NameMatchCard
            key={refOf(current)}
            item={current}
            onDone={(text) => answered(text, null)}
            onChanged={() => {
              setStatus('These contacts changed. Check the matches again.');
              reload();
            }}
            onSkip={() => {
              setSkipped((now) => new Set(now).add(refOf(current)));
              setChosen(next ? refOf(next) : null);
              setStatus(next ? null : 'Skipped for now. This match stays in Review.');
            }}
          />
        ) : current.kind === 'same-person' ? (
          <DuplicateCard
            key={refOf(current)}
            item={current}
            position={position + 1}
            total={total}
            onDone={(text) => answered(text, null)}
            onError={(err) => setStatus(reviewError(err))}
          />
        ) : (
          <SenderCard
            key={refOf(current)}
            item={current}
            position={position + 1}
            total={total}
            onDone={answered}
            onError={(err) => {
              setStatus(reviewError(err));
              setGeneration((n) => n + 1);
            }}
          />
        )}
        {current?.kind === 'name-match' ? (
          next ? (
            <p className="brief-review__sub">Next: {label(next)}</p>
          ) : null
        ) : (
          <footer className="brief-review__foot">
            <Button
              variant="ghost"
              size="compact"
              disabled={!current || !next}
              onClick={() => {
                if (!current) return;
                setSkipped((now) => new Set(now).add(refOf(current)));
                setChosen(next ? refOf(next) : null);
                setStatus(null);
              }}
            >
              Skip for now
            </Button>
            {next ? <span className="brief-review__next">Next: {label(next)}</span> : <span />}
            <Button variant="ghost" size="compact" disabled={!undo} onClick={() => void runUndo()}>
              Undo the last decision
            </Button>
          </footer>
        )}
      </div>
    </div>
  );
}

/** One new sender: who it is, the latest message, and the four answers. */
function SenderCard({
  item,
  position,
  total,
  onDone,
  onError,
}: {
  item: Extract<PeopleReviewItem, { kind: 'new-sender' }>;
  position: number;
  total: number;
  onDone(text: string, undo: ReviewUndo | null): void;
  onError(err: unknown): void;
}): JSX.Element {
  const groups = useContactGroups();
  const [answer, setAnswer] = useState<ReviewAnswer>('person');
  // The typed name survives a reload of the card after a stale answer.
  const [name, setName] = useState(item.suggestion?.name ?? '');
  const [groupId, setGroupId] = useState('');
  const [inherited, setInherited] = useState<{ level: AttentionLevel; source: LevelSource } | null>(null);
  const [target, setTarget] = useState<ContactSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [groupRetry, setGroupRetry] = useState<{ contactId: string; groupId: string; name: string } | null>(null);
  const refs = useRef<Partial<Record<ReviewAnswer, HTMLButtonElement | null>>>({});
  useEffect(() => {
    let live = true;
    void brief()
      .getContact(item.contactId)
      .then(
        (contact) => {
          if (live) setInherited(contact?.inheritedAttention ?? { level: 'priorities', source: { kind: 'everyone' } });
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [item.contactId]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const next = reviewAnswerKey(event);
      if (!next) return;
      event.preventDefault();
      setAnswer(next);
      refs.current[next]?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const localGroups = (groups.view?.groups ?? []).filter((group) => group.origin !== 'imported');
  const group = localGroups.find((entry) => entry.id === groupId) ?? null;
  const result = inherited
    ? resultLine(
        name,
        inherited,
        group
          ? {
              name: group.name,
              level: group.level === 'forward' ? 'always' : group.level === 'quiet' ? 'never' : 'priorities',
            }
          : null,
      )
    : null;
  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };
  const addToPeople = (): Promise<void> =>
    act(async () => {
      const typed = name.trim();
      if (!typed) throw Error('name-required');
      const saved = await brief().approveContactName({
        contactId: item.contactId,
        identity: item.identity,
        name: typed,
        expectedRevision: item.revision,
      });
      if (groupId) {
        try {
          await brief().addContactToGroup(groupId, saved.contactId);
        } catch {
          // The approval stays; only the Group step is offered again.
          setGroupRetry({ contactId: saved.contactId, groupId, name: typed });
          return;
        }
      }
      onDone(`${typed} is in People${group ? `, in ${group.name}` : ''}.`, {
        kind: 'name',
        receiptId: saved.receiptId,
        contactId: saved.contactId,
        groupId: groupId || undefined,
        label: typed,
      });
    });
  const attach = (): Promise<void> =>
    act(async () => {
      if (!target) return;
      const preview = await brief().previewContactNameLink(item.contactId, target.id, item.identity);
      // The card says the chosen person's level applies, so a personal choice on the sender does not stop the move.
      await brief().confirmContactNameLink(preview, true);
      onDone(`${item.identifier} now belongs to ${target.displayName}.`, null);
    });
  const row = (
    id: ReviewAnswer,
    keyCap: string,
    title: string,
    text: string | null,
    control: JSX.Element,
    body?: JSX.Element | null,
  ): JSX.Element => (
    <li
      className={answer === id ? 'brief-review__answer brief-review__answer--selected' : 'brief-review__answer'}
      data-review-answer={id}
      data-selected={answer === id ? 'true' : undefined}
      onClick={() => setAnswer(id)}
    >
      <kbd className="brief-review__key">{keyCap}</kbd>
      <div className="brief-review__answer-main">
        <strong>{title}</strong>
        {answer === id && body ? body : text ? <span className="brief-review__answer-text">{text}</span> : null}
      </div>
      {control}
    </li>
  );
  return (
    <article className="brief-review__card" aria-label={`Who is ${item.identifier}?`} data-testid="review-card">
      <header className="brief-review__card-head">
        <span className="brief-pgroups__icon" aria-hidden="true">
          <Icon name="person" size={18} />
        </span>
        <div>
          <h2 className="brief-review__title">Who is {item.identifier}?</h2>
          <p className="brief-review__sub">
            {item.suggestion
              ? `${sourceLabel(item.suggestion.evidence[0]?.source)} suggests the name ${item.suggestion.name} · `
              : ''}
            {item.decided ? 'muted by your choice' : 'now muted as an unknown sender'}
          </p>
        </div>
        <span className="brief-board__count" data-testid="review-position">
          {position} of {total}
        </span>
      </header>
      {item.latest ? (
        <blockquote className="brief-review__quote">
          <p>{item.latest.snippet || 'No preview text.'}</p>
          <footer>
            {sourceLabel(item.latest.source)} · {formatListDate(item.latest.at, false, Date.now())} ·{' '}
            {item.messageCount.toLocaleString()} {item.messageCount === 1 ? 'message' : 'messages'} to you{' '}
            <Link to={'/content/' + encodeURIComponent(item.latest.recordId)}>Open conversation</Link>
          </footer>
        </blockquote>
      ) : null}
      {groupRetry ? (
        <p role="alert" className="brief-people__notice" data-testid="review-group-retry">
          {groupRetry.name} is in People, but the group was not saved.{' '}
          <Button
            variant="ghost"
            size="compact"
            onClick={() =>
              void act(async () => {
                await brief().addContactToGroup(groupRetry.groupId, groupRetry.contactId);
                onDone(`${groupRetry.name} is in People.`, null);
              })
            }
          >
            Retry
          </Button>
        </p>
      ) : null}
      <ul className="brief-review__answers">
        {row(
          'person',
          'A',
          'A person I know',
          'Adds the sender to People with a name.',
          <Button
            ref={(node) => {
              refs.current.person = node;
            }}
            size="compact"
            disabled={busy || answer !== 'person'}
            onClick={() => void addToPeople()}
          >
            Add to People
          </Button>,
          <div className="brief-review__person">
            <input
              aria-label="Contact name"
              className="brief-review__name"
              value={name}
              maxLength={200}
              placeholder="Name"
              onChange={(event) => setName(event.target.value)}
            />
            <select aria-label="Group" value={groupId} onChange={(event) => setGroupId(event.target.value)}>
              <option value="">No group</option>
              {localGroups.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
            {result ? (
              <p className="brief-review__result" data-testid="review-result">
                <LevelMark level={levelOfAttention(result.level)} />
                <span>{result.text}</span>
              </p>
            ) : null}
          </div>,
        )}
        {row(
          'existing',
          'S',
          'Someone I already have',
          'Adds this address or number to that person. Their level applies.',
          target ? (
            <Button
              ref={(node) => {
                refs.current.existing = node;
              }}
              size="compact"
              disabled={busy || answer !== 'existing'}
              onClick={() => void attach()}
            >
              Add to {target.displayName}
            </Button>
          ) : (
            <Button
              ref={(node) => {
                refs.current.existing = node;
              }}
              variant="secondary"
              size="compact"
              onClick={() => setAnswer('existing')}
            >
              Choose a person…
            </Button>
          ),
          <AddPerson
            placeholder="Find the person"
            label="Find the person this sender is"
            exclude={[item.contactId]}
            onPick={(person) => setTarget(person)}
          />,
        )}
        {row(
          'service',
          'V',
          'A service, not a person',
          'Stays muted with the other services.',
          <Button
            ref={(node) => {
              refs.current.service = node;
            }}
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await brief().setContactKind(item.contactId, 'service');
                onDone(`${item.identifier} is marked as a service.`, {
                  kind: 'service',
                  contactId: item.contactId,
                  label: item.identifier,
                });
              })
            }
          >
            Mark as a service
          </Button>,
        )}
        {row(
          'muted',
          'M',
          'Nobody I need to hear from',
          'Stays muted. Brief does not ask about this sender again.',
          <Button
            ref={(node) => {
              refs.current.muted = node;
            }}
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await brief().setContactAttention(item.contactId, 'never');
                // A sender that was muted by choice already keeps that choice: there is nothing to undo.
                onDone(
                  `${item.identifier} stays muted.`,
                  item.decided ? null : { kind: 'muted', contactId: item.contactId, label: item.identifier },
                );
              })
            }
          >
            Keep muted
          </Button>,
        )}
      </ul>
    </article>
  );
}

/** A sender whose suggested name is the name of one Known Contact: the same person, or different people. */
function DuplicateCard({
  item,
  position,
  total,
  onDone,
  onError,
}: {
  item: Extract<PeopleReviewItem, { kind: 'same-person' }>;
  position: number;
  total: number;
  onDone(text: string): void;
  onError(err: unknown): void;
}): JSX.Element {
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="brief-review__card" aria-label="Possibly the same person" data-testid="review-duplicate">
      <header className="brief-review__card-head">
        <span className="brief-pgroups__icon" aria-hidden="true">
          <Icon name="group" size={18} />
        </span>
        <div>
          <h2 className="brief-review__title">
            Is {item.identifier} {item.target.displayName}?
          </h2>
          <p className="brief-review__sub">
            The name {item.suggestion.name} is on a {sourceLabel(item.suggestion.evidence[0]?.source)} record from this
            sender. {item.target.displayName}&apos;s level applies after a link.
          </p>
        </div>
        <span className="brief-board__count">
          {position} of {total}
        </span>
      </header>
      <div className="brief-review__duplicate-actions">
        <Button
          size="compact"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              const preview = await brief().previewContactNameLink(
                item.contactId,
                item.target.contactId,
                item.identity,
              );
              await brief().confirmContactNameLink(preview, true);
              onDone(`${item.identifier} now belongs to ${item.target.displayName}.`);
            })
          }
        >
          The same person
        </Button>
        <Button
          variant="secondary"
          size="compact"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await brief().dismissContactNameSuggestion(item.contactId, item.suggestion.id, item.revision);
              onDone(`${item.identifier} and ${item.target.displayName} stay separate.`);
            })
          }
        >
          Different people
        </Button>
        <Link to={'/contact/' + encodeURIComponent(item.target.contactId)}>Open {item.target.displayName}</Link>
      </div>
    </article>
  );
}
