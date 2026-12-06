/**
 * Shared parts of All contacts › Groups and of the board's cards (restructure-people-three-tabs D3, D5): the Group
 * rows read, a Group's members with Add and Remove, rename and the delete confirmation. Every write is one existing
 * request; an imported Group shows its members and offers no membership control.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { AttentionGroupsView } from '../../../../shared/web/attention';
import { GROUP_NAME_MAX } from '../../../../shared/web/contactManagement.js';
import type { ContactSummary } from '../../../../shared/web/types.js';
import { brief } from '../../lib/brief.js';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged.js';
import { peopleHref } from '../../pages/peopleLocation.js';
import { Avatar } from '../Avatar.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button, IconButton } from '../ui/button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.js';
import { Icon } from '../ui/Icon.js';
import { attentionCellText } from './allContacts.js';
import type { BoardCard } from './attentionBoard.js';

/** Where a Group comes from: Brief, or its source and account. */
export function groupOriginLabel(group: { origin?: string; source?: string; accountKey?: string }): string {
  if (group.origin !== 'imported') return 'Brief';
  const source = group.source === 'apple-contacts' ? 'Apple Contacts' : 'Google Contacts';
  return `${source} · ${group.accountKey ?? ''}`;
}

/** A group's refusal from main in the user's words. */
export function groupError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/name-taken/.test(message)) return 'A group with that name exists.';
  if (/name-required/.test(message)) return 'Give the group a name.';
  if (/name-too-long/.test(message)) return 'Keep the group name to 60 characters.';
  if (/imported|source-owned|read-only/.test(message)) return 'This group is managed at its source.';
  return message;
}

export interface AttentionGroupsState {
  view: AttentionGroupsView | null;
  error: string | null;
  /** Read again; a background read keeps what is shown until the reply. */
  reload(): void;
}

