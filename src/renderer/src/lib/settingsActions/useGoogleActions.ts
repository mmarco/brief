import { useCallback, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/backfillWindow.js';
import { brief } from '../brief.js';
import { enableSendingNotice } from '../../../../shared/web/gmailCompose.js';
import { starSyncNotice } from '../../../../shared/web/messageStars.js';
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
  // Enable sending's answer per Gmail account id, shown on that entry only (add-gmail-compose 6.6).
  const [gmailSendingNotices, setGmailSendingNotices] = useState<Readonly<Record<string, string>>>({});
  /**
   * Enable sending: one Google consent for the account's every service. It holds Google's sign-in slot, so the page
   * is busy and offers Cancel meanwhile; a grant re-reads status so the entry says Sending allowed.
   */
  const enableGmailSending = useCallback(
    async (accountId: string, address: string) => {
      state.setBusy(true);
      state.setConnectingId('gmail');
      let notice: string | null;
      try {
        notice = enableSendingNotice(await brief().enableMailSending(accountId), address);
      } catch {
        notice = enableSendingNotice(null, address);
      }
      setGmailSendingNotices((old) => {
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
  // Allow star sync's answer per Gmail account id, shown on that entry only (complete-uat-ws03-chat-threads-stars 4.4).
  const [gmailStarSyncNotices, setGmailStarSyncNotices] = useState<Readonly<Record<string, string>>>({});
  /** Allow star sync: the account's Google consent for gmail.modify, holding the sign-in slot like Enable sending. */
  const allowGmailStarSync = useCallback(
    async (accountId: string, address: string) => {
      state.setBusy(true);
      state.setConnectingId('gmail');
      let notice: string | null;
      try {
        notice = starSyncNotice(await brief().allowStarSync({ accountId }), address);
      } catch {
        notice = starSyncNotice(null, address);
      }
      setGmailStarSyncNotices((old) => {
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
    gmailBackfillDays,
    setGmailBackfillDays,
    connectGoogle,
    gmailSendingNotices,
    enableGmailSending,
    gmailStarSyncNotices,
    allowGmailStarSync,
  };
}
