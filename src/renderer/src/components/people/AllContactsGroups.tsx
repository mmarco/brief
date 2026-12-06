/**
 * People › All contacts › Groups (restructure-people-three-tabs): every Group and built-in set with its people
 * count, origin and level. Members are managed here; a level is shown and never changed: Manage attention opens the
 * board.
 */
import { useState, type ReactNode } from 'react';
import { ATTENTION_LABELS, levelOfAttention } from '../../../../shared/web/attention';
import type { PeopleReviewCounts } from '../../../../shared/web/peopleReview';
import { brief } from '../../lib/brief.js';
import { peopleHref } from '../../pages/peopleLocation.js';
import { NewGroupForm } from '../contacts/NewGroupForm.js';
import { LevelMark } from '../LevelMark.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button, IconButton } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';
import { manageAttentionHref } from './allContacts.js';
import { boardColumns, groupAttentionText, groupFacts, type BoardCard } from './attentionBoard.js';
import { DeleteGroupDialog, GroupMembers, RenameGroup, groupError, useAttentionGroups } from './groupParts.js';

const BUILT_IN_ORDER = ['favorites', 'everyone', 'unknown', 'services'] as const;
const BUILT_IN_ICONS = { favorites: 'star', everyone: 'groups', unknown: 'help', services: 'smart_toy' } as const;

function builtInFacts(card: BoardCard, review: PeopleReviewCounts | null): string {
  const n = card.count.toLocaleString();
  switch (card.kind) {
    case 'favorites':
      return `${n} ${card.count === 1 ? 'person' : 'people'} · anyone you star`;
    case 'everyone':
      return `${n} ${card.count === 1 ? 'person' : 'people'} you know who ${card.count === 1 ? 'is' : 'are'} in no group`;
    case 'unknown':
      return `${n} ${card.count === 1 ? 'sender' : 'senders'}${
        review ? ` · ${review.newSenders.toLocaleString()} wrote to you in the last 30 days.` : ''
      }`;
    default:
      return `${n} ${card.count === 1 ? 'service' : 'services'} · newsletters, bots and notification senders`;
  }
}

