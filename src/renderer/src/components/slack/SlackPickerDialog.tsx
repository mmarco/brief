/**
 * Which Slack channels Brief imports (add-slack-source, D118). Opens after
 * sign-in, before any history is read, and from Settings at any time. Main
 * ranks the channels (the user's own mentions and messages over the last
 * year, Slack's channel priority, recency) and pre-checks starred ones until
 * the user saves once; the ranking never decides Inbox. An unread catalog is
 * never an empty workspace: the picker says so, offers Try again (main reads
 * the catalog again) and cannot be saved; Check again searches suggestions
 * again, and the picker follows main while either read runs. Every DM and group DM
 * is imported, including later ones, so they are noted, not listed. Saving
 * sends every channel's choice plus the DMs as included; the first (or next)
 * check follows in main. Deselecting keeps what was imported.
 */
import { Button, InlineAction } from '../ui/button.js';
import { brief } from '../../lib/brief.js';
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type ItemProps, type ListProps } from 'react-virtuoso';
import type { SlackPicker, SlackPickerRow } from '../../../../shared/web/slack.js';
import { formatRecordDate } from '../../lib/listDate.js';

/** Channels past this count scroll in a virtualized list (CLAUDE.md: react-virtuoso for any list over 50). */
export const VIRTUALIZE_AFTER = 50;

const isDm = (row: SlackPickerRow): boolean => row.kind === 'im' || row.kind === 'mpim';

/** The facts one channel row shows after its name. Pure, for tests. */
export function channelFacts(row: SlackPickerRow): string[] {
  return [
    row.kind === 'private' ? 'Private' : null,
    row.starred ? 'Starred' : null,
    row.muted ? 'Muted' : null,
    row.archived ? 'Archived' : null,
    row.sectionName,
    row.memberCount !== null
      ? `${row.memberCount.toLocaleString()} ${row.memberCount === 1 ? 'member' : 'members'}`
      : null,
    row.mentions > 0 ? `${row.mentions.toLocaleString()} ${row.mentions === 1 ? 'mention' : 'mentions'} of you` : null,
    row.fromMe > 0 ? `${row.fromMe.toLocaleString()} of your messages` : null,
  ].filter((fact): fact is string => !!fact);
}

/** What saving sends: every channel's choice, and every DM and group DM as included. Pure, for tests. */
export function selectionChoices(
  rows: readonly SlackPickerRow[],
  checked: ReadonlySet<string>,
): Array<{ conversationId: string; selected: boolean }> {
  return rows.map((row) => ({
    conversationId: row.conversationId,
    selected: isDm(row) || checked.has(row.conversationId),
  }));
}

/** One channel: its box, name and facts. */
function ChannelRow({
  row,
  checked,
  disabled,
  onToggle,
}: {
  row: SlackPickerRow;
  checked: boolean;
  disabled: boolean;
  onToggle: (id: string, on: boolean) => void;
}): JSX.Element {
  const facts = channelFacts(row);
  return (
    <label className="slack-picker__row">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onToggle(row.conversationId, e.target.checked)}
        data-testid={`slack-picker-${row.conversationId}`}
      />
      <span className="slack-picker__name">#{row.name}</span>
      {facts.length ? <span className="slack-picker__facts">{facts.join(' · ')}</span> : null}
    </label>
  );
}
/** The virtualized list keeps list semantics: a labelled list of items, each box reachable with Tab. */
const VirtualList = forwardRef<HTMLDivElement, ListProps>((props, ref) => (
  <div {...props} ref={ref} role="list" className="slack-picker__virtual" aria-label="Channels" />
));
VirtualList.displayName = 'SlackPickerList';
const VirtualItem = ({ item: _item, ...props }: ItemProps<SlackPickerRow>): JSX.Element => (
  <div {...props} role="listitem" className="slack-picker__item" />
);

/** How often an open picker re-reads while main is reading Slack for it. */
export const PICKER_POLL_MS = 2_000;

