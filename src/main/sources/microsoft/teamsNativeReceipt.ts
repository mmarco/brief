import { readTeamsCache } from '../../../connectors/teams/teamsCache';
import { historyConversation } from '../../../connectors/teams/pages';
import type { Page } from '../../../shared/node/browser-session/attach';
import type { OutlookPrincipal } from '../../../connectors/teams/identity';
import type { TeamsAction } from './teamsActions';

/** The parts of the native action options that one receipt check uses. */
export interface NativeEffectContext {
  page: Page;
  principal: OutlookPrincipal;
  signal: AbortSignal;
  current: () => boolean;
}
type Effect = Extract<TeamsAction, { kind: 'send' | 'edit' | 'delete' }>;
interface Row {
  id: string;
  parent: string | null;
  body: string;
  conversation: string;
  revision: number;
  deleted: boolean;
  own?: boolean | undefined;
}
export function verifiedNativeEffect(action: Effect, rows: Row[], created: string | null) {
  const id = action.kind === 'send' ? created : action.message;
  if (!id) return false;
  const matching = rows.filter(
    (row) =>
      row.id === id &&
      row.conversation === action.conversation &&
      row.parent === ('root' in action ? action.root : null),
  );
  const row = matching[0];
  if (!row?.own || matching.length !== 1) return false;
  if (action.kind !== 'send' && row.revision <= action.revision) return false;
  return action.kind === 'delete' ? row.deleted : !row.deleted && row.body === action.body;
}

/** Observe one click on the leased page. Never repeat a click when verification fails. */
export async function submitNativeEffect(
  options: NativeEffectContext,
  action: Effect,
  click: () => Promise<void>,
): Promise<'confirmed' | 'uncertain'> {
  const { page } = options;
  const current = () => !options.signal.aborted && options.current();
  const receipts: Promise<string | null>[] = [];
  type Response = Awaited<ReturnType<typeof page.waitForResponse>>;
  const observe = (response: Response) => {
    try {
      if (
        action.kind !== 'send' ||
        response.status() !== 201 ||
        response.request().method() !== 'POST' ||
        response.request().frame() !== page.mainFrame() ||
        historyConversation(response.url()) !== action.conversation
      )
        return;
      receipts.push(
        response
          .json()
          .then((raw: unknown) => {
            if (!raw || typeof raw !== 'object') return null;
            const data = raw as Record<string, unknown>;
            const id = data.id ?? data.messageId ?? data.MessageId;
            if (typeof id === 'string' && /^\d+$/.test(id)) return id;
            const time = data.OriginalArrivalTime ?? data.originalarrivaltime;
            if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(time)) return null;
            const ms = Date.parse(time);
            return Number.isSafeInteger(ms) ? String(ms) : null;
          })
          .catch(() => null),
      );
    } catch {
      /* Ignore detached frames. */
    }
  };
  page.on?.('response', observe);
  try {
    await click();
    if (!page.on || !current()) return 'uncertain';
    for (const delay of [1000, 2000, 3000]) {
      await page.waitForTimeout(delay);
      if (!current()) return 'uncertain';
      const created = receipts.length === 1 ? await receipts[0]! : null;
      if (action.kind === 'send' && !created) continue;
      const rows = await readTeamsCache(page, options.principal, [action.conversation], current, 0);
      const target = rows.find((r) => r.conversation.id === action.conversation);
      if (!target || target.conversation.teamId !== ('teamId' in action ? action.teamId : undefined))
        return 'uncertain';
      if (
        verifiedNativeEffect(action, target.messages, created) &&
        current() &&
        (action.kind !== 'send' || receipts.length === 1)
      )
        return 'confirmed';
    }
  } catch {
    /* An accepted action can outlive its response or the page. */
  } finally {
    page.off?.('response', observe);
  }
  return 'uncertain';
}
