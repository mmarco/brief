import { useCallback, useState } from 'react';
import { ipcErrorText } from '../ipcErrorText.js';
import type { SettingsState } from './shared.js';

export function useObsidianActions(state: SettingsState) {
  const [obsidianNotice, setObsidianNotice] = useState<string | null>(null);
  const onObsidian = useCallback(
    async (work: () => Promise<{ error?: string } | void>) => {
      state.setBusy(true);
      state.setConnectingId('obsidian');
      state.setError(null);
      setObsidianNotice(null);
      try {
        const result = await work();
        setObsidianNotice(result && result.error ? result.error : null);
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        state.setConnectingId(null);
        state.setBusy(false);
      }
    },
    [state],
  );
  return { obsidianNotice, onObsidian };
}
