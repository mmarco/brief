import type { MeetingSelection } from '../../shared/web/meetingSelection';
/** Ask IPC: validate a question, preserve its context, and start the main-owned run. */
import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import { createEventSender } from './events.js';
import type { DomainHandlers } from './registry.js';
import type { Db } from '../../db/index.js';
import {
  appendUserTurn,
  createChatWithFirstTurn,
  getChatMessage,
  insertAssistantMessage,
  regenerateAnswer,
} from '../../db/ask/chats.js';
import { availableAskContextRecord } from '../../db/source/sourceRetrieval.js';
import { contextSnapshotText } from '../../ask/prompt.js';
import {
  DEFAULT_T1_MODEL,
  resolveAskRoute,
  type AskKeyName,
  type KeyedAskBackend,
  type LlmRoute,
  type RouterEnv,
} from '../../llm/askRoute.js';
import {
  DEFAULT_LLM_SETTINGS,
  DEFAULT_LLMAPI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  type LlmSettings,
} from '../../shared/web/types.js';
import { ASK_KEY_MISSING_CODES } from '../../shared/web/askBackends.js';
import type { AskBackend, AskBackendId, ToolHost } from '../../ask/backends/types.js';
import { createAskRun } from './askRun.js';
import { isContactMention, type ContactMention } from '../../shared/web/contactMention.js';
import { requireMentionContact } from './askContactMention.js';

export { branchTurns, DELTA_BATCH_MS, FLUSH_MS, FLUSH_CHARS } from './askRun.js';
/** The longest a Send waits for its Brief context before asking without it (D4). */
export const CONTEXT_SNAPSHOT_DEADLINE_MS = 3_000;
export interface AskIpcDeps {
  db: () => Db | null | undefined;
  windows: () => BrowserWindow[];
  llmSettings: () => LlmSettings;
  tools: (meetings?: MeetingSelection) => Promise<ToolHost & { releaseAfterRun?: () => Promise<void> }>;
  backend: (id: AskBackendId) => AskBackend;
  /** Ask's keys and model overrides, read on every request (the key store's resolveRouterEnv), so a saved key needs no restart. */
  env: () => RouterEnv;
  /**
   * The newest installed Ollama model that can use tools, from main's cached catalog (no request): the Ollama model
   * when none is saved (simplify-ai-provider-settings D4).
   */
  ollamaAskDefault?: () => string | null;
  /** Reads the Ollama catalog again before a question or Retry is accepted, so the default model is current. */
  refreshOllama?: () => Promise<void>;
  announceChatsChanged: () => void;
  now?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}
/**
 * The selected backend, or why it cannot answer (REV-24): a cloud backend without its own key is refused, never
 * replaced by another backend. A refusal still names the model the user chose, so a run that meets it can record it.
 */
export type AskRouteChoice =
  | { ready: true; route: LlmRoute; backend: AskBackendId }
  | { ready: false; backend: KeyedAskBackend; missingKey: AskKeyName; modelId: string };

export function askRoute(settings: LlmSettings, env: RouterEnv, ollamaDefault: string | null = null): AskRouteChoice {
  const ask = settings.ask ?? DEFAULT_LLM_SETTINGS.ask;
  const result = resolveAskRoute(
    ask.backend,
    ask.models[ask.backend],
    env,
    ask.backend === 'llmapi' ? ask.efforts.llmapi : null,
    ollamaDefault,
  );
  if (result.ready) return { ready: true, route: result.route, backend: result.route.backend };
  const fallbackModels = {
    anthropic: env.BRIEF_LLM_MODEL_T1 ?? DEFAULT_T1_MODEL,
    llmapi: env.BRIEF_LLM_MODEL_LLMAPI ?? DEFAULT_LLMAPI_MODEL,
    openrouter: DEFAULT_OPENROUTER_MODEL,
    openai: DEFAULT_OPENAI_MODEL,
  };
  return { ...result, modelId: ask.models[result.backend] ?? fallbackModels[result.backend] };
}

/** Main's refusal of a question whose selected cloud backend has no key; the message is the refusal code. */
export class AskBackendUnconfiguredError extends Error {
  constructor(readonly backend: KeyedAskBackend) {
    super(ASK_KEY_MISSING_CODES[backend]);
    this.name = 'AskBackendUnconfiguredError';
  }
}

export type AskRequest = keyof ReturnType<typeof createAskIpc>['handlers'];
export function createAskIpc(deps: AskIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (db === null || db === undefined) throw new Error('DB not open');
    return db;
  };
  const { env } = deps;
  const ollamaDefault = (): string | null => deps.ollamaAskDefault?.() ?? null;
  const refuseUnconfigured = (): void => {
    const choice = askRoute(deps.llmSettings(), env(), ollamaDefault());
    if (!choice.ready) throw new AskBackendUnconfiguredError(choice.backend);
  };
  const run = createAskRun({
    db: need,
    send: createEventSender(deps.windows),
    now,
    setTimer: deps.setTimeoutFn ?? setTimeout,
    clearTimer: deps.clearTimeoutFn ?? clearTimeout,
    settings: deps.llmSettings,
    tools: deps.tools,
    backend: deps.backend,
    resolveRoute: (settings) => askRoute(settings, env(), ollamaDefault()),
    announceChatsChanged: deps.announceChatsChanged,
  });
  return { handlers: createHandlers(deps, need, now, run, refuseUnconfigured), abortChat: run.abortChat };
}

