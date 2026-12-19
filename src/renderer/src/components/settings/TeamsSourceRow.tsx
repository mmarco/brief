import { useEffect, useState, useRef } from 'react';
import type { TeamsSourceState } from '../../../../shared/web/teamsSource';
import type { TeamsImportSettings } from '../../../../shared/web/teamsView';
import { teamsAccountAvailability } from '../../lib/microsoftAccountStates';
import { ChatSourceLogo } from '../chat/ChatSourceLogo';
import { StatusMark } from '../StatusMark';
import { Button } from '../ui/button';
import { TeamsImportChoices } from './TeamsImportChoices';

interface Actions {
  getTeamsImportSettings(key: string): Promise<TeamsImportSettings>;
  setTeamsImportWindow(key: string, days: number): Promise<TeamsImportSettings>;
  setTeamsImportChoice(key: string, conversation: string, selected: boolean): Promise<TeamsImportSettings>;
  connectTeams(key: string): Promise<void>;
  pauseTeams(key: string): Promise<void>;
  disconnectTeams(key: string, retention: 'keep' | 'delete'): Promise<void>;
}

export function TeamsSourceRow({
  accountKey,
  accountType,
  source,
  actions,
  disabled,
}: {
  accountKey: string;
  accountType: 'work' | 'personal';
  source: TeamsSourceState | undefined;
  actions: Actions;
  disabled: boolean;
}): JSX.Element {
  const [disconnectKey, setDisconnectKey] = useState<string | null>(null);
  const [retention, setRetention] = useState<'keep' | 'delete'>('keep');
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = () => {
    setDisconnectKey(null);
    opener.current?.focus();
  };
  const disconnecting = disconnectKey === accountKey;
  const [selectedCount, setSelectedCount] = useState(source?.selectedCount ?? 0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => setSelectedCount(source?.selectedCount ?? 0), [source?.selectedCount]);
  useEffect(() => {
    if (!source?.nextCheckAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [source?.nextCheckAt]);
  const status = teamsAccountAvailability({ microsoft: { accountType, tenantDomain: null } }, source, now);
  const state = source?.state ?? 'off';
  const canConnect =
    accountType === 'work' &&
    ['off', 'paused', 'disconnected-retained', 'interrupted', 'reconnect-needed', 'connected'].includes(state);
  const canPause = accountType === 'work' && state === 'importing';
  const canDisconnect = accountType === 'work' && state !== 'off';
  const connectLabel =
    source?.browserCatalog && !selectedCount
      ? 'Import all chats and channels'
      : state === 'reconnect-needed'
        ? 'Reconnect'
        : state === 'connected' || state === 'interrupted'
          ? 'Reimport'
          : 'Connect';
  const close = (retention: 'keep' | 'delete'): void => {
    cancel();
    void actions.disconnectTeams(accountKey, retention);
  };
  return (
    <div className="settings-app settings-app--teams" data-testid={`account-teams-${accountKey}`}>
      <ChatSourceLogo source="teams" size={20} />
      <div className="settings-app__main">
        <div className="settings-app__summary">
          <p className="settings-app__name">Microsoft Teams</p>
          <StatusMark kind={status.kind} testId={`account-teams-${accountKey}-status`}>
            {status.label}
          </StatusMark>
        </div>
        <p className="settings-note">{status.detail}</p>
        {source?.browserCatalog && accountType === 'work' && (
          <p className="settings-note">
            Import all available chats and channels, or choose conversations. Teams may provide only part of the
            history.
          </p>
        )}
        {accountType === 'work' && source?.historyReady === false && (
          <p className="settings-note">
            Import is unavailable until Brief can verify that reading history preserves unread status. Your choices are
            saved.
          </p>
        )}
        {accountType === 'work' && (
          <TeamsImportChoices
            key={accountKey + String(source?.generation) + String(source?.conversationCount)}
            browserCatalog={source?.browserCatalog === true}
            accountKey={accountKey}
            actions={actions}
            onSelectionChanged={setSelectedCount}
          />
        )}
      </div>
      <div className="settings-app__actions">
        {canConnect && (
          <Button
            type="button"
            size="compact"
            variant="secondary"
            disabled={disabled || (!source?.browserCatalog && selectedCount === 0) || source?.historyReady === false}
            onClick={() => void actions.connectTeams(accountKey)}
            data-testid={`connect-teams-${accountKey}`}
          >
            {connectLabel}
          </Button>
        )}
        {canPause && (
          <Button
            type="button"
            size="compact"
            variant="secondary"
            disabled={disabled}
            onClick={() => void actions.pauseTeams(accountKey)}
            data-testid={`pause-teams-${accountKey}`}
          >
            Pause
          </Button>
        )}
        {canDisconnect && (
          <Button
            type="button"
            size="compact"
            variant="secondary"
            disabled={disabled}
            ref={opener}
            aria-expanded={disconnecting}
            onClick={() => {
              setRetention('keep');
              setDisconnectKey(disconnecting ? null : accountKey);
            }}
            data-testid={`disconnect-teams-${accountKey}`}
          >
            Disconnect…
          </Button>
        )}
      </div>
      {disconnecting && canDisconnect && (
        <section
          className="teams-inline-settings"
          aria-label="Disconnect Microsoft Teams"
          data-testid={'teams-disconnect-' + accountKey}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              cancel();
            }
          }}
        >
          <h3>Disconnect Teams</h3>
          <p>Outlook Mail will stay connected. Choose what happens to the Teams data on this device.</p>
          <div className="teams-import-choices__rows" role="radiogroup" aria-label="Imported Teams data">
            {(['keep', 'delete'] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  value={value}
                  checked={retention === value}
                  name={'retention-' + accountKey}
                  onChange={() => setRetention(value)}
                  data-testid={value + '-teams-' + accountKey}
                />
                <span>
                  {value === 'keep' ? 'Keep saved Teams data' : 'Delete saved Teams data'}
                  <small>
                    {value === 'keep'
                      ? 'You can still read saved conversations.'
                      : 'Remove saved messages and local drafts from this device.'}
                  </small>
                </span>
              </label>
            ))}
          </div>
          <div className="teams-inline-toolbar">
            <Button type="button" size="compact" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
            <Button
              type="button"
              size="compact"
              disabled={disabled}
              data-testid={'confirm-disconnect-teams-' + accountKey}
              onClick={() => close(retention)}
            >
              {retention === 'keep' ? 'Disconnect Teams' : 'Disconnect and delete data'}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