export function AllContactsGroups({
  listToggle,
  review,
}: {
  listToggle: ReactNode;
  review: PeopleReviewCounts | null;
}): JSX.Element {
  const groups = useAttentionGroups();
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<BoardCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      setError(null);
      groups.reload();
      return true;
    } catch (err) {
      setError(groupError(err));
      return false;
    }
  };
  const cards = groups.view ? Object.values(boardColumns(groups.view)).flat() : [];
  // The read's own order: local Groups by rank, then imported Groups.
  const rank = new Map((groups.view?.rows ?? []).map((row, index) => [row.id, index]));
  const named = cards
    .filter((card) => card.kind === 'local' || card.kind === 'imported')
    .sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0));
  const builtIn = BUILT_IN_ORDER.map((kind) => cards.find((card) => card.kind === kind)).filter(
    (card): card is BoardCard => card !== undefined,
  );
  const text = query.trim().toLocaleLowerCase();
  const shown = text ? named.filter((card) => card.name.toLocaleLowerCase().includes(text)) : named;
  const toggle = (key: string): void =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const level = (card: BoardCard): JSX.Element => (
    <span className="brief-people__attention" data-testid="group-attention">
      <LevelMark level={levelOfAttention(card.level)} />
      <span>{groupAttentionText(card.row)}</span>
    </span>
  );
  return (
    <>
      <div className="brief-people__toolbar brief-people__toolbar--tabs">
        {listToggle}
        <label className="brief-people__search">
          <Icon name="search" size={16} />
          <span className="sr-only">Search Groups</span>
          <input
            type="search"
            aria-label="Search Groups"
            placeholder="Find a group"
            value={query}
            maxLength={120}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {creating ? (
          <NewGroupForm
            autoFocus
            className="brief-pgroups__new"
            run={(work) => void run(work).then((saved) => (saved ? setCreating(false) : undefined))}
          />
        ) : (
          <Button variant="secondary" size="compact" onClick={() => setCreating(true)}>
            <Icon name="add" size={16} />
            New group
          </Button>
        )}
      </div>
      <p className="brief-people__intro">
        A group collects people. Manage its members here. Its attention level is set in Priority rules.
      </p>
      {error ? (
        <p role="alert" className="brief-people__notice" data-testid="people-groups-error">
          {error}
        </p>
      ) : null}
      {groups.error ? (
        <p role="status" className="brief-people__notice">
          Groups could not be loaded.{' '}
          <Button variant="ghost" size="compact" onClick={groups.reload}>
            Retry
          </Button>
        </p>
      ) : null}
      {groups.view ? (
        <>
          <div className="brief-people__columns brief-pgroups__columns" data-testid="people-groups-columns">
            <span>
              {named.length.toLocaleString()} {named.length === 1 ? 'group' : 'groups'} and {builtIn.length} built in
            </span>
            <span>Attention</span>
            <span />
          </div>
          <ul className="brief-pgroups__list" aria-label="Groups" data-testid="people-groups-list">
            {shown.length === 0 ? (
              <li className="brief-people__empty">
                {named.length ? 'No group matches.' : 'You have no groups yet. Use New group to make one.'}
              </li>
            ) : null}
            {shown.map((card) => {
              const expanded = open.has(card.key);
              return (
                <li key={card.key} className="brief-pgroups__row" data-group-row={card.key}>
                  <div className="brief-pgroups__line">
                    <IconButton
                      size="compact"
                      variant="secondary"
                      label={`${expanded ? 'Hide' : 'Show'} ${card.name} members`}
                      aria-expanded={expanded}
                      onClick={() => toggle(card.key)}
                    >
                      <Icon name={expanded ? 'expand_more' : 'chevron_right'} size={18} />
                    </IconButton>
                    <span className="contact-list__identity">
                      {renaming === card.key ? (
                        <RenameGroup
                          name={card.name}
                          onCancel={() => setRenaming(null)}
                          onSave={(next) =>
                            void run(() => brief().renameContactGroup(card.key, next)).then(() => setRenaming(null))
                          }
                        />
                      ) : (
                        <strong className="contact-list__name">{card.name}</strong>
                      )}
                      <span className="contact-list__metadata">{groupFacts(card.row)}</span>
                    </span>
                    {level(card)}
                    <span className="brief-people__cell-manage">
                      <Button asChild variant="secondary" size="compact" className="brief-people__manage">
                        <Link to={manageAttentionHref({ kind: 'group', id: card.key })}>
                          <Icon name="tune" size={16} />
                          Manage attention
                        </Link>
                      </Button>
                    </span>
                  </div>
                  {expanded ? (
                    <div className="brief-pgroups__open">
                      <GroupMembers card={card} run={run} detail />
                      {card.can.rename || card.can.remove ? (
                        <div className="brief-pgroups__tools">
                          {card.can.rename ? (
                            <Button variant="ghost" size="compact" onClick={() => setRenaming(card.key)}>
                              Rename
                            </Button>
                          ) : null}
                          {card.can.remove ? (
                            <Button variant="ghost" size="compact" onClick={() => setDeleting(card)}>
                              Delete group
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <h2 className="brief-people__columns brief-pgroups__columns brief-pgroups__built-in-title">Built in</h2>
          <ul className="brief-pgroups__list" aria-label="Built in" data-testid="people-groups-built-in">
            {builtIn.map((card) => (
              <li key={card.key} className="brief-pgroups__row" data-group-row={card.key}>
                <div className="brief-pgroups__line">
                  <span className="brief-pgroups__icon" aria-hidden="true">
                    <Icon name={BUILT_IN_ICONS[card.kind as keyof typeof BUILT_IN_ICONS]} size={18} />
                  </span>
                  <span className="contact-list__identity">
                    <strong className="contact-list__name">
                      {card.kind === 'unknown'
                        ? 'Unknown senders'
                        : card.kind === 'everyone'
                          ? 'Everyone else'
                          : card.name}
                    </strong>
                    <span className="contact-list__metadata">
                      {builtInFacts(card, review)}
                      {card.kind === 'unknown' && review?.total ? (
                        <>
                          {' '}
                          <Link to={peopleHref({ tab: 'review' })} className="brief-people__review-link">
                            Review {review.total.toLocaleString()}
                          </Link>
                        </>
                      ) : null}
                    </span>
                  </span>
                  <span className="brief-people__attention" data-testid="group-attention">
                    <LevelMark level={levelOfAttention(card.level)} />
                    <span>{ATTENTION_LABELS[card.level]}</span>
                  </span>
                  <span />
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : groups.error ? null : (
        <p role="status" className="brief-people__empty">
          Loading Groups…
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
    </>
  );
}
