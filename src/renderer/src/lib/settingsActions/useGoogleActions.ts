import { useCallback, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/backfillWindow.js';
import { brief } from '../brief.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';

export function isGoogleRow(id: string): id is 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive' {
  return id === 'gmail' || id === 'google-calendar' || id === 'google-contacts' || id === 'google-drive';
}

export function useGoogleActions(state: SettingsState) {
  const [gmailBackfillDays, setGmailBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const connectGoogle = useCallback(
    async (
      id: 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive',
      accountKey?: string,
      googlePermissions = false,
    ) => {
      await runConnect(state, id, () =>
        accountKey !== undefined
          ? brief().connectConnector(id, { accountKey, ...(googlePermissions ? { googlePermissions: true } : {}) })
          : id === 'gmail'
            ? brief().connectConnector(id, { backfillDays: gmailBackfillDays })
            : brief().connectConnector(id),
      );
    },
    [state, gmailBackfillDays],
  );
  return {
    gmailBackfillDays,
    setGmailBackfillDays,
    connectGoogle,
  };
}
