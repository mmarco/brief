import { useCallback, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/backfillWindow.js';
import { brief } from '../brief.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';

export function useMicrosoftActions(state: SettingsState) {
  const [outlookBackfillDays, setOutlookBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const connectOutlook = useCallback(
    async (accountKey?: string) => {
      await runConnect(state, 'outlook-mail', () =>
        accountKey !== undefined
          ? brief().connectConnector('outlook-mail', { accountKey })
          : brief().connectConnector('outlook-mail', { backfillDays: outlookBackfillDays }),
      );
    },
    [state, outlookBackfillDays],
  );
  return {
    outlookBackfillDays,
    setOutlookBackfillDays,
    connectOutlook,
  };
}
