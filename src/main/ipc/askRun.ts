import { meetingScopeForQuestion, questionZone } from './askMeetingScope';
import type { MeetingSelection } from '../../shared/web/meetingSelection';
/**
 * Main-owned Ask stream, durable row updates, and per-chat run ownership.
 *
 * The one provider-dispatch owner (retain-deleted-source-records, design Decision 4). Every stored tool result a
 * request carries, from the branch's history or this answer's own calls, is its materialization behind the
 * source-evidence deletion boundary (`materializeAskEvidence`), never the string a tool returned or the branch was read
 * with. The evidence epochs those results were read at are checked immediately before every provider request (the
 * loop's `fence`) and after every tool completion; any change rebuilds every result. So a Delete from Brief accepted
 * after a tool read, between steps, during replay or while a request streams never reaches a LATER request, and a
 * delayed completion cannot write it back (`finishToolCall` consults the same boundary). A request already dispatched
 * is not recalled; generated question and answer prose stays ordinary conversation context.
 */
import type { Db } from '../../db/index.js';
import { availableAskContextRecord } from '../../db/source/sourceRetrieval.js';
import {
  contextSnapshots,
  finishAssistantMessage,
  finishToolCall,
  flushAssistantContent,
  getChat,
  getChatMessage,
  getToolCall,
  insertToolCall,
} from '../../db/ask/chats.js';
import { buildAskTranscript, contactFocusText, replayId, type TranscriptTurn } from '../../ask/prompt.js';
import { contactFocusOf } from '../../db/ask/chatContactLinks.js';
import { areEvidenceEpochsCurrent, materializeAskEvidence } from '../../db/ask/sourceEvidence.js';
import { UNAVAILABLE_TOOL_RESULT } from '../../shared/web/sourceLifecycle.js';
import { ASK_KEY_MISSING_TEXT, type KeyedAskBackendId } from '../../shared/web/askBackends.js';
import type { ToolTranscriptItem } from '../../llm/providers/types.js';
import { extractCitationIds } from '../../shared/web/citations.js';
import { fileCitationId } from '../../shared/web/fileCitation.js';
import { ProviderError } from '../../llm/providers/types.js';
import {
  DEFAULT_LLM_SETTINGS,
  type ChatMessage,
  type ChatView,
  type LlmProviderId,
  type LlmSettings,
} from '../../shared/web/types.js';
import type { AskBackendId, AskEvent, FencedAskBackend, ToolHost } from '../../ask/backends/types.js';
import type { LlmRoute } from '../../llm/askRoute.js';
import type { SendEvent } from './events.js';
import { contactMentionText, requireMentionContact } from './askContactMention.js';

export const DELTA_BATCH_MS = 50;
export const FLUSH_MS = 500;
export const FLUSH_CHARS = 400;

const PROVIDER_OF: Record<AskBackendId, LlmProviderId> = {
  anthropic: 'anthropic',
  llmapi: 'llmapi',
  openrouter: 'openrouter',
  openai: 'openai',
  // Ollama answers on this Mac: the value earlier on-device answers (Bonsai) also carry.
  ollama: 'local',
};

type Timer = ReturnType<typeof setTimeout>;
type RouteChoice = { route: LlmRoute; backend: AskBackendId };
/** What the run owner is handed: the selected backend, or the refusal main gives when it has no key (REV-24). */
type RouteResult =
  | { ready: true; route: LlmRoute; backend: AskBackendId }
  | { ready: false; backend: KeyedAskBackendId; modelId: string };
type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

export interface AskRunDeps {
  db: () => Db;
  send: SendEvent;
  now: () => number;
  setTimer: typeof setTimeout;
  clearTimer: typeof clearTimeout;
  settings: () => LlmSettings;
  tools: (meetings?: MeetingSelection) => Promise<ToolHost & { releaseAfterRun?: () => Promise<void> }>;
  /** Every turn the run owner hands a backend carries the dispatch fence (`FencedAskTurn`). */
  backend: (id: AskBackendId) => FencedAskBackend;
  resolveRoute: (settings: LlmSettings) => RouteResult;
  announceChatsChanged: () => void;
}