type AskRun = ReturnType<typeof createAskRun>;
function createHandlers(
  deps: AskIpcDeps,
  need: () => Db,
  now: () => number,
  run: AskRun,
  refuseUnconfigured: () => void,
) {
  const refuseWhileAnswering = (chatId: string): void => {
    if (run.isAnswering(chatId)) throw new Error('This chat is still answering');
  };
  const startAnswer = (db: Db, userMessageId: string): string => {
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, now());
    deps.announceChatsChanged();
    run.start(assistantMessageId);
    return assistantMessageId;
  };
  return {
    askSend: async (
      _e,
      args: {
        chatId: string | null;
        parentMessageId: string | null;
        question: string;
        contactId?: string | undefined;
        mention?: ContactMention | undefined;
        contextRecordIds?: string[] | undefined;
      },
    ): Promise<{ chatId: string; userMessageId: string; assistantMessageId: string }> => {
      const db = need();
      const question = validQuestion(args?.question);
      // A Contact's page links only the chat its first question creates (add-contact-ask-and-reply D146).
      if (args.contactId !== undefined && args.chatId !== null)
        throw new Error('A Contact link is set only on a new chat');
      await refreshOllama(deps);
      // Before the context read and any row: a refused question leaves no chat, link, turn or request (REV-24).
      refuseUnconfigured();
      // The context read precedes the synchronous answering check and insert.
      if (args.mention && !isContactMention(args.mention, question)) throw new Error('Invalid Contact mention');
      if (args.mention) requireMentionContact(db, args.mention.contactId);
      const baseContext = await readContextSnapshot(deps);
      if (args.mention) requireMentionContact(db, args.mention.contactId);
      const selected = [...new Set(args.contextRecordIds ?? [])];
      if (selected.some((id) => !availableAskContextRecord(db, id)))
        throw new Error('A selected context item is unavailable. Remove it before sending.');
      // Persist identities only. get_record resolves the current permissions and owns evidence and purge at read time.
      const contextSnapshot = selected.length
        ? contextSnapshotText(JSON.stringify({ briefContext: baseContext, selectedRecordIds: selected }))
        : baseContext;
      if (args.chatId !== null) refuseWhileAnswering(args.chatId);
      const { chatId, userMessageId } =
        args.chatId === null || args.parentMessageId === null
          ? createChatWithFirstTurn(
              db,
              { question, contextSnapshot, contactId: args.contactId, mention: args.mention },
              now(),
            )
          : {
              chatId: args.chatId,
              userMessageId: appendUserTurn(
                db,
                {
                  chatId: args.chatId,
                  parentMessageId: args.parentMessageId,
                  question,
                  contextSnapshot,
                  mention: args.mention,
                },
                now(),
              ).userMessageId,
            };
      return { chatId, userMessageId, assistantMessageId: startAnswer(db, userMessageId) };
    },
    askRegenerate: async (_e, args: { userMessageId: string }): Promise<{ assistantMessageId: string }> => {
      const db = need();
      const question = getChatMessage(db, args.userMessageId);
      if (question === null) throw new Error('That question is no longer in this chat');
      await refreshOllama(deps);
      refuseUnconfigured();
      refuseWhileAnswering(question.chatId);
      if (question.contactMention) requireMentionContact(db, question.contactMention.contactId);
      const { assistantMessageId } = regenerateAnswer(db, { userMessageId: args.userMessageId }, now());
      deps.announceChatsChanged();
      run.start(assistantMessageId);
      return { assistantMessageId };
    },
    askCancel: (_e, args: { assistantMessageId: string }): void => run.cancel(args.assistantMessageId),
  } satisfies DomainHandlers;
}

/** Only while Ollama is the vendor; a failed read leaves the last catalog, and the answer then reports Ollama's state. */
async function refreshOllama(deps: AskIpcDeps): Promise<void> {
  if ((deps.llmSettings().ask ?? DEFAULT_LLM_SETTINGS.ask).backend !== 'ollama') return;
  await deps.refreshOllama?.().catch(() => undefined);
}

/**
 * A context failure or deadline leaves the question intact; the model may ask the tool itself.
 *
 * Provenance (retain-deleted-source-records): the snapshot is stored as the question's own text and replayed with it,
 * outside the source-evidence deletion boundary, so it may hold only Brief's aggregate context (accounts, coverage,
 * the user's own labels). A result that reports any record it sent or any record-derived value is never stored: no
 * source evidence can enter a later request by this route.
 */
async function readContextSnapshot(deps: AskIpcDeps): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = (async () => {
    const result = await (await deps.tools()).call('brief_context', {});
    const recordOwned = result.sent.length > 0 || (result.owners ?? []).some((o) => o.recordIds.length > 0);
    return result.ok && !recordOwned ? contextSnapshotText(result.text) : null;
  })();
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), CONTEXT_SNAPSHOT_DEADLINE_MS);
  });
  try {
    return await Promise.race([read, deadline]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    read.catch(() => undefined);
  }
}

function validQuestion(question: unknown): string {
  if (typeof question !== 'string' || question.trim() === '') throw new Error('Ask a question first');
  return question;
}
/** Ids are minted here only for tests that need one before a row exists. */
export const newMessageId = (): string => randomUUID();
