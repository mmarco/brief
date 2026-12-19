import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { TeamsStore } from '../../../db/teams/store';
import { withTeamsIdentity, type TeamsIdentity } from '../../../connectors/teams/identity';
import { teamsActionSchema, type TeamsAction, type TeamsActionResult } from '../../../shared/web/teamsActions';

export type { TeamsAction } from '../../../shared/web/teamsActions';
const id = z.string().min(1).max(2048);
const ids = z.array(id).refine((values) => new Set(values).size === values.length);
type Outcome = TeamsActionResult;
interface NativeTarget {
  teamId?: string;
  kind: 'direct' | 'group' | 'meeting' | 'channel';
  allowed: boolean;
  conversation: string | null;
  root: string | null;
  message: string | null;
  revision: number | null;
  own: boolean;
  recipients: string[];
  body: string;
  mentions: string[];
  files: string[];
}
export interface TeamsActionPort {
  accountKey: string;
  current: () => boolean;
  identity: () => Promise<TeamsIdentity | null>;
  journal: Pick<TeamsStore, 'accountKey' | 'begin' | 'settle' | 'writableChat' | 'channelTarget'> & {
    ownedChatMessage?: (
      conversation: string,
      message: string,
      revision: number,
      root?: string | null,
    ) => { body: string } | null;
  };
  inspectsOriginal?: true;
  now: () => number;
  inspect: (action: TeamsAction) => Promise<NativeTarget>;
  /** Dispatch at most once. Confirm only from final provider evidence for this exact effect. */
  dispatch: (action: TeamsAction) => Promise<Outcome>;
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const proofSchema = z
  .object({
    version: z.literal(1),
    draftVersion: z.number().int().nonnegative().safe().optional(),
    generation: z.number().int().nonnegative().safe().optional(),
    digest: z.string().length(64),
    kind: z.enum(['start', 'send', 'edit', 'delete', 'reaction', 'read']),
    conversation: id.optional(),
    teamId: id.optional(),
    root: id.nullable().optional(),
    message: id.optional(),
    revision: z.number().int().nonnegative().safe().optional(),
    recipients: ids.optional(),
    bodyHash: z.string().length(64).optional(),
    mentions: ids.optional(),
    files: ids.optional(),
    emoji: id.nullable().optional(),
    read: z.boolean().optional(),
  })
  .strict();
export type TeamsActionProof = z.infer<typeof proofSchema>;
export interface TeamsObservedEffect extends NativeTarget {
  accountKey: string;
  effect: TeamsAction['kind'];
  sentAt?: number;
  deleted?: boolean;
  read?: boolean;
  emoji?: string | null;
  ownReaction?: boolean;
  /** Set only from provider evidence that binds this native effect to the attempt. Never infer it from matching text. */
  correlatedAttempt?: string;
}
function actionProof(action: TeamsAction, digest: string): TeamsActionProof {
  const result: TeamsActionProof = { version: 1, digest, kind: action.kind };
  if ('conversation' in action) result.conversation = action.conversation;
  if ('teamId' in action) result.teamId = action.teamId;
  if ('root' in action) result.root = action.root;
  if ('message' in action) result.message = action.message;
  if ('revision' in action) result.revision = action.revision;
  if ('recipients' in action) result.recipients = action.recipients;
  if ('body' in action) result.bodyHash = hash(action.body);
  if ('mentions' in action) result.mentions = action.mentions;
  if ('files' in action) result.files = action.files;
  if ('emoji' in action) result.emoji = action.emoji;
  if ('read' in action) result.read = action.read;
  return result;
}
function matchesObserved(
  proof: TeamsActionProof,
  accountKey: string,
  attempt: string,
  startedAt: number,
  item: TeamsObservedEffect,
) {
  if (item.accountKey !== accountKey || item.effect !== proof.kind || item.allowed !== true || item.own !== true)
    return false;
  if (item.teamId !== proof.teamId) return false;
  if (proof.teamId === undefined && item.kind === 'channel') return false;
  if (proof.teamId !== undefined && item.kind !== 'channel') return false;
  if (proof.kind === 'start') {
    if (item.conversation === null || item.root !== null || !same(proof.recipients ?? [], [...item.recipients].sort()))
      return false;
    if (item.kind !== (item.recipients.length === 1 ? 'direct' : 'group')) return false;
  } else if (item.conversation !== proof.conversation || item.root !== (proof.root ?? null)) return false;
  if (proof.kind === 'start' || proof.kind === 'send') {
    return (
      item.correlatedAttempt === attempt &&
      item.message !== null &&
      item.revision !== null &&
      item.sentAt !== undefined &&
      item.sentAt >= startedAt &&
      item.body !== undefined &&
      hash(item.body) === proof.bodyHash &&
      same(proof.mentions ?? [], item.mentions) &&
      same(proof.files ?? [], item.files)
    );
  }
  if (proof.kind === 'read') return item.read === proof.read;
  if (item.message !== proof.message || item.revision === null || proof.revision === undefined) return false;
  if (proof.kind === 'edit') return item.revision > proof.revision && hash(item.body) === proof.bodyHash;
  if (proof.kind === 'delete') return item.revision > proof.revision && item.deleted === true;
  return item.revision >= proof.revision && item.ownReaction === true && item.emoji === proof.emoji;
}
function matchesDraft(action: Extract<TeamsAction, { kind: 'start' | 'send' }>, page: NativeTarget) {
  if (page.message !== null || page.body !== action.body) return false;
  if (!action.body.trim() && !action.files.length) return false;
  return same(action.files, page.files) && same(action.mentions, page.mentions);
}

function matchesDestination(action: TeamsAction, page: NativeTarget) {
  if ('teamId' in action) {
    return (
      page.kind === 'channel' &&
      page.teamId === action.teamId &&
      page.conversation === action.conversation &&
      page.root === action.root
    );
  }
  if (page.kind === 'channel' || page.teamId !== undefined || page.root !== null) return false;
  if (action.kind !== 'start') return page.conversation === action.conversation;
  if (page.conversation !== null || !action.recipients.length) return false;
  if (page.kind !== (action.recipients.length === 1 ? 'direct' : 'group')) return false;
  return same(action.recipients, [...page.recipients].sort());
}

function verifyTarget(action: TeamsAction, page: NativeTarget, port: TeamsActionPort) {
  if (page.allowed !== true || !matchesDestination(action, page)) return false;
  if (action.kind === 'start' || action.kind === 'send') return matchesDraft(action, page);
  if (action.kind === 'read') return true;
  if (action.message !== page.message || action.revision !== page.revision) return false;
  if (action.kind === 'reaction') return true;
  if (page.own !== true) return false;
  if (action.kind === 'delete') return true;
  const expected = port.inspectsOriginal
    ? port.journal.ownedChatMessage?.(
        action.conversation,
        action.message,
        action.revision,
        'teamId' in action ? action.root : null,
      )?.body
    : action.body;
  return expected === page.body && !page.mentions.length && !page.files.length;
}

function storedKind(journal: TeamsActionPort['journal'], action: TeamsAction) {
  if (action.kind === 'start') return null;
  if ('teamId' in action) return journal.channelTarget(action) ? 'channel' : null;
  return journal.writableChat(action.conversation);
}

/** Main only. The caller must hold the account lease and authorize the frozen request. */
export async function performTeamsAction(
  port: TeamsActionPort,
  attempt: string,
  request: TeamsAction,
  frozen?: { version: number; generation: number },
): Promise<Outcome> {
  const action = teamsActionSchema.parse(request);
  if (action.kind === 'start') action.recipients.sort();
  for (const field of Object.values(action)) if (Array.isArray(field)) Object.freeze(field);
  Object.freeze(action);
  const held = { provider: 'microsoft', accountKey: port.accountKey } as const;
  const journal = port.journal;
  if (journal.accountKey !== held.accountKey) throw new Error('teams-wrong-account');
  const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
  let journaled = false;
  try {
    const result = await withTeamsIdentity(
      held,
      () => port.identity(),
      () => port.current(),
      async () => {
        const kind = storedKind(journal, action);
        if (action.kind !== 'start' && !kind) throw new Error('teams-read-only');
        const target = await port.inspect(action);
        if ((kind && kind !== target.kind) || !verifyTarget(action, target, port))
          throw new Error('teams-target-mismatch');
        return withTeamsIdentity(
          held,
          () => port.identity(),
          () => port.current(),
          () => {
            if (storedKind(journal, action) !== kind) throw new Error('teams-read-only');
            journal.begin(
              id.parse(attempt),
              action.kind,
              digest,
              port.now(),
              JSON.stringify({
                ...actionProof(action, digest),
                ...(action.kind === 'send' && frozen
                  ? { draftVersion: frozen.version, generation: frozen.generation }
                  : {}),
              }),
            );
            journaled = true;
            return port.dispatch(action);
          },
        );
      },
    );
    if (typeof result === 'object') {
      if (
        action.kind !== 'start' ||
        result.state !== 'confirmed' ||
        result.attempt !== attempt ||
        !id.safeParse(result.conversationId).success ||
        !id.safeParse(result.messageId).success
      )
        return 'uncertain';
      journal.settle(attempt, 'confirmed', port.now());
      return result;
    }
    if (result === 'confirmed' || result === 'refused') journal.settle(attempt, result, port.now());
    return result;
  } catch (error) {
    if (journaled) return 'uncertain';
    // A frozen composer send that failed inspection has no native effect.
    if (action.kind === 'send' && frozen) return 'refused';
    throw error;
  }
}

/** Read-only reconciliation. Unmatched or ambiguous provider evidence leaves the attempt pending. */
export async function reconcileTeamsAttempt(
  port: Pick<TeamsActionPort, 'accountKey' | 'identity' | 'current' | 'now'> & {
    journal: Pick<TeamsStore, 'accountKey' | 'pending' | 'settle'>;
  },
  attempt: string,
  observe: (proof: TeamsActionProof) => Promise<readonly TeamsObservedEffect[]>,
): Promise<'confirmed' | 'uncertain'> {
  if (port.journal.accountKey !== port.accountKey) return 'uncertain';
  const pending = port.journal.pending().find((row) => row.id === attempt);
  if (!pending?.proof) return 'uncertain';
  let raw: unknown;
  try {
    raw = JSON.parse(pending.proof);
  } catch {
    return 'uncertain';
  }
  const parsed = proofSchema.safeParse(raw);
  if (!parsed.success || parsed.data.digest !== pending.digest || parsed.data.kind !== pending.operation)
    return 'uncertain';
  let observed: readonly TeamsObservedEffect[];
  try {
    observed = await withTeamsIdentity(
      { provider: 'microsoft', accountKey: port.accountKey },
      () => port.identity(),
      () => port.current(),
      () => observe(parsed.data),
    );
  } catch {
    return 'uncertain';
  }
  try {
    if (
      !Array.isArray(observed) ||
      observed.filter((item) => matchesObserved(parsed.data, port.accountKey, attempt, pending.updatedAt, item))
        .length !== 1
    )
      return 'uncertain';
  } catch {
    return 'uncertain';
  }
  try {
    port.journal.settle(attempt, 'confirmed', port.now());
    return 'confirmed';
  } catch {
    return 'uncertain';
  }
}
