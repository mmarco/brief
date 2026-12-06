import { useCallback, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/imessageBackfill.js';
import { brief } from '../brief.js';
import type { SettingsState } from './shared.js';

export function useWhatsappActions(state: SettingsState) {
  const [whatsappBackfillDays, setWhatsappBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const [whatsappPairing, setWhatsappPairing] = useState<{ relink?: string } | null>(null);
  const connectWhatsapp = useCallback(
    async (accountKey?: string) => {
      const relink = accountKey?.replace(/^whatsapp:/, '');
      setWhatsappPairing(relink ? { relink } : {});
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
        state.setError((err as Error).message);
      } finally {
        state.setConnectingId(null);
        state.setBusy(false);
      }
    },
    [state, whatsappBackfillDays],
  );
  return { whatsappBackfillDays, setWhatsappBackfillDays, whatsappPairing, setWhatsappPairing, connectWhatsapp };
}
