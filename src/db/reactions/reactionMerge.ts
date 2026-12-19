/**
 * The user's reaction requests in a message's reaction items (add-emoji-reactions-and-picker D2). The Slack and
 * WhatsApp chat adapters and the two Content detail reads all call withReactionRequests, so a message shows the same
 * chips in Chat and in Content. A frozen Ask copy never passes here.
 *
 * An unresolved request shows at once: an add counts the user in (Slack) or shows the user's own row (WhatsApp, which
 * keeps one own reaction for each message, so a replace hides the stored own row). An unresolved remove marks the
 * item with action `remove`: a Slack chip that other people also use loses the user at once (count less 1, not self,
 * no "You"), and a Slack chip of 1 stays as the pending removal. A WhatsApp own row stays with the mark, and the
 * renderer leaves it out of the count when other people use that emoji. A failed request never changes a count: it
 * marks the matching item, and the detail lists it in
 * `reactionRequests` for the failure line. When a request is deleted, the items are the stored reactions again.
 */
import type { ReactionRequestRow } from './reactionRequests';
import type { ReactionRequestMark, ReactionRequestNote } from '../../shared/web/messageReactions';
import type {
  SlackDetail,
  SlackReactionItem,
  WhatsappDetail,
  WhatsappReactionItem,
} from '../../shared/web/sourceInspection';

function markOf(row: ReactionRequestRow): ReactionRequestMark {
  const state = row.state === 'failed' ? 'failed' : row.state === 'unconfirmed' ? 'unconfirmed' : 'pending';
  return { requestId: row.id, state, action: row.action, ...(row.reason ? { reason: row.reason } : {}) };
}

/** A journal row as the renderer shows it: its mark state, action, reason and emoji. */
export function reactionRequestNote(row: ReactionRequestRow): ReactionRequestNote {
  return { ...markOf(row), emoji: row.emoji };
}

function mergeSlack(
  stored: readonly SlackReactionItem[],
  failed: readonly ReactionRequestRow[],
  unresolved: readonly ReactionRequestRow[],
): SlackReactionItem[] {
  const items = stored.map((item) => ({ ...item }));
  for (const row of failed) {
    const item = items.find((i) => i.emoji === row.emoji);
    if (item) item.request = markOf(row);
  }
  for (const row of unresolved) {
    const request = markOf(row);
    const item = items.find((i) => i.emoji === row.emoji);
    if (row.action === 'remove') {
      if (!item) continue;
      item.request = request;
      // The user leaves a chip that other people also use at once. A chip of 1 stays, marked as a pending removal.
      if (item.self && item.count > 1)
        Object.assign(item, { count: item.count - 1, self: false, by: item.by.filter((name) => name !== 'You') });
    } else if (!item) items.push({ emoji: row.emoji, count: 1, self: true, by: ['You'], request });
    else {
      // A chip the user is already on keeps its count: Slack answers such an add as already done.
      if (!item.self) Object.assign(item, { count: item.count + 1, self: true, by: [...item.by, 'You'] });
      item.request = request;
    }
  }
  return items;
}

function mergeWhatsapp(
  stored: readonly WhatsappReactionItem[],
  failed: readonly ReactionRequestRow[],
  unresolved: readonly ReactionRequestRow[],
): WhatsappReactionItem[] {
  let items = stored.map((item) => ({ ...item }));
  const own = (emoji: string) => items.find((i) => i.self && i.emoji === emoji);
  for (const row of failed) {
    const item = own(row.emoji);
    if (item) item.request = markOf(row);
  }
  for (const row of unresolved) {
    const request = markOf(row);
    if (row.action === 'remove') {
      // The rows are one for each person, so the own row stays and carries the removal mark. MessageReactions
      // leaves it out of the chip's count when other people use that emoji (isUnresolvedRemoval).
      const item = own(row.emoji) ?? items.find((i) => i.self);
      if (item) item.request = request;
      continue;
    }
    items = items.filter((i) => !i.self);
    items.push({ emoji: row.emoji, sender: 'Me', self: true, contact: null, timestamp: row.created_at, request });
  }
  return items;
}

/** The detail with its record's requests merged into its reaction items, and its failed requests listed. */
export function withReactionRequests(
  detail: SlackDetail,
  requests: readonly ReactionRequestRow[] | undefined,
): SlackDetail;
/** A WhatsApp detail keeps its own type, so the chat reader's album and HD links stay required. */
export function withReactionRequests<D extends WhatsappDetail>(
  detail: D,
  requests: readonly ReactionRequestRow[] | undefined,
): D;
export function withReactionRequests(
  detail: SlackDetail | WhatsappDetail,
  requests: readonly ReactionRequestRow[] | undefined,
): SlackDetail | WhatsappDetail {
  if (!requests?.length) return detail;
  const failed = requests.filter((r) => r.state === 'failed');
  const unresolved = requests.filter((r) => r.state !== 'failed');
  const notes = failed.map(reactionRequestNote);
  const withNotes = notes.length ? { reactionRequests: notes } : {};
  if (detail.source === 'slack')
    return { ...detail, reactions: mergeSlack(detail.reactions, failed, unresolved), ...withNotes };
  // A deleted WhatsApp message shows no reactions (D89), and none of the user's either.
  return detail.deleted
    ? { ...detail, ...withNotes }
    : { ...detail, reactions: mergeWhatsapp(detail.reactions, failed, unresolved), ...withNotes };
}
