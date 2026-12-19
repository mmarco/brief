/**
 * Typed Slack acquisition from what the workspace source read
 * (add-slack-source; add-browser-session-sources D14). SQLite and
 * acknowledgment ownership live in the injected driver
 * (src/main/slackSourceDriver.ts); this class never opens brief.db. The walk
 * that reads the workspace runs before it, in the driver.
 *
 * Stream slack-v1, one pass per check:
 *   start ──▶ commit {plan, index 0, after null}   (empty batch)
 *     ▼ for each conversation the driver planned (DMs first):
 *     │   its messages with ts >= since, oldest first, 500 per page ─▶ upserts
 *     │   thread parents' follow state ─▶ ports.threadState (not a record)
 *     │   last page committed ─▶ ports.conversationDone(id, newest ts)
 *     ▼ profiles of the people seen in the profile conversations (every imported one in a
 *       first import or Reimport, else those with messages no profiles pass has covered yet),
 *       plus acquired catalog counterparts/members whose profiles already exist locally,
 *       and the user's own ─▶ card upserts
 *   terminal batch
 *
 * Absence is never deletion (D122): this connector emits no delete mutation.
 * Re-reading the last 7 days (the driver's `since`) re-maps recent messages;
 * an unchanged one makes no revision.
 */
import { bodyDecision } from '../../source/messageBodyRecovery';
import { createHash } from 'node:crypto';
import { slackBroadcastMask } from './chat-mentions';
import { fingerprint } from '../../source/fingerprint';
import { canonical } from '../../source/fingerprint';
import type { Connector, ConnectorInitOptions } from '../types';
import {
  requireSource,
  type JsonValue,
  type SlackConversationKind,
  type SourceEnvelope,
  type SourceMutation,
} from '../../source/contract';
import { mapSlackMessage, mapSlackProfile, slackConversationContext } from './source-mapper';
import type { SlackUserRow } from './rows';
import type { SlackWorkspaceView } from './workspace-source';
import type { SetAsideItem, SetAsideKind } from '../../source/itemErrors';

export const SLACK_SOURCE_STREAM = 'slack-v1';
export const SLACK_PAGE_SIZE = 500;

/** One conversation the driver planned: where its walk starts and what the catalog calls it. */
export interface SlackImportTarget {
  conversationId: string;
  kind: SlackConversationKind;
  name: string;
  /** The oldest Slack ts to import from (the window start, or the last mark less 7 days). */
  since: string;
  /**
   * The walk of this check continued below this point (it wrote messages older than an earlier import of the
   * conversation may have reached): part of the plan, so an import never resumes past what the walk wrote below.
   */
  until?: string;
}

export interface SlackCheckpoint {
  bodyAfter?: string;
  version: 1;
  epoch: string;
  /** A digest of the planned targets: a different plan starts over. */
  plan: string;
  /** The target being imported; `targets.length` means profiles. */
  index: number;
  after: string | null;
  phase: 'messages' | 'profiles' | 'done';
  /** Profile selection digest fences keyset resume when catalog membership changes. */
  profiles?: string;
}

export interface SlackSourcePorts {
  repairBase?(key: string): ReturnType<typeof mapSlackMessage> | undefined;
  bodyState?(conversation: string, ts: string): { body: string; edited_at: number | null } | undefined;
  retryKeys?: ReadonlySet<string>;
  repairAfter?: string;
  progress(): { checkpoint: JsonValue; sequence: number };
  /** A conversation's last page is committed: Brief's walk mark moves to `newest`. */
  conversationDone(conversationId: string, newest: string | null): void;
  /** A thread parent's follow state and read point, as Slack reported them. */
  threadState(conversationId: string, threadTs: string, subscribed: boolean, lastRead: string | null): void;
  /**
   * The conversations whose people the profiles pass delivers: every one Brief
   * has imported messages from during a first import or Reimport, else the
   * ones with messages imported since their last profiles pass (this run's,
   * and an earlier run's that yielded before its pass): their senders'
   * profiles are the ones that can be new or changed. The user's own profile
   * is delivered either way.
   */
  profileConversations(): string[];
  /** Acquired catalog counterparts/members, including conversations with no history. */
  profileUserIds?(): string[];
  /**
   * The keys of the account's set-aside messages (make-source-imports-resilient 9.2): an import that stores one of them
   * restores it. Read once for each run.
   */
  setAsideMessageKeys?(): ReadonlySet<string>;
}
export type SlackReader = Pick<
  SlackWorkspaceView,
  'messagesAfter' | 'files' | 'user' | 'seenUserIds' | 'conversation' | 'setAsideMessages' | 'setAsideRecorded'
