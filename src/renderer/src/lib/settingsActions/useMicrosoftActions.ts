import { useCallback, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/backfillWindow.js';
import { brief } from '../brief.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';
import {
  MICROSOFT_NOT_BUILT_IN,
  MICROSOFT_SIGN_IN_ADMIN_TEXT,
  MICROSOFT_UNAVAILABLE,
} from '../../../../shared/web/microsoft.js';
import { starSyncNotice } from '../../../../shared/web/messageStars.js';

/** Sign-in refusals the Microsoft page states in its own body. */
const PAGE_SHOWN: ReadonlySet<string> = new Set([
  MICROSOFT_SIGN_IN_ADMIN_TEXT,
  MICROSOFT_UNAVAILABLE,
  MICROSOFT_NOT_BUILT_IN,
]);

/** Copies the admin-approval link for the account's tenant, or (null) the organization-wide one for a blocked sign-in. */
export async function copyMicrosoftApprovalLink(accountKey: string | null): Promise<void> {
  const link = await brief().microsoftApprovalLink(accountKey, 'outlook-mail');
  await navigator.clipboard.writeText(link);
}

export function useMicrosoftActions(state: SettingsState) {
  const [outlookBackfillDays, setOutlookBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const connectOutlook = useCallback(
    async (accountKey?: string) => {
      await runConnect(state, 'outlook-mail', async () => {
        const result = await (accountKey !== undefined
          ? brief().connectConnector('outlook-mail', { accountKey })
          : brief().connectConnector('outlook-mail', { backfillDays: outlookBackfillDays }));
        // The Microsoft page shows these itself (with Copy approval link); a page error would repeat them.
        return result.error && PAGE_SHOWN.has(result.error) ? {} : result;
      });
    },
    [state, outlookBackfillDays],
  );
  const copyApprovalLink = useCallback(
    async (accountKey: string | null) => {
      try {
        await copyMicrosoftApprovalLink(accountKey);
      } catch (err) {
        state.setError((err as Error).message);
        throw err;
      }
    },
    [state],
  );
  // Allow star sync's answer per Outlook account id, shown on that entry only (complete-uat-ws03-chat-threads-stars D7).
  const [outlookStarSyncNotices, setOutlookStarSyncNotices] = useState<Readonly<Record<string, string>>>({});
  /** Allow star sync: the account's Microsoft consent for Mail.ReadWrite, holding the sign-in slot like Connect. */
  const allowOutlookStarSync = useCallback(
    async (accountId: string, address: string) => {
      state.setBusy(true);
      state.setConnectingId('outlook-mail');
      let notice: string | null;
      try {
        notice = starSyncNotice(await brief().allowStarSync({ accountId }), address);
      } catch {
        notice = starSyncNotice(null, address);
      }
      setOutlookStarSyncNotices((old) => {
        const { [accountId]: _dropped, ...rest } = old;
        return notice === null ? rest : { ...rest, [accountId]: notice };
      });
      try {
        if (notice === null) await state.refresh();
      } finally {
        state.setConnectingId(null);
        state.setBusy(false);
      }
    },
    [state],
  );
  return {
    outlookBackfillDays,
    setOutlookBackfillDays,
    connectOutlook,
    copyApprovalLink,
    outlookStarSyncNotices,
    allowOutlookStarSync,
  };
}
