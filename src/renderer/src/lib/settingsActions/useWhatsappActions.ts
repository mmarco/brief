import { useCallback, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/imessageBackfill.js';
import { brief } from '../brief.js';
import { ipcErrorText } from '../ipcErrorText.js';
import type { SettingsState } from './shared.js';

export function useWhatsappActions(state: SettingsState) {
  const [whatsappBackfillDays, setWhatsappBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  // The user pairs in the Brief-owned Chrome window that Connect opens (add-browser-session-sources D3).
  const connectWhatsapp = useCallback(
    async (accountKey?: string) => {
      state.setBusy(true);
      state.setConnectingId('whatsapp');
      state.setError(null);
      try {
        const result =
          accountKey !== undefined
            ? await brief().connectConnector('whatsapp', { accountKey })
            : await brief().connectConnector('whatsapp', { backfillDays: whatsappBackfillDays });
        if (result.error && result.status !== 'connected') state.setError(result.error);
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        state.setConnectingId(null);
        state.setBusy(false);
      }
    },
    [state, whatsappBackfillDays],
  );
  return { whatsappBackfillDays, setWhatsappBackfillDays, connectWhatsapp };
}