/** Every Group row with its level, count and exceptions, and the column totals; re-read on a Contacts change. */
export function useAttentionGroups(): AttentionGroupsState {
  const [view, setView] = useState<AttentionGroupsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const loaded = useRef(false);
  useEffect(() => {
    let live = true;
    const lane = loaded.current ? 'background' : 'foreground';
    void (async () => {
      const first = await brief(lane).attentionGroups();
      const rows = [...first.rows];
      // Built-in rows come with the first page; later pages add Groups only. Bounded: at most 10 pages.
      for (let cursor = first.nextCursor ?? null, pages = 0; cursor && pages < 10; pages++) {
        const next = await brief(lane).attentionGroups({ cursor });
        rows.push(...next.rows);
        cursor = next.nextCursor ?? null;
      }
      return { ...first, rows, nextCursor: null };
    })().then(
      (next) => {
        if (!live) return;
        loaded.current = true;
        setView(next);
        setError(null);
      },
      (err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [generation]);
  const reload = useCallback(() => setGeneration((n) => n + 1), []);
  useSourceDataChanged(reload);
  return { view, error, reload };
}

/** The scope that All contacts uses for a card's whole membership. */
export function groupScopeHref(card: Pick<BoardCard, 'key' | 'kind'>): string {
  return peopleHref({ tab: 'all', group: card.kind === 'everyone' ? 'none' : card.key });
}

/**
 * A card's first members, Show all, and Add or Remove where the origin permits. `run` performs one write, then the
 * caller reloads; a refusal is the caller's to show.
 */
export function GroupMembers({
  card,
  run,
  detail,
  limit = 3,
}: {
  card: BoardCard;
  run(work: () => Promise<unknown>): Promise<boolean>;
  /** The Groups list shows each member's relationship and personal choice; the board shows the name only. */
  detail: boolean;
  limit?: number;
}): JSX.Element {
  const [members, setMembers] = useState<ContactSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let live = true;
    void brief(generation ? 'background' : 'foreground')
      .listContactsPage({ limit, filter: 'all', group: card.key })
      .then(
        (page) => {
          if (!live) return;
          setMembers(page.items);
          setFailed(false);
        },
        () => {
          if (live) setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [card.key, card.count, limit, generation]);
  useSourceDataChanged(useCallback(() => setGeneration((n) => n + 1), []));
  const remove = (person: ContactSummary): Promise<boolean> =>
    run(() =>
      card.kind === 'favorites'
        ? brief().setChatFavorite({ kind: 'contact', contactId: person.id }, false)
        : brief().removeContactFromGroup(card.key, person.id),
    );
  const add = (person: ContactSummary): Promise<boolean> =>
    run(() =>
      card.kind === 'favorites'
        ? brief().setChatFavorite({ kind: 'contact', contactId: person.id }, true)
        : brief().addContactToGroup(card.key, person.id),
    );
  return (
    <div className="brief-group__members" data-testid="group-members">
      {failed ? (
        <p role="alert" className="brief-group__note">
          Members could not be loaded.{' '}
          <Button variant="ghost" size="compact" onClick={() => setGeneration((n) => n + 1)}>
            Retry
          </Button>
        </p>
      ) : members === null ? (
        <p role="status" className="brief-group__note">
          Loading members…
        </p>
      ) : members.length === 0 ? (
        <p className="brief-group__note">No one is in {card.name} yet.</p>
      ) : (
        <ul className="brief-group__member-list" aria-label={`${card.name} members`}>
          {members.map((person) => {
            const choice =
              detail && person.attention?.explicit
                ? attentionCellText(person.attention, person.displayName).text.replace(' · ', ', ')
                : null;
            return (
              <li key={person.id} className="brief-group__member" data-member-id={person.id}>
                <Avatar name={person.displayName} uri={person.avatarUri} nameKnown={person.nameKnown} size="xs" />
                <Link to={'/contact/' + encodeURIComponent(person.id)} className="brief-group__member-name">
                  {person.displayName}
                </Link>
                {detail ? (
                  <span className="brief-group__member-facts">
                    {[person.relationship, choice].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
                {card.can.removeMember ? (
                  detail ? (
                    <Button
                      variant="ghost"
                      size="compact"
                      className="brief-group__remove"
                      aria-label={`Remove ${person.displayName} from ${card.name}`}
                      onClick={() => void remove(person)}
                    >
                      Remove from group
                    </Button>
                  ) : (
                    <IconButton
                      size="small"
                      label={`Remove ${person.displayName} from ${card.name}`}
                      className="brief-group__remove"
                      onClick={() => void remove(person)}
                    >
                      <Icon name="close" size={16} />
                    </IconButton>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <div className="brief-group__member-tools">
        {card.count > (members?.length ?? 0) ? (
          <Link to={groupScopeHref(card)} className="brief-group__show-all">
            Show all {card.count.toLocaleString()}
          </Link>
        ) : null}
        {card.can.addMember ? (
          <AddPerson
            placeholder={detail ? `Add a person to ${card.name}` : 'Add a person'}
            label={`Add a person to ${card.name}`}
            exclude={members?.map((person) => person.id) ?? []}
            onPick={add}
          />
        ) : null}
      </div>
    </div>
  );
}

/** A search field that offers Known Contacts and hands the chosen one to `onPick`. */
export function AddPerson({
  placeholder,
  label,
  exclude,
  onPick,
  groups,
  icon = 'person_add',
}: {
  placeholder: string;
  icon?: string;
  label: string;
  exclude?: readonly string[];
  onPick(person: ContactSummary): Promise<boolean> | void;
  /** The board's column field also offers Groups by name. */
  groups?: { options: ReadonlyArray<{ key: string; name: string }>; onPick(key: string): void } | undefined;
}): JSX.Element {
  const id = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<ContactSummary[]>([]);
  const text = query.trim();
  useEffect(() => {
    if (!text) {
      setFound([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void brief()
        .listContactsPage({ limit: 6, filter: 'all', query: text })
        .then(
          (page) => {
            if (live) setFound(page.items);
          },
          () => {
            if (live) setFound([]);
          },
        );
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [text]);
  const people = found.filter((person) => !exclude?.includes(person.id));
  const matchedGroups = text
    ? (groups?.options ?? []).filter((group) => group.name.toLocaleLowerCase().includes(text.toLocaleLowerCase()))
    : [];
  const open = text.length > 0;
  return (
    <div className="brief-group__add">
      <label className="brief-group__add-field">
        <Icon name={icon} size={16} />
        <span className="brief-visually-hidden">{label}</span>
        <input
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-options`}
          aria-autocomplete="list"
          aria-label={label}
          placeholder={placeholder}
          value={query}
          maxLength={256}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.stopPropagation();
              setQuery('');
            }
          }}
        />
      </label>
      {open ? (
        <ul id={`${id}-options`} role="listbox" aria-label={label} className="brief-group__options">
          {matchedGroups.map((group) => (
            <li key={`group:${group.key}`} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected="false"
                className="brief-group__option"
                onClick={() => {
                  setQuery('');
                  groups!.onPick(group.key);
                }}
              >
                <Icon name="group" size={16} />
                {group.name}
              </button>
            </li>
          ))}
          {people.map((person) => (
            <li key={person.id} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected="false"
                className="brief-group__option"
                onClick={() => {
                  setQuery('');
                  void onPick(person);
                }}
              >
                <Avatar name={person.displayName} uri={person.avatarUri} nameKnown={person.nameKnown} size="xs" />
                {person.displayName}
              </button>
            </li>
          ))}
          {!people.length && !matchedGroups.length ? (
            <li className="brief-group__note" role="presentation">
              No match.
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/** The inline rename field; Enter saves and Escape cancels. */
export function RenameGroup({
  name,
  onSave,
  onCancel,
}: {
  name: string;
  onSave(next: string): void;
  onCancel(): void;
}): JSX.Element {
  const [value, setValue] = useState(name);
  return (
    <form
      className="brief-group__rename"
      onSubmit={(event) => {
        event.preventDefault();
        const next = value.trim();
        if (next && next !== name) onSave(next);
        else onCancel();
      }}
    >
      <input
        aria-label="Group name"
        value={value}
        maxLength={GROUP_NAME_MAX}
        autoFocus
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <Button type="submit" size="compact">
        Save
      </Button>
      <Button type="button" variant="ghost" size="compact" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

/** Deleting a Group asks first: it removes the Group and its memberships only. */
export function DeleteGroupDialog({
  name,
  count,
  open,
  onOpenChange,
  onDelete,
}: {
  name: string;
  count: number;
  open: boolean;
  onOpenChange(open: boolean): void;
  onDelete(): void;
}): JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="brief-cm-dialog" role="alertdialog" data-testid="delete-group-dialog">
        <div className="brief-cm-dialog__body">
          <div>
            <DialogTitle className="brief-cm-dialog__title">Delete {name}?</DialogTitle>
            <DialogDescription className="brief-cm-dialog__lede">
              The group and its {count.toLocaleString()} {count === 1 ? 'membership' : 'memberships'} are removed. The
              people stay in Brief with their names, their other groups and their records.
            </DialogDescription>
          </div>
        </div>
        <div className="brief-cm-dialog__footer">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onOpenChange(false);
              onDelete();
            }}
          >
            Delete group
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