interface RunState {
  db: Db;
  id: string;
  chatId: string;
  controller: AbortController;
  choice: RouteChoice;
  /** The selected backend has no key: the run records the refusal and calls no backend (design D4). */
  refused: KeyedAskBackendId | null;
  built: ReturnType<typeof buildAskTranscript>;
  meetings?: MeetingSelection;
  historyRows: Set<string>;
  question: ChatMessage | undefined;
  resolvedMentionId: string | null;
  received: Set<string>;
  text: string;
  pending: string;
  flushed: number;
  batchTimer: Timer | null;
  flushTimer: Timer | null;
  usage: Usage;
  sawUsage: boolean;
  finish: 'stop' | 'length' | 'cancelled';
  notice: 'tool-limit' | null;
  toolSeq: number;
  /** This answer's provider call id → its stored call row. */
  toolRows: Map<string, string>;
  /** Transcript tool-call id (a history replay id or this answer's provider id) → stored call row, once finished. */
  rowOf: Map<string, string>;
  /** Stored calls whose result a request may carry: finished history calls and this answer's completed calls. */
  finishedRows: Set<string>;
  /** Provider ids of results that reached the loop without a stored row: replayed as unavailable (fail closed). */
  unrecorded: Set<string>;
  /** Each finished stored call's materialized result, and the evidence epochs those results were read at. */
  results: Map<string, string>;
  epochs: Map<string, number>;
}

/** The registry stays occupied until the prior stream has fully settled. */
export function createAskRun(deps: AskRunDeps) {
  const running = new Map<string, { chatId: string; controller: AbortController }>();
  let seq = 0;
  const nextSeq = () => ++seq;
  const start = (id: string): void => {
    void runStream(deps, id, running, nextSeq);
  };
  const abortChat = (chatId: string): void => {
    for (const run of running.values()) if (run.chatId === chatId) run.controller.abort();
  };
  const isAnswering = (chatId: string): boolean => [...running.values()].some((run) => run.chatId === chatId);
  const cancel = (id: string): void => {
    running.get(id)?.controller.abort();
  };
  return { start, abortChat, isAnswering, cancel };
}

async function runStream(
  deps: AskRunDeps,
  id: string,
  running: Map<string, { chatId: string; controller: AbortController }>,
  nextSeq: () => number,
): Promise<void> {
  const state = prepareRun(deps, id);
  if (state === null) return;
  running.set(id, { chatId: state.chatId, controller: state.controller });
  let release: (() => Promise<void>) | undefined;
  try {
    if (state.refused !== null) throw new Error(ASK_KEY_MISSING_TEXT[state.refused]);
    const host = await deps.tools(state.meetings);
    release = host.releaseAfterRun;
    if (state.question?.contactMention) {
      state.resolvedMentionId = requireMentionContact(state.db, state.question.contactMention.contactId);
    }
    const events = deps.backend(state.choice.backend).run(
      {
        modelId: state.choice.route.modelId,
        system: state.built.system,
        transcript: state.built.transcript,
        reasoningEffort: state.choice.route.reasoningEffort,
        fence: (transcript) => fenceTranscript(deps, state, transcript, nextSeq),
      },
      host,
      state.controller.signal,
    );
    for await (const event of events) handleEvent(deps, state, event, nextSeq);
    clearTimers(deps, state);
    emitDelta(deps, state, nextSeq);
    settle(deps, state, null, nextSeq);
  } catch (err) {
    clearTimers(deps, state);
    emitDelta(deps, state, nextSeq);
    settle(deps, state, err, nextSeq);
  } finally {
    running.delete(id);
    await release?.();
  }
}

/** A refusal is recorded as the backend and model the user chose, so the saved error says which one cannot answer. */
function routeOf(result: RouteResult): { choice: RouteChoice; refused: KeyedAskBackendId | null } {
  if (result.ready) return { choice: { route: result.route, backend: result.backend }, refused: null };
  const route: LlmRoute = {
    backend: result.backend,
    tier: 1,
    modelId: result.modelId,
    downgradeReason: null,
    reasoningEffort: null,
  };
  return { choice: { route, backend: result.backend }, refused: result.backend };
}