>;
export interface SlackSourceOptions {
  reader: SlackReader;
  accountId: string;
  generation: number;
  operationId: string;
  ports: SlackSourcePorts;
  region: string;
  teamId: string;
  selfId: string;
  epoch: string;
  targets: readonly SlackImportTarget[];
  signal?: AbortSignal;
  pageSize?: number;
}

const planOf = (targets: readonly SlackImportTarget[]): string =>
  createHash('sha256')
    .update(
      JSON.stringify(
        targets.map((t) => (t.until ? [t.conversationId, t.since, t.until] : [t.conversationId, t.since])),
      ),
    )
    .digest('hex')
    .slice(0, 32);

function parse(value: JsonValue): SlackCheckpoint | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, JsonValue>;
  if (
    (v.bodyAfter !== undefined && typeof v.bodyAfter !== 'string') ||
    v.version !== 1 ||
    typeof v.epoch !== 'string' ||
    typeof v.plan !== 'string' ||
    typeof v.index !== 'number' ||
    !Number.isSafeInteger(v.index) ||
    !(v.after === null || typeof v.after === 'string') ||
    !(v.phase === 'messages' || v.phase === 'profiles' || v.phase === 'done')
  )
    return null;
  return value as unknown as SlackCheckpoint;
}

export class SlackSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'slack';
  readonly source = 'slack' as const;
  readonly defaultContext = 'work' as const;
  private readonly pageSize: number;
  private readonly users = new Map<string, SlackUserRow | null>();
  private pendingChatMentions: {
    batchId: string;
    facts: Array<{ nativeKey: string; inputHash: string; mask: number }>;
  } | null = null;

  constructor(private readonly options: SlackSourceOptions) {
    this.pageSize = options.pageSize ?? SLACK_PAGE_SIZE;
    requireSource(Number.isSafeInteger(this.pageSize) && this.pageSize > 1, 'invalid-slack-page-size');
  }

  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
  }

  private emit(
    checkpoint: SlackCheckpoint,
    mutations: SourceMutation[],
    terminal = false,
    items: { setAside?: SetAsideItem[]; restored?: Array<{ kind: SetAsideKind; key: string }> } = {},
  ): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    return {
      contractVersion: 1,
      source: 'slack',
      accountId: this.options.accountId,
      streamId: SLACK_SOURCE_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(checkpoint) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...(items.setAside?.length ? { setAside: items.setAside } : {}),
      ...(items.restored?.length ? { restored: items.restored } : {}),
    };
  }

  private committed(emitted: unknown): void {
    requireSource(
      canonical(this.options.ports.progress().checkpoint) === canonical(emitted),
      'slack-uncommitted-delivery',
    );
  }

  /** The driver takes these in the accept loop, after this exact page commits. */
  takeAcceptedChatMentions(envelope: SourceEnvelope): Array<{ nativeKey: string; inputHash: string; mask: number }> {
    const pending = this.pendingChatMentions;
    if (!pending) return [];
    requireSource(pending.batchId === envelope.batchId, 'slack-chat-mention-page-mismatch');
    this.pendingChatMentions = null;
    return pending.facts;
  }

  private user(id: string): SlackUserRow | null {
    if (!this.users.has(id)) this.users.set(id, this.options.reader.user(id));
    return this.users.get(id) ?? null;
  }
  /** The name the profile shows: the display name, else the real name, else the handle name. */
  private userName = (id: string): string | null => {
    const u = this.user(id);
    return u ? (u.display_name ?? u.real_name ?? u.name ?? null) : null;
  };
  private isBot = (id: string): boolean =>
    id.startsWith('B') || (this.user(id)?.is_bot ?? 0) === 1 || (this.user(id)?.is_app ?? 0) === 1;

  private conversationContext(target: SlackImportTarget): { name: string; members: string[] } {
    return slackConversationContext(
      target,
      this.options.reader.conversation(target.conversationId) ?? null,
      this.options.selfId,
      this.userName,
    );
  }

  private channelName = (id: string): string | null => {
    const t = this.options.targets.find((x) => x.conversationId === id);
    return t?.name || this.options.reader.conversation(id)?.name || null;
  };

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const { signal, targets } = this.options;
    const plan = planOf(targets);
    let cp = parse(this.options.ports.progress().checkpoint);
    const bodyAfter = cp?.epoch === this.options.epoch ? cp.bodyAfter : undefined;
    if (!cp || cp.epoch !== this.options.epoch || cp.plan !== plan || cp.phase === 'done')
      cp = {
        ...(bodyAfter ? { bodyAfter } : {}),
        version: 1,
        epoch: this.options.epoch,
        plan,
        index: 0,
        after: null,
        phase: 'messages',
      };
    let emitted: SlackCheckpoint = cp;
    yield this.emit(cp, []);
    this.committed(emitted);
    const setAsideKeys = this.options.ports.setAsideMessageKeys?.() ?? new Set<string>();

    while (cp.phase === 'messages' && cp.index < targets.length) {
      const target = targets[cp.index]!;
      const ctx = this.conversationContext(target);
      let newest: string | null = null;
      for (;;) {
        signal?.throwIfAborted();
        const rows = this.options.reader.messagesAfter(
          target.conversationId,
          target.since,
          cp.after,
          this.options.selfId,
          this.pageSize,
        );
        if (!rows.length) break;
        const deferred: SetAsideItem[] = [];
        const mutations: SourceMutation[] = [];
        const restored: Array<{ kind: SetAsideKind; key: string }> = [];
        const facts: Array<{ nativeKey: string; inputHash: string; mask: number }> = [];
        for (const row of rows) {
          let payload = mapSlackMessage(row, {
            teamId: this.options.teamId,
            selfId: this.options.selfId,
            conversationId: target.conversationId,
            conversationKind: target.kind,
            conversationName: ctx.name,
            members: ctx.members,
            userName: this.userName,
            isBot: this.isBot,
            channelName: this.channelName,
            files: this.options.reader.files(target.conversationId, row.ts),
          });
          if (payload?.type === 'message') {
            // The held view also contains later messages from earlier checks. Only the requested
            // timestamps have fresh evidence during a retry or a repair.
            if (this.options.ports.retryKeys && !this.options.ports.retryKeys.has(payload.nativeKey)) continue;
            const prior = this.options.ports.bodyState?.(target.conversationId, row.ts);
            const old = prior?.edited_at ?? 0;
            const next = payload.editedAt ?? 0;
            const decision = bodyDecision(
              prior?.body,
              payload.body,
              next < old ? 'stale' : next === old ? 'same' : 'newer',
              row.incomplete ? 'incomplete' : payload.body ? 'complete' : 'empty',
              row.structured ? '' : undefined,
            );
            if (decision === 'reject' || decision === 'defer') {
              if (!setAsideKeys.has(payload.nativeKey) || this.options.ports.retryKeys?.has(payload.nativeKey))
                deferred.push({
                  kind: 'message',
                  key: payload.nativeKey,
                  containerKey:
                    row.thread_ts && row.thread_ts !== row.ts
                      ? target.conversationId + '/' + row.thread_ts
                      : target.conversationId,
                  code: 'slack-message-unreadable',
                });
              continue;
            }
            if (prior && old === next && this.options.ports.retryKeys?.has(payload.nativeKey)) {
              const base = this.options.ports.repairBase?.(payload.nativeKey);
              if (
                base?.type !== 'message' ||
                base.teamId !== payload.teamId ||
                base.threadTs !== payload.threadTs ||
                base.sender?.userId !== payload.sender?.userId
              )
                continue;
              payload = {
                ...base,
                body: payload.body,
                bodyStatus: payload.bodyStatus,
                mentionsSelf: payload.mentionsSelf,
              };
            }
            mutations.push({ type: 'upsert', payload });
            // A message that a read set aside before is stored now: it leaves the list in the same commit.
            if (setAsideKeys.has(payload.nativeKey)) restored.push({ kind: 'message', key: payload.nativeKey });
            facts.push({
              nativeKey: payload.nativeKey,
              inputHash: fingerprint(payload),
              mask: slackBroadcastMask(row.text),
            });
          }
          if (row.thread_subscribed !== null && row.thread_ts === row.ts)
            this.options.ports.threadState(
              target.conversationId,
              row.ts,
              row.thread_subscribed === 1,
              row.thread_last_read,
            );
        }
        newest = rows[rows.length - 1]!.ts;
        cp = { ...cp, after: newest };
        const envelope = this.emit((emitted = cp), mutations, false, { restored, setAside: deferred });
        this.pendingChatMentions = { batchId: envelope.batchId, facts };
        yield envelope;
        this.committed(emitted);
        if (rows.length < this.pageSize) break;
      }
      cp = { ...cp, index: cp.index + 1, after: null };
      // The messages of the conversation that the reads could not use are set aside with its last page, and the
      // set-aside ones that a read again did not find leave the list. Neither deletes or marks a record.
      const items = this.options.reader.setAsideMessages?.(target.conversationId) ?? { setAside: [], gone: [] };
      yield this.emit((emitted = cp), [], false, {
        setAside: items.setAside,
        restored: items.gone.map((key) => ({ kind: 'message' as const, key })),
      });
      this.committed(emitted);
      // Recorded once: a later import of the conversation in this worker does not count them again.
      this.options.reader.setAsideRecorded?.(target.conversationId, [
        ...items.setAside.map((item) => item.key),
        ...items.gone,
      ]);
      this.options.ports.conversationDone(target.conversationId, newest);
    }

    if (cp.phase === 'messages') cp = { ...cp, phase: 'profiles', after: null };
    // The seen set is read once per run and paged here by id, after the checkpoint's last one.
    const seen = this.options.reader.seenUserIds(
      this.options.ports.profileConversations(),
      this.options.selfId,
      this.options.ports.profileUserIds?.() ?? [],
    );
    const profiles = createHash('sha256').update(JSON.stringify(seen)).digest('hex');
    if (cp.profiles !== profiles) cp = { ...cp, after: null, profiles };
    const resumeAfter = cp.after;
    let next = resumeAfter === null ? 0 : seen.findIndex((id) => id > resumeAfter);
    if (next < 0) next = seen.length;
    for (;;) {
      signal?.throwIfAborted();
      const page = seen.slice(next, next + this.pageSize);
      if (!page.length) break;
      next += page.length;
      const mutations: SourceMutation[] = [];
      for (const u of page.map((id) => this.user(id)).filter((x): x is SlackUserRow => x !== null)) {
        const payload = mapSlackProfile(u, {
          teamId: this.options.teamId,
          selfId: this.options.selfId,
          region: this.options.region,
        });
        if (payload) mutations.push({ type: 'upsert', payload });
      }
      cp = { ...cp, after: page[page.length - 1]! };
      yield this.emit((emitted = cp), mutations);
      this.committed(emitted);
      if (page.length < this.pageSize) break;
    }
    cp = {
      ...cp,
      phase: 'done',
      ...(this.options.ports.repairAfter ? { bodyAfter: this.options.ports.repairAfter } : {}),
    };
    yield this.emit((emitted = cp), [], true);
  }

  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
