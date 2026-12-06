/**
 * People › Attention rules › People and groups (restructure-people-three-tabs D3-D5): three columns, one per level.
 * Each Group and built-in set is a card in the column of its level; each column lists the people with a personal
 * choice. This board is the one place in People that changes a level. Every action is one existing write, reported
 * with Undo by the caller. Manage attention shows a person as a temporary record that saves nothing until the user
 * moves the person or keeps the level.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ATTENTION_LABELS,
  ATTENTION_LEVELS,
  levelOfAttention,
  type AttentionLevel,
} from '../../../../shared/web/attention';
import type { PeopleReviewCounts } from '../../../../shared/web/peopleReview';
import type { ContactSummary } from '../../../../shared/web/types.js';
import { brief } from '../../lib/brief.js';
import { refreshPeopleReviewCount } from '../../lib/usePeopleReviewCount.js';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged.js';
import { peopleHref, type PeopleFocus } from '../../pages/peopleLocation.js';
import { Avatar } from '../Avatar.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button, IconButton } from '../ui/button.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.js';
import { Icon } from '../ui/Icon.js';
import { AttentionSourceTooltip } from './AttentionSourceTooltip.js';
import { boardColumns, temporaryRecord, type BoardCard, type BoardChange } from './attentionBoard.js';
import {
  AddPerson,
  DeleteGroupDialog,
  GroupMembers,
  RenameGroup,
  groupError,
  useAttentionGroups,
} from './groupParts.js';

const people = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;
/** The Review tab opened on one sender. */
export const reviewItemHref = (contactId: string): string =>
  `${peopleHref({ tab: 'review' })}&item=${encodeURIComponent(`contact:${contactId}`)}`;