function prepareRun(deps: AskRunDeps, id: string): RunState | null {
  const db = deps.db();
  const assistant = getChatMessage(db, id);
  if (assistant === null) return null;
  const view = getChat(db, assistant.chatId);
  if (view === null) return null;
  const settings = deps.settings();
  const turns = branchTurns(view, id);
  const snapshots = contextSnapshots(
    db,
    turns.map((turn) => turn.message.id),
  );
  for (const turn of turns) turn.contextSnapshot = snapshots.get(turn.message.id) ?? null;
  const history = turns.flatMap((turn) => turn.toolCalls);
  const question = turns.at(-1)?.message;
  const meetings = question
    ? meetingScopeForQuestion(question.content, question.createdAt, questionZone(snapshots.get(question.id)))
    : undefined;
  const historyRows = new Set(history.map((call) => call.id));
  const evidence = materializeAskEvidence(
    db,
    [...historyRows],
    meetings ? { selection: meetings, rows: historyRows } : undefined,
  );
  // A chat asked from a Contact's page names that Contact as it is now, never as stored (D147). One indexed read of
  // one Contact's identities on main: gstack-shortcut(dec-contact-focus-on-main) moves it to the reader if it is slow.
  const focus = question?.contactMention ? null : contactFocusOf(db, assistant.chatId);
  const built = buildAskTranscript({
    systemPrompt: (settings.ask ?? DEFAULT_LLM_SETTINGS.ask).systemPrompt,
    branch: turns,
    results: evidence.results,
    contactFocus: focus ? contactFocusText(focus) : null,
  });
  return {
    db,
    id,
    chatId: assistant.chatId,
    controller: new AbortController(),
    ...routeOf(deps.resolveRoute(settings)),
    built,
    historyRows,
    question,
    ...(meetings ? { meetings } : {}),
    resolvedMentionId: null,
    received: new Set([
      ...built.sentContentIds.map((contentId) => `content:${contentId}`),
      ...(view.files ?? [])
        .filter((file) => turns.some((turn) => turn.message.id === file.messageId))
        .map((file) => file.citationId),
    ]),
    text: '',
    pending: '',
    flushed: 0,
    batchTimer: null,
    flushTimer: null,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    sawUsage: false,
    finish: 'stop',
    notice: null,
    toolSeq: 0,
    toolRows: new Map(),
    rowOf: new Map(history.map((call) => [replayId(call.id), call.id])),
    finishedRows: new Set(history.filter((call) => call.resultText !== null).map((call) => call.id)),
    unrecorded: new Set(),
    results: new Map(evidence.results),
    epochs: new Map(evidence.epochs),
  };
}

/**
 * Materialize every stored call the run may replay again, at the current evidence epochs. A call of this answer whose
 * result changed is announced again, so its live activity drops the evidence too (with its real status).
 */
function rematerialize(deps: AskRunDeps, state: RunState, nextSeq: () => number): void {
  const before = state.results;
  const evidence = materializeAskEvidence(
    state.db,
    [...new Set(state.rowOf.values())],
    state.meetings ? { selection: state.meetings, rows: state.historyRows } : undefined,
  );
  state.results = new Map(evidence.results);
  state.epochs = new Map(evidence.epochs);
  for (const row of state.toolRows.values())
    if (before.has(row) && before.get(row) !== state.results.get(row)) announceTool(deps, state, row, nextSeq);
}

/**
 * The dispatch fence, run by the loop immediately before every provider request: revalidate the evidence epochs
 * (rebuilding every result when one changed), then send each stored call's materialized result in place of what the
 * loop holds. Runner notices that are no stored call (the tool limit) pass unchanged.
 */
function fenceTranscript(
  deps: AskRunDeps,
  state: RunState,
  transcript: readonly ToolTranscriptItem[],
  nextSeq: () => number,
): ToolTranscriptItem[] {
  if (!areEvidenceEpochsCurrent(state.db, state.epochs)) rematerialize(deps, state, nextSeq);
  let latestUser = transcript.length - 1;
  while (latestUser >= 0 && transcript[latestUser]?.role !== 'user') latestUser--;
  return transcript.map((item, index) => {
    if (item.role === 'user') {
      const attached = state.built.attachedQuestions.get(index);
      const content = attached ? attached((id) => availableAskContextRecord(state.db, id)) : item.content;
      if (index === latestUser && state.question?.contactMention && state.resolvedMentionId) {
        return {
          ...item,
          content: `${contactMentionText(state.db, state.question.contactMention.contactId, state.resolvedMentionId)}\n\n${content}`,
        };
      }
      return attached ? { ...item, content } : item;
    }
    if (item.role !== 'tool') return item;
    const row = state.rowOf.get(item.toolCallId);
    if (row === undefined)
      return state.unrecorded.has(item.toolCallId) ? { ...item, content: UNAVAILABLE_TOOL_RESULT } : item;
    if (!state.finishedRows.has(row)) return item;
    const content = state.results.get(row) ?? UNAVAILABLE_TOOL_RESULT;
    return content === item.content ? item : { ...item, content };
  });
}