type Load = { state: 'loading' } | { state: 'ready'; picker: SlackPicker } | { state: 'failed' };

export function SlackPickerDialog({
  accountId,
  workspace,
  onClose,
  onSaved,
}: {
  accountId: string;
  workspace: string;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const touched = useRef(false);

  const show = useCallback((picker: SlackPicker): void => {
    setLoad({ state: 'ready', picker });
    // A re-read never overrides what the user already ticked in this dialog.
    if (!touched.current)
      setChecked(new Set(picker.rows.filter((row) => !isDm(row) && row.suggested).map((row) => row.conversationId)));
  }, []);
  const read = useCallback(
    async (lane: 'foreground' | 'background' = 'foreground'): Promise<void> => {
      setLoad((prev) => (prev.state === 'ready' ? prev : { state: 'loading' }));
      try {
        show(await brief(lane).getSlackPicker(accountId));
      } catch {
        setLoad((prev) => (prev.state === 'ready' ? prev : { state: 'failed' }));
      }
    },
    [accountId, show],
  );
  /** Check again (suggestions) or Try again (the catalog): main reads Slack again, then the picker follows it. */
  const refresh = async (part: 'catalog' | 'suggestions'): Promise<void> => {
    try {
      show(await brief().refreshSlackPicker(accountId, part));
    } catch {
      setLoad((prev) => (prev.state === 'ready' ? prev : { state: 'failed' }));
    }
  };
  useEffect(() => {
    void read();
  }, [read]);
  // While main reads the catalog or searches suggestions, follow it until both settle.
  const busy =
    load.state === 'ready' && (load.picker.catalog.state === 'loading' || load.picker.suggestions.state === 'loading');
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => {
      void read(load.state === 'ready' ? 'background' : 'foreground');
    }, PICKER_POLL_MS);
    return () => clearTimeout(timer);
  }, [busy, load, read]);
  // Focus moves in once, when the picker opens; Settings re-renders it with a new onClose on every status poll.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  const escape = useRef({ onClose, saving });
  escape.current = { onClose, saving };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !escape.current.saving) escape.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const rows = load.state === 'ready' ? load.picker.rows : [];
  const catalog = load.state === 'ready' ? load.picker.catalog : null;
  const suggestions = load.state === 'ready' ? load.picker.suggestions : null;
  const listed = catalog?.state === 'ready';
  const channels = useMemo(() => rows.filter((row) => !isDm(row)), [rows]);
  const ims = rows.filter((row) => row.kind === 'im').length;
  const mpims = rows.filter((row) => row.kind === 'mpim').length;
  const needle = filter.trim().toLowerCase();
  const shown = needle ? channels.filter((row) => row.name.toLowerCase().includes(needle)) : channels;
  const toggle = (id: string, on: boolean): void => {
    touched.current = true;
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      const state = await brief().setSlackSelection(accountId, selectionChoices(rows, checked));
      if (state.status === 'error' && state.error) setError(state.error);
      else {
        onSaved();
        onClose();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="explainer-modal__backdrop" role="presentation" data-testid="slack-picker-backdrop">
      <div
        className="explainer-modal slack-dialog slack-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="slack-picker-title"
        data-testid="slack-picker"
      >
        <h2 id="slack-picker-title" className="explainer-modal__title">
          Choose conversations in {workspace}
        </h2>
        <p className="explainer-modal__body" data-testid="slack-picker-dms">
          Every direct message{load.state === 'ready' ? ` (${ims.toLocaleString()})` : ''} and group DM
          {load.state === 'ready' ? ` (${mpims.toLocaleString()})` : ''} is included, and new ones are added on their
          own. Choose the channels to import; the most relevant come first.
        </p>
        {load.state === 'loading' || catalog?.state === 'loading' ? (
          <p className="settings-note" role="status" data-testid="slack-picker-loading">
            Reading your channel list from Slack…
          </p>
        ) : null}
        {load.state === 'failed' ? (
          <p className="settings-failure" role="alert" data-testid="slack-picker-failed">
            Brief could not open this workspace’s picker.{' '}
            <InlineAction type="button" onClick={() => void read()}>
              Try again
            </InlineAction>
          </p>
        ) : null}
        {catalog?.state === 'unavailable' ? (
          <p className="settings-failure" role="alert" data-testid="slack-picker-catalog-unavailable">
            Brief could not read this workspace’s channel list from Slack, so nothing can be chosen yet. This is not an
            empty workspace.{' '}
            <InlineAction
              type="button"

              onClick={() => void refresh('catalog')}
              data-testid="slack-picker-catalog-retry"
            >
              Try again
            </InlineAction>
          </p>
        ) : null}
        {listed && catalog.failedAt ? (
          <p className="settings-note" role="status" data-testid="slack-picker-catalog-stale">
            Brief could not refresh the channel list; this is the list read{' '}
            {catalog.readAt ? formatRecordDate(catalog.readAt, false) : 'earlier'}.{' '}
            <InlineAction
              type="button"

              onClick={() => void refresh('catalog')}
              data-testid="slack-picker-catalog-retry"
            >
              Try again
            </InlineAction>
          </p>
        ) : null}
        {listed && suggestions?.state === 'loading' ? (
          <p className="settings-note" role="status" data-testid="slack-picker-suggestions-loading">
            Ranking channels by your own messages and mentions…
          </p>
        ) : null}
        {listed && suggestions?.state === 'unavailable' ? (
          <p className="settings-note" role="status" data-testid="slack-picker-no-suggestions">
            Suggestions from your own messages and mentions could not be read from Slack. Channels are listed from your
            workspace’s list, with starred ones checked.{' '}
            <InlineAction
              type="button"

              onClick={() => void refresh('suggestions')}
              data-testid="slack-picker-refresh"
            >
              Check again
            </InlineAction>
          </p>
        ) : null}
        {listed ? (
          <>
            {channels.length > 8 ? (
              <label className="slack-picker__filter">
                <span>Filter channels</span>
                <input
                  type="search"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  data-testid="slack-picker-filter"
                />
              </label>
            ) : null}
            {!channels.length ? (
              <p className="settings-note">You are in no channels in this workspace yet.</p>
            ) : shown.length > VIRTUALIZE_AFTER ? (
              <Virtuoso
                className="slack-picker__list"
                style={{ height: 320 }}
                data={shown}
                data-testid="slack-picker-list"
                components={{ List: VirtualList, Item: VirtualItem }}
                computeItemKey={(_i, row) => row.conversationId}
                itemContent={(_i, row) => (
                  <ChannelRow row={row} checked={checked.has(row.conversationId)} disabled={saving} onToggle={toggle} />
                )}
              />
            ) : (
              <ul className="slack-picker__list" aria-label="Channels" data-testid="slack-picker-list">
                {shown.map((row) => (
                  <li key={row.conversationId}>
                    <ChannelRow
                      row={row}
                      checked={checked.has(row.conversationId)}
                      disabled={saving}
                      onToggle={toggle}
                    />
                  </li>
                ))}
              </ul>
            )}
            <p className="settings-note" data-testid="slack-picker-count">
              {checked.size.toLocaleString()} of {channels.length.toLocaleString()} channels chosen. A channel you
              uncheck stops importing; what Brief already imported stays.
            </p>
          </>
        ) : null}
        {error ? (
          <p className="settings-failure" role="alert">
            {error}
          </p>
        ) : null}
        <div className="explainer-modal__actions">
          <Button
            type="button"
            ref={closeRef}
            variant="secondary"
            className="explainer-modal__secondary"
            onClick={onClose}
            disabled={saving}
            data-testid="slack-picker-close"
          >
            Not now
          </Button>
          <Button
            type="button"
            variant="default"
            className="explainer-modal__primary"
            onClick={() => void save()}
            disabled={saving || !listed}
            data-testid="slack-picker-save"
          >
            {saving ? 'Saving…' : 'Import these'}
          </Button>
        </div>
      </div>
    </div>
  );
}