/** Move ▾: the three levels with a mark on the current one. */
export function LevelMenu({
  name,
  current,
  onChoose,
}: {
  name: string;
  current: AttentionLevel;
  onChoose(level: AttentionLevel): void;
}): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="compact" aria-label={`Move ${name}`} className="brief-board__move">
          <span>Move</span>
          <Icon name="expand_more" size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label={`Move ${name} to`}>
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(value) => {
            if (value !== current) onChoose(value as AttentionLevel);
          }}
        >
          {ATTENTION_LEVELS.map((level) => (
            <DropdownMenuRadioItem key={level} value={level} className="brief-people__menu-item">
              <span className="brief-people__menu-label">{ATTENTION_LABELS[level]}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface Temporary {
  id: string;
  name: string;
  avatarUri: string | null;
  level: AttentionLevel;
  others: [AttentionLevel, AttentionLevel];
}

export function AttentionBoard({
  toolbarStart,
  notice,
  focus,
  review,
  onFocus,
  onSaved,
  onMessage,
}: {
  /** The People and groups | Message types toggle, drawn at the start of the board's toolbar. */
  toolbarStart: ReactNode;
  /** The line that reports the latest change, drawn above the columns. */
  notice: ReactNode;
  focus: PeopleFocus | null;
  review: PeopleReviewCounts | null;
  /** Set or clear the item Manage attention opened; it lives in the address. */
  onFocus(next: PeopleFocus | null): void;
  /** One write was saved. `undo` restores the earlier value, or refuses when the target changed again. */
  onSaved(change: BoardChange, undo: () => Promise<string | null>): void;
  /** A line for the notice bar that is not a saved change. */
  onMessage(message: { text: string; back?: boolean } | null): void;
}): JSX.Element {
  const groups = useAttentionGroups();
  const [chosenVersion, setChosenVersion] = useState(0);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [highlight, setHighlight] = useState<string | null>(null);
  const [temporary, setTemporary] = useState<Temporary | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<BoardCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const columns = groups.view ? boardColumns(groups.view) : null;
  const cards = columns ? Object.values(columns).flat() : [];
  const reloadAll = useCallback((): void => {
    groups.reload();
    setChosenVersion((n) => n + 1);
    refreshPeopleReviewCount();
  }, [groups.reload]);

  /** Membership, rename and delete: a write with no level change, so no Undo. */
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      setError(null);
      reloadAll();
      return true;
    } catch (err) {
      setError(groupError(err));
      return false;
    }
  };

  const currentChoice = async (contactId: string): Promise<AttentionLevel | null | undefined> => {
    const sources = await brief().contactAttentionSources(contactId);
    if (!sources) return undefined;
    return sources.rows[0]?.source.kind === 'personal' ? sources.level : null;
  };
  const currentGroupLevel = async (key: string): Promise<AttentionLevel | undefined> => {
    for (let cursor: string | null | undefined, pages = 0; pages < 10; pages++) {
      const page = cursor ? await brief().attentionGroups({ cursor }) : await brief().attentionGroups();
      const row = page.rows.find((entry) => entry.id === key);
      if (row) return row.level;
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return undefined;
  };
  const writeGroupLevel = (card: Pick<BoardCard, 'key' | 'kind'>, level: AttentionLevel): Promise<void> =>
    card.kind === 'local' || card.kind === 'imported'
      ? brief().setContactGroupLevel(card.key, levelOfAttention(level))
      : brief().setContactLevelDefaults({ [card.key]: levelOfAttention(level) });

  /** A level change: one write, then the caller reports it with an Undo that never overwrites a newer value. */
  const save = async (change: BoardChange, kind?: BoardCard['kind']): Promise<boolean> => {
    try {
      if (change.target === 'contact') await brief().setContactAttention(change.id, change.after);
      else await writeGroupLevel({ key: change.id, kind: kind ?? 'local' }, change.after);
    } catch (err) {
      setError(groupError(err));
      return false;
    }
    setError(null);
    reloadAll();
    onSaved(change, async () => {
      const now = change.target === 'contact' ? await currentChoice(change.id) : await currentGroupLevel(change.id);
      if (now !== change.after) {
        reloadAll();
        return `${change.name} changed after that, so nothing was undone. The board shows the current state.`;
      }
      if (change.target === 'contact') await brief().setContactAttention(change.id, change.before);
      else await writeGroupLevel({ key: change.id, kind: kind ?? 'local' }, change.before);
      reloadAll();
      return null;
    });
    return true;
  };

  // Manage attention: show the person where they are now, and save nothing.
  const focusKey = focus ? `${focus.kind}:${focus.id}` : null;
  const levelsKey = groups.view ? groups.view.rows.map((row) => `${row.id}=${row.level}`).join('|') : null;
  const message = useRef(onMessage);
  message.current = onMessage;
  const clearFocus = useRef(onFocus);
  clearFocus.current = onFocus;
  // The focus the notice was posted for: a re-read after a level change moves the record and posts nothing, so the
  // notice of a saved change keeps its text and its Undo.
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!focus || levelsKey === null) {
      if (!focus) announced.current = null;
      setTemporary(null);
      return;
    }
    if (focus.kind === 'group') {
      setOpen((current) => new Set(current).add(focus.id));
      setHighlight(`group:${focus.id}`);
      setTemporary(null);
      return;
    }
    let live = true;
    void Promise.all([brief().contactAttentionSources(focus.id), brief().getContact(focus.id)]).then(
      ([sources, contact]) => {
        if (!live) return;
        const record = temporaryRecord(sources && contact ? sources : null);
        if (record === 'missing') {
          setTemporary(null);
          message.current({ text: 'That person is no longer in People.', back: true });
          clearFocus.current(null);
        } else if (record === 'existing') {
          setTemporary(null);
          setHighlight(`contact:${focus.id}`);
        } else {
          setTemporary({ id: focus.id, name: contact!.displayName, avatarUri: contact!.avatarUri, ...record });
          if (announced.current !== focusKey) {
            announced.current = focusKey;
            message.current({
              text: `${contact!.displayName} is shown in the current column. Nothing is saved yet.`,
              back: true,
            });
          }
        }
      },
      () => {
        if (live) setTemporary(null);
      },
    );
    return () => {
      live = false;
    };
    // The levels key re-reads the record when a Group or default moves, so the record follows the current column.
  }, [focusKey, levelsKey]);

  const decide = async (level: AttentionLevel): Promise<void> => {
    if (!temporary) return;
    const person = temporary;
    const saved = await save({ target: 'contact', id: person.id, name: person.name, before: null, after: level });
    if (!saved) return;
    setTemporary(null);
    setHighlight(`contact:${person.id}`);
    onFocus(null);
  };

  const addToColumn = async (person: ContactSummary, level: AttentionLevel): Promise<boolean> => {
    const before = await currentChoice(person.id);
    if (before === undefined || before === level) return false;
    const saved = await save({ target: 'contact', id: person.id, name: person.displayName, before, after: level });
    if (saved) setHighlight(`contact:${person.id}`);
    return saved;
  };

  const toggle = (key: string): void =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="brief-board" data-testid="attention-board">
      <div className="brief-people__toolbar brief-people__toolbar--tabs brief-board__toolbar">
        {toolbarStart}
        <span className="brief-board__search">
          <AddPerson
            icon="search"
            placeholder="Find a person or group"
            label="Find a person or group"
            onPick={(person) => onFocus({ kind: 'contact', id: person.id })}
            groups={{
              options: cards.map((card) => ({ key: card.key, name: card.name })),
              onPick: (key) => onFocus({ kind: 'group', id: key }),
            }}
          />
        </span>
      </div>
      <p className="brief-people__intro brief-board__intro">
        Every person lands in one column. A choice on one person beats their groups. In two groups, the more attentive
        group wins.
      </p>
      {notice}
      {error ? (
        <p role="alert" className="brief-people__notice" data-testid="attention-board-error">
          {error}
        </p>
      ) : null}
      {groups.error ? (
        <p role="status" className="brief-people__notice">
          Priority rules could not be loaded.{' '}
          <Button variant="ghost" size="compact" onClick={groups.reload}>
            Retry
          </Button>
        </p>
      ) : null}
      {columns ? (
        <div className="brief-board__columns">
          {ATTENTION_LEVELS.map((level, index) => (
            <section
              key={level}
              className="brief-board__column"
              aria-labelledby={`board-${level}`}
              data-board-column={level}
            >
              <header className="brief-board__column-head">
                <h2 id={`board-${level}`} className="brief-board__column-title">
                  {ATTENTION_LABELS[level]}
                </h2>
                <span className="brief-board__count" data-testid="board-column-count">
                  {groups.view?.levelTotals ? people(groups.view.levelTotals[level]) : ''}
                </span>
              </header>
              {columns[level].map((card) => {
                const expanded = open.has(card.key);
                const marked = highlight === `group:${card.key}`;
                return (
                  <article
                    key={card.key}
                    className={[
                      'brief-board__card',
                      expanded ? 'brief-board__card--open' : '',
                      marked ? 'brief-board__card--marked' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-board-card={card.key}
                    data-highlight={marked ? 'true' : undefined}
                    ref={marked ? (node) => node?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                  >
                    <div className="brief-board__card-head">
                      <button
                        type="button"
                        className="brief-board__card-toggle"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? 'Hide' : 'Show'} ${card.name}`}
                        onClick={() => toggle(card.key)}
                      >
                        <Icon name={expanded ? 'expand_more' : 'chevron_right'} size={18} />
                        {renaming === card.key ? null : (
                          <span className="brief-board__card-name">
                            <strong>{card.name}</strong>
                            {card.label ? <span className="brief-board__card-label"> {card.label}</span> : null}
                          </span>
                        )}
                      </button>
                      {renaming === card.key ? (
                        <RenameGroup
                          name={card.name}
                          onCancel={() => setRenaming(null)}
                          onSave={(next) =>
                            void run(() => brief().renameContactGroup(card.key, next)).then(() => setRenaming(null))
                          }
                        />
                      ) : null}
                      {card.kind === 'unknown' && review?.total ? (
                        <Link to={peopleHref({ tab: 'review' })} className="brief-people__review-link">
                          Review {review.total.toLocaleString()}
                        </Link>
                      ) : null}
                      <span className="brief-board__count">{card.count.toLocaleString()}</span>
                    </div>
                    {expanded ? (
                      <>
                        <GroupMembers card={card} run={run} detail={false} />
                        <div className="brief-board__card-foot">
                          <LevelMenu
                            name={card.name}
                            current={card.level}
                            onChoose={(next) =>
                              void save(
                                { target: 'group', id: card.key, name: card.name, before: card.level, after: next },
                                card.kind,
                              )
                            }
                          />
                          {card.can.rename ? (
                            <IconButton
                              size="compact"
                              label={`Rename ${card.name}`}
                              onClick={() => setRenaming(card.key)}
                            >
                              <Icon name="edit" size={16} />
                            </IconButton>
                          ) : null}
                          {card.can.remove ? (
                            <IconButton size="compact" label={`Delete ${card.name}`} onClick={() => setDeleting(card)}>
                              <Icon name="delete" size={16} />
                            </IconButton>
                          ) : null}
                        </div>
                      </>
                    ) : null}
                  </article>
                );
              })}
              <ChosenBlock
                level={level}
                column={index}
                version={chosenVersion}
                temporary={temporary?.level === level ? temporary : null}
                highlight={highlight}
                onDecide={(next) => void decide(next)}
                onClose={() => {
                  setTemporary(null);
                  onMessage(null);
                  onFocus(null);
                }}
                onMove={(person, next) =>
                  void save({ target: 'contact', id: person.id, name: person.displayName, before: level, after: next })
                }
                onReset={(person) =>
                  void save({ target: 'contact', id: person.id, name: person.displayName, before: level, after: null })
                }
              />
              <AddPerson
                placeholder="Add a person or group"
                label={`Add a person or group to ${ATTENTION_LABELS[level]}`}
                onPick={(person) => addToColumn(person, level)}
                groups={{
                  options: cards
                    .filter((card) => card.level !== level)
                    .map((card) => ({ key: card.key, name: card.name })),
                  onPick: (key) => {
                    const card = cards.find((entry) => entry.key === key);
                    if (card)
                      void save(
                        { target: 'group', id: card.key, name: card.name, before: card.level, after: level },
                        card.kind,
                      );
                  },
                }}
              />
            </section>
          ))}
        </div>
      ) : groups.error ? null : (
        <p role="status" className="brief-people__empty">
          Loading Priority rules…
        </p>
      )}
      {deleting ? (
        <DeleteGroupDialog
          name={deleting.name}
          count={deleting.count}
          open
          onOpenChange={(next) => (next ? undefined : setDeleting(null))}
          onDelete={() => void run(() => brief().deleteContactGroup(deleting.key))}
        />
      ) : null}
    </div>
  );
}

/** One column's people with a personal choice, and the temporary record of Manage attention when it belongs here. */
function ChosenBlock({
  level,
  column,
  version,
  temporary,
  highlight,
  onDecide,
  onClose,
  onMove,
  onReset,
}: {
  level: AttentionLevel;
  column: number;
  version: number;
  temporary: Temporary | null;
  highlight: string | null;
  onDecide(level: AttentionLevel): void;
  onClose(): void;
  onMove(person: ContactSummary, level: AttentionLevel): void;
  onReset(person: ContactSummary): void;
}): JSX.Element | null {
  const [page, setPage] = useState<{ items: ContactSummary[]; total: number; nextCursor: string | null } | null>(null);
  const [all, setAll] = useState(false);
  const [generation, setGeneration] = useState(0);
  const wanted = highlight?.startsWith('contact:') ? highlight.slice('contact:'.length) : null;
  // The first 5 rows, or pages of 50 after Show all. A highlighted person can sit on a later page: the pages are read
  // until that person is listed, at most 20 pages.
  const first = all || wanted ? 50 : 5;
  useEffect(() => {
    let live = true;
    void (async () => {
      const request = { limit: first, filter: 'all' as const, attention: level, explicit: true };
      const lane = page ? 'background' : 'foreground';
      const start = await brief(lane).listContactsPage({ ...request, counts: true });
      const items = [...start.items];
      let cursor = start.nextCursor;
      for (let pages = 1; wanted && cursor && pages < 20 && !items.some((p) => p.id === wanted); pages++) {
        const next = await brief(lane).listContactsPage({ ...request, cursor });
        items.push(...next.items);
        cursor = next.nextCursor;
      }
      return { items, total: start.total ?? items.length, nextCursor: cursor };
    })().then(
      (next) => {
        if (live) setPage(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [level, version, first, wanted, generation]);
  useSourceDataChanged(useCallback(() => setGeneration((n) => n + 1), []));
  const more = (): void => {
    const cursor = page?.nextCursor;
    if (!cursor) return;
    void brief()
      .listContactsPage({ limit: 50, filter: 'all', attention: level, explicit: true, cursor })
      .then(
        (next) =>
          setPage((current) =>
            current && current.nextCursor === cursor
              ? { ...current, items: [...current.items, ...next.items], nextCursor: next.nextCursor }
              : current,
          ),
        () => setGeneration((n) => n + 1),
      );
  };
  const rows = page?.items ?? [];
  const total = page?.total ?? 0;
  if (!temporary && total === 0) return null;
  return (
    <div className="brief-board__chosen" data-chosen-block={level}>
      <div className="brief-board__chosen-head">
        <h3 className="brief-board__chosen-title">Chosen for one person</h3>
        <span className="brief-board__count" data-testid="chosen-count">
          {total.toLocaleString()}
        </span>
      </div>
      {temporary ? (
        <div className="brief-board__temporary" data-testid="temporary-record" data-contact-id={temporary.id}>
          <div className="brief-board__person">
            <Avatar name={temporary.name} uri={temporary.avatarUri} size="xs" round />
            <strong className="brief-board__person-name">{temporary.name}</strong>
            <IconButton size="small" label="Close" onClick={onClose}>
              <Icon name="close" size={16} />
            </IconButton>
          </div>
          <p className="brief-board__unsaved">Not saved yet</p>
          <div className="brief-board__temporary-actions">
            {temporary.others.map((other) => {
              const before = ATTENTION_LEVELS.indexOf(other) < column;
              return (
                <Button key={other} variant="secondary" size="compact" onClick={() => onDecide(other)}>
                  {before ? <Icon name="arrow_back" size={16} /> : null}
                  {ATTENTION_LABELS[other]}
                  {before ? null : <Icon name="arrow_forward" size={16} />}
                </Button>
              );
            })}
          </div>
          <Button variant="ghost" size="compact" onClick={() => onDecide(temporary.level)}>
            <Icon name="push_pin" size={16} />
            Keep at {ATTENTION_LABELS[temporary.level]}
          </Button>
        </div>
      ) : null}
      <ul className="brief-board__chosen-list" aria-label={`Chosen for one person: ${ATTENTION_LABELS[level]}`}>
        {rows.map((person) => {
          const marked = highlight === `contact:${person.id}`;
          return (
            <li
              key={person.id}
              className={marked ? 'brief-board__chosen-row brief-board__chosen-row--marked' : 'brief-board__chosen-row'}
              data-chosen-contact={person.id}
              data-highlight={marked ? 'true' : undefined}
              ref={marked ? (node) => node?.scrollIntoView?.({ block: 'nearest' }) : undefined}
            >
              <div className="brief-board__person">
                <Avatar name={person.displayName} uri={person.avatarUri} nameKnown={person.nameKnown} size="xs" round />
                <Link to={'/contact/' + encodeURIComponent(person.id)} className="brief-board__person-name">
                  {person.displayName}
                </Link>
              </div>
              <div className="brief-board__person-actions">
                <LevelMenu name={person.displayName} current={level} onChoose={(next) => onMove(person, next)} />
                {person.status === 'unknown' ? (
                  <Button asChild variant="ghost" size="compact">
                    <Link to={reviewItemHref(person.id)}>
                      <Icon name="undo" size={16} />
                      Review again
                    </Link>
                  </Button>
                ) : (
                  <AttentionSourceTooltip contactId={person.id} displayName={person.displayName} mode="after-reset">
                    <Button
                      variant="ghost"
                      size="compact"
                      aria-label={`Reset ${person.displayName} to group`}
                      onClick={() => onReset(person)}
                    >
                      <Icon name="undo" size={16} />
                      Reset to group
                    </Button>
                  </AttentionSourceTooltip>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {first === 5 && total > rows.length ? (
        <Button variant="ghost" size="compact" onClick={() => setAll(true)}>
          Show all {total.toLocaleString()}
        </Button>
      ) : page?.nextCursor ? (
        <Button variant="ghost" size="compact" onClick={more}>
          Show 50 more
        </Button>
      ) : null}
    </div>
  );
}
