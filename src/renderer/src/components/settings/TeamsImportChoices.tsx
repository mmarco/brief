import { TEAMS_NOTES_ID } from '../../../../shared/web/teamsSource';
import { useEffect, useRef, useState } from 'react';
import type { TeamsConversation, TeamsView, TeamsImportSettings } from '../../../../shared/web/teamsView';
import { BACKFILL_WINDOW_OPTIONS } from '../../../../shared/web/backfillWindow';
import { brief } from '../../lib/brief';
import type { SettingsActions } from '../../lib/useSettingsActions';
import { Avatar } from '../Avatar';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/button';

/** Local choices for the Teams source. A selection never starts an import. */
export function TeamsImportChoices({
  accountKey,
  actions,
  onSelectionChanged,
  browserCatalog = false,
}: {
  accountKey: string;
  browserCatalog?: boolean;
  actions: Pick<SettingsActions, 'getTeamsImportSettings' | 'setTeamsImportWindow' | 'setTeamsImportChoice'>;
  onSelectionChanged?: ((count: number) => void) | undefined;
}): JSX.Element {
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  const [open, setOpen] = useState(false);
  const activeAccount = useRef(accountKey);
  activeAccount.current = accountKey;
  const [savedSettings, setSettings] = useState<{ account: string; value: TeamsImportSettings } | null>(null);
  const [search, setSearch] = useState({ account: accountKey, text: '' });
  const text = search.account === accountKey ? search.text : '';
  const query = text.trim();
  const [savedPage, setPage] = useState<{ account: string; query: string; value: TeamsView } | null>(null);
  const settings = savedSettings?.account === accountKey ? savedSettings.value : null;
  const page = savedPage?.account === accountKey && savedPage.query === query ? savedPage.value : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { getTeamsImportSettings } = actions;
  useEffect(() => {
    if (!open) return;
    let current = true;
    setBusy(true);
    setError(null);
    const load = () => {
      void Promise.all([
        getTeamsImportSettings(accountKey),
        brief().readTeamsView({ account: accountKey, catalog: 'all', ...(query ? { query } : {}) }),
      ])
        .then(([saved, view]) => {
          if (!current || activeAccount.current !== accountKey) return;
          setSettings({ account: accountKey, value: saved });
          onSelectionChanged?.(saved.selected.length);
          setPage({ account: accountKey, query, value: view });
        })
        .catch(
          () => current && activeAccount.current === accountKey && setError('Saved Teams choices are unavailable.'),
        )
        .finally(() => current && activeAccount.current === accountKey && setBusy(false));
    };
    const timer = query ? window.setTimeout(load, 160) : undefined;
    if (!query) load();
    return () => {
      window.clearTimeout(timer);
      current = false;
    };
  }, [open, accountKey, query, getTeamsImportSettings, onSelectionChanged]);
  const changeWindow = async (days: number): Promise<void> => {
    setBusy(true);
    try {
      const saved = await actions.setTeamsImportWindow(accountKey, days);
      if (activeAccount.current === accountKey) setSettings({ account: accountKey, value: saved });
    } catch {
      if (activeAccount.current === accountKey) setError('The Teams window could not be saved.');
    } finally {
      if (activeAccount.current === accountKey) setBusy(false);
    }
  };
  const changeChoice = async (conversation: string, selected: boolean): Promise<void> => {
    setBusy(true);
    try {
      const saved = await actions.setTeamsImportChoice(accountKey, conversation, selected);
      if (activeAccount.current === accountKey) {
        setSettings({ account: accountKey, value: saved });
        onSelectionChanged?.(saved.selected.length);
      }
    } catch {
      if (activeAccount.current === accountKey) setError('The Teams choice could not be saved.');
    } finally {
      if (activeAccount.current === accountKey) setBusy(false);
    }
  };
  const next = async (): Promise<void> => {
    if (!page?.next) return;
    setError(null);
    setBusy(true);
    try {
      const view = await brief().readTeamsView({
        account: accountKey,
        catalog: 'all',
        after: page.next,
        ...(query ? { query } : {}),
      });
      if (activeAccount.current === accountKey)
        setPage({
          account: accountKey,
          query,
          value: {
            ...view,
            conversations: [
              ...new Map([...page.conversations, ...view.conversations].map((row) => [row.id, row])).values(),
            ],
          },
        });
    } catch {
      if (activeAccount.current === accountKey) setError('The next saved page is unavailable.');
    } finally {
      if (activeAccount.current === accountKey) setBusy(false);
    }
  };
  const savedRows: TeamsConversation[] = page?.conversations.filter((row) => row.account === accountKey) ?? [];
  const rows: TeamsConversation[] = browserCatalog
    ? [
        ...('chat with yourself'.includes(query.toLowerCase())
          ? [{ id: TEAMS_NOTES_ID, name: 'Chat with yourself', kind: 'direct' as const }]
          : []),
        ...savedRows.filter((row) => row.id !== TEAMS_NOTES_ID),
      ]
    : savedRows;
  return (
    <>
      <Button
        type="button"
        size="compact"
        variant="secondary"
        ref={opener}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid={`teams-choose-${accountKey}`}
      >
        Choose chats and channels
      </Button>
      {open && (
        <section
          className="teams-inline-settings"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
          aria-label="Choose conversations"
          data-testid={`teams-choices-${accountKey}`}
        >
          <h3>Choose conversations</h3>
          <p className="settings-note">
            {browserCatalog
              ? 'Choose from saved conversations. With no selection, Import all includes every available chat and channel.'
              : 'Select the chats and channels to import. Teams starts only after you connect it.'}
          </p>
          <div className="teams-inline-toolbar" role="group" aria-label="Teams history window">
            {BACKFILL_WINDOW_OPTIONS.map((option) => (
              <Button
                key={option.days}
                type="button"
                size="compact"
                variant="secondary"
                disabled={busy}
                aria-pressed={settings?.windowDays === option.days}
                onClick={() => void changeWindow(option.days)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <label className="teams-catalog-search">
            <Icon name="search" size={18} />
            <input
              type="search"
              maxLength={150}
              aria-label="Search conversations"
              placeholder="Search conversations"
              value={text}
              disabled={busy && !!page}
              onChange={(event) => setSearch({ account: accountKey, text: event.currentTarget.value })}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          {busy && !page && <p>Loading saved conversations…</p>}
          {page && (
            <>
              {rows.length === 0 && (
                <p>{query ? 'No conversations match this search.' : 'No saved conversations on this page.'}</p>
              )}
              <div className="teams-import-choices__rows" role="group" aria-label="Saved Teams conversations">
                {rows.map((row) => (
                  <label key={row.id}>
                    {row.kind === 'channel' ? (
                      <Icon name={row.private ? 'lock' : 'tag'} size={20} />
                    ) : (
                      <Avatar uri={null} name={row.name} />
                    )}
                    <input
                      type="checkbox"
                      checked={settings?.selected.includes(row.id) ?? false}
                      disabled={busy}
                      onChange={(event) => void changeChoice(row.id, event.target.checked)}
                    />
                    <span>
                      {row.name}
                      <small>
                        {row.kind === 'channel'
                          ? 'Channel'
                          : row.kind === 'direct'
                            ? 'Direct chat'
                            : row.kind === 'group'
                              ? 'Group chat'
                              : 'Meeting chat'}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {page.more && (
                <Button type="button" size="compact" variant="secondary" disabled={busy} onClick={() => void next()}>
                  Show more
                </Button>
              )}
            </>
          )}
          <div className="teams-inline-toolbar">
            <span>{settings?.selected.length ?? 0} selected</span>
            <Button type="button" size="compact" disabled={busy} onClick={close}>
              Done
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
