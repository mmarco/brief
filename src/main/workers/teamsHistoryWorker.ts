import type { Db } from '../../db';
import type { TeamsReadPort } from '../../connectors/teams/connector';
import { getTeamsImportSettings } from '../../db/teams/teamsImportSettings';
import { teamsSourceGenerationCurrent } from '../../db/teams/teamsSourceAccounts';
import { TeamsStore } from '../../db/teams/store';
import { runTeamsSource } from '../teamsSourceDriver';
import type { TeamsHistoryWork, TeamsHistoryResult } from './backfill-protocol';

/** Only a receipt-verified leased page may supply a read port. Never open a chat to infer history. */
export async function runTeamsHistoryWorker(
  db: Db,
  work: TeamsHistoryWork,
  signal: AbortSignal,
  reader?: TeamsReadPort,
): Promise<TeamsHistoryResult> {
  const { accountKey, generation, windowDays, browser } = work;
  const selected = new Set(work.selected);
  const current = () => {
    if (
      signal.aborted ||
      browser.account.provider !== 'microsoft' ||
      browser.account.accountKey !== accountKey ||
      !teamsSourceGenerationCurrent(db, accountKey, generation)
    )
      return false;
    const choices = getTeamsImportSettings(db, accountKey);
    return (
      choices.windowDays === windowDays &&
      selected.size > 0 &&
      choices.selected.length === selected.size &&
      choices.selected.every((id) => selected.has(id))
    );
  };
  if (!current()) return { complete: false, errorCode: 'teams-stale-selection' };
  if (!reader) return { complete: false, errorCode: 'teams-read-safety-unverified' };
  const since = new Date(Date.now() - windowDays * 86400000);
  const store = new TeamsStore(db, accountKey);
  const port: TeamsReadPort = {
    identity: async () => {
      const identity = await reader.identity();
      return identity &&
        identity.address.toLowerCase() === work.address.toLowerCase() &&
        identity.tenant === work.tenant
        ? identity
        : null;
    },
    current: () => current() && reader.current(),
    checkpoint: (id) => store.checkpoint(id),
    streams: async (mode) => {
      const streams = await reader.streams(mode, since);
      if (new Set(streams).size !== selected.size || streams.some((id) => !selected.has(id)))
        throw Error('teams-incomplete-page');
      return streams;
    },
    page: async (stream, cursor, mode) => {
      const page = await reader.page(stream, cursor, mode, since);
      const { batch } = page;
      if (
        batch.conversations.some((c) => !selected.has(c.id)) ||
        batch.messages.some((m) => !selected.has(m.conversation)) ||
        [...(batch.accessRestored ?? []), ...(batch.accessLost ?? [])].some((id) => !selected.has(id))
      )
        throw Error('teams-wrong-destination');
      const messages = batch.messages.filter((m) => m.deleted || m.sentAt >= since.getTime());
      return { ...page, batch: { ...batch, messages } };
    },
  };
  try {
    const result = await runTeamsSource(db, accountKey, port, { mode: work.mode ?? 'backfill', since, signal });
    if (!current()) return { complete: false, errorCode: 'teams-stale-selection' };
    return result.yielded ? { complete: false, errorCode: 'teams-partial' } : { complete: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    return {
      complete: false,
      errorCode: [
        'teams-stale-account',
        'teams-throttled',
        'teams-unverified-account',
        'teams-wrong-destination',
        'teams-incomplete-page',
      ].includes(reason)
        ? reason
        : 'teams-history-interrupted',
    };
  }
}