/** After a completion: its materialized result joins the run's, or everything is rebuilt if any epoch moved. */
function addCompletion(deps: AskRunDeps, state: RunState, row: string, nextSeq: () => number): void {
  const evidence = materializeAskEvidence(state.db, [row]);
  const moved = [...evidence.epochs].some(([id, epoch]) => state.epochs.has(id) && state.epochs.get(id) !== epoch);
  if (moved || !areEvidenceEpochsCurrent(state.db, state.epochs)) {
    rematerialize(deps, state, nextSeq);
    return;
  }
  for (const [id, text] of evidence.results) state.results.set(id, text);
  for (const [id, epoch] of evidence.epochs) state.epochs.set(id, epoch);
}

function handleEvent(deps: AskRunDeps, state: RunState, event: AskEvent, nextSeq: () => number): void {
  switch (event.type) {
    case 'text':
      state.text += event.text;
      state.pending += event.text;
      if (state.batchTimer === null)
        state.batchTimer = deps.setTimer(() => {
          state.batchTimer = null;
          emitDelta(deps, state, nextSeq);
        }, DELTA_BATCH_MS);
      if (state.flushTimer === null) state.flushTimer = deps.setTimer(() => flush(deps, state), FLUSH_MS);
      if (state.text.length - state.flushed >= FLUSH_CHARS) flush(deps, state);
      break;
    case 'tool-call':
      emitDelta(deps, state, nextSeq);
      flush(deps, state);
      startTool(deps, state, event, nextSeq);
      break;
    case 'tool-result':
      finishTool(deps, state, event, nextSeq);
      break;
    case 'usage':
      state.sawUsage = true;
      state.usage.inputTokens += event.inputTokens;
      state.usage.outputTokens += event.outputTokens;
      state.usage.cacheReadTokens += event.cacheReadTokens;
      state.usage.cacheWriteTokens += event.cacheWriteTokens;
      break;
    case 'notice':
      if (event.code === 'tool-limit') state.notice = 'tool-limit';
      break;
    case 'done':
      state.finish = event.finish;
      break;
  }
}

function emitDelta(deps: AskRunDeps, state: RunState, nextSeq: () => number): void {
  if (state.pending.length === 0) return;
  deps.send('onChatDelta', {
    chatId: state.chatId,
    messageId: state.id,
    offset: state.text.length - state.pending.length,
    text: state.pending,
    seq: nextSeq(),
  });
  state.pending = '';
}

function flush(deps: AskRunDeps, state: RunState): void {
  if (state.flushTimer !== null) deps.clearTimer(state.flushTimer);
  state.flushTimer = null;
  if (state.text.length === state.flushed) return;
  flushAssistantContent(state.db, state.id, state.text);
  state.flushed = state.text.length;
}

function clearTimers(deps: AskRunDeps, state: RunState): void {
  if (state.batchTimer !== null) deps.clearTimer(state.batchTimer);
  if (state.flushTimer !== null) deps.clearTimer(state.flushTimer);
  state.batchTimer = null;
  state.flushTimer = null;
}

function announceTool(deps: AskRunDeps, state: RunState, id: string, nextSeq: () => number): void {
  const toolCall = getToolCall(state.db, id);
  if (toolCall)
    deps.send('onChatTool', {
      chatId: state.chatId,
      messageId: state.id,
      toolCall,
      seq: nextSeq(),
    });
}

function startTool(
  deps: AskRunDeps,
  state: RunState,
  event: Extract<AskEvent, { type: 'tool-call' }>,
  nextSeq: () => number,
): void {
  const id = insertToolCall(
    state.db,
    {
      messageId: state.id,
      seq: state.toolSeq++,
      name: event.name,
      arguments: event.args,
    },
    deps.now(),
  );
  state.toolRows.set(event.id, id);
  announceTool(deps, state, id, nextSeq);
}

function finishTool(
  deps: AskRunDeps,
  state: RunState,
  event: Extract<AskEvent, { type: 'tool-result' }>,
  nextSeq: () => number,
): void {
  const id = state.toolRows.get(event.id);
  if (id === undefined) {
    state.unrecorded.add(event.id);
    return;
  }
  // The one completion owner consults the purge boundary under its write lock: nothing deleted is written back.
  finishToolCall(
    state.db,
    {
      toolCallId: id,
      ok: event.ok,
      resultText: event.text,
      sent: event.sent,
      files: event.files ?? [],
      owners: event.owners ?? [],
    },
    deps.now(),
  );
  state.rowOf.set(event.id, id);
  state.finishedRows.add(id);
  addCompletion(deps, state, id, nextSeq);
  for (const record of event.sent) state.received.add(`content:${record.entry.contentId}`);
  for (const file of event.files ?? [])
    state.received.add(fileCitationId(file.evidence.id, file.evidence.revision, file.evidence.page));
  announceTool(deps, state, id, nextSeq);
}

function settle(deps: AskRunDeps, state: RunState, err: unknown | null, nextSeq: () => number): void {
  const aborted = state.controller.signal.aborted;
  const stopped = state.finish === 'cancelled' || aborted;
  const route = state.choice.route;
  const args: Parameters<typeof finishAssistantMessage>[1] = {
    messageId: state.id,
    content: state.text,
    status: err === null ? (stopped ? 'cancelled' : 'complete') : aborted ? 'cancelled' : 'error',
    finish: err === null && !stopped ? (state.finish as 'stop' | 'length') : null,
    provider: PROVIDER_OF[route.backend],
    modelId: route.modelId,
    tier: route.tier,
    downgradeReason: route.downgradeReason,
    notice: state.notice,
    ...(err === null ? { citationsRemoved: extractCitationIds(state.text).some((id) => !state.received.has(id)) } : {}),
    ...(err !== null && !aborted ? { error: providerMessage(err) } : {}),
    ...(state.sawUsage ? { usage: state.usage } : {}),
  };
  finishRow(deps, state.db, args, nextSeq);
}

/** A busy final write retries once; boot's sweep repairs a row if both attempts fail. */
function finishRow(
  deps: AskRunDeps,
  db: Db,
  args: Parameters<typeof finishAssistantMessage>[1],
  nextSeq: () => number,
): void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const message = finishAssistantMessage(db, args, deps.now());
      if (message !== null) deps.send('onChatState', { chatId: message.chatId, message, seq: nextSeq() });
      deps.announceChatsChanged();
      return;
    } catch (err) {
      if (attempt === 1)
        console.error(
          `[ask] could not record the end of ${args.messageId}; the boot sweep will mark it interrupted:`,
          describe(err),
        );
    }
  }
}

/** The head branch excludes the answer being written. */
export function branchTurns(
  view: Pick<ChatView, 'messages' | 'items' | 'toolCalls'>,
  stopAtMessageId: string,
): TranscriptTurn[] {
  const itemsByMessage = new Map<string, ChatView['items']>();
  for (const item of view.items)
    itemsByMessage.set(item.messageId, [...(itemsByMessage.get(item.messageId) ?? []), item]);
  const callsByMessage = new Map<string, ChatView['toolCalls']>();
  for (const call of view.toolCalls)
    callsByMessage.set(call.messageId, [...(callsByMessage.get(call.messageId) ?? []), call]);
  const out: TranscriptTurn[] = [];
  for (const message of view.messages) {
    if (message.id === stopAtMessageId) break;
    out.push({ message, items: itemsByMessage.get(message.id) ?? [], toolCalls: callsByMessage.get(message.id) ?? [] });
  }
  return out;
}

function providerMessage(err: unknown): string {
  if (err instanceof ProviderError)
    return err.status === null ? err.message : `${err.provider} ${err.status}: ${err.message}`;
  return describe(err);
}
const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));
