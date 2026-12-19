import type { ProviderSaveResult } from '../providerSettings';
import { FILE_SOURCES, type FileIndexStatus, type FilePageDetails } from '../fileIndex';
import {
  newTeamsChatDraft,
  newTeamsChatDraftQuery,
  teamsDraftTarget,
  teamsDraftUpdate,
  type NewTeamsChatDraft,
  type SavedNewTeamsChatDraft,
  type TeamsDraft,
} from '../teamsDraft';
import { supportedPriorityReranker } from '../types/settings';
import type {
  GroupMemberCandidatesPage,
  GroupSuggestionDetail,
  GroupSuggestionDraft,
  GroupSuggestionReceipt,
  GroupSuggestionSettingsView,
  GroupSuggestionsPage,
  GroupSuggestionStatus,
} from '../contactGroupSuggestions.js';
import type { AccountModeView } from '../accountMode';
import type {
  BrowserRepairCandidate,
  BrowserRepairProgress,
  BrowserRepairResult,
  BrowserCheckOutcome,
  BrowserSignedInChoice,
  BrowserSignInProgress,
  BrowserUpgradeNotice,
} from '../browserSession';
import type { PeopleFavoritesPage } from '../types/contacts.js';
import {
  PRIORITY_LIMIT,
  type Priority,
  type PrioritiesView,
  type PriorityMatchingStatus,
  type PriorityRowSummary,
  type PriorityWriteResult,
} from '../types/priorities.js';
import type { PriorityContextSettings } from '../types/priorities.js';
import type { OllamaCatalog } from '../ollama.js';
import { INBOX_SCHEMA as ins } from './inboxSchema';
import { ASK_THREAD_SCHEMA as ats, CONTACT_EMAIL_SCHEMA as ces } from './askThreadSchema';
import { teamsQuery, type TeamsView, type TeamsImportSettings, type TeamsPermissions } from '../teamsView';
import type { TeamsSourceState } from '../teamsSource';
import { teamsActionSchema, type TeamsActionResult } from '../teamsActions';
import type { ContactSlackThread } from '../contactSlackThread';
import type { AskThreadTargetResult, ContactEmailThreadTarget } from '../askThreadReader';
import type {
  ComposeAccount,
  ComposeAttachmentPick,
  ComposeCloseResult,
  ComposeDiscardResult,
  ComposeReplyPreview,
  ComposeSession,
  ComposeStatus,
  EmailThreadReplyDraft,
  EmailRecipientSuggestion,
} from '../emailCompose';
import type {
  InboxConversationPage,
  InboxConversationTarget,
  InboxPriorityDoneCount,
  InboxEmailHistory,
  InboxChatHistory,
  InboxNavigationState,
  InboxStarredPage,
  InboxOutboxPage,
  InboxFilterAccountCount,
  InboxLocalChange,
} from '../inboxConversations';
import {
  MESSAGE_STAR_BATCH,
  type MessageStarState,
  type StarredMessagesPage,
  type StarSyncConsentResult,
} from '../messageStars';
import {
  ATTENTION_LEVELS,
  MESSAGE_ATTENTION_TYPES,
  type AttentionPolicy,
  type AttentionGroupsView,
  type AttentionPreview,
  type AttentionSources,
  type InboxAttentionCount,
  type AttentionConversationPage,
  type AttentionConversationMembersPage,
} from '../attention';
import { CHAT_SCHEMA as cs } from './chatSchema';
import {
  slackSendActionSchema,
  slackSendListSchema,
  slackMentionSchema,
  slackEmojiCatalogSchema,
} from './slackSendSchema';
import {
  whatsappSendActionSchema,
  whatsappStartDraftSchema,
  whatsappSavePendingDraftSchema,
} from './whatsappSendSchema';
import type { WhatsappBatch, WhatsappSendResult } from '../whatsappSend';
import type { SlackSendAttempt, SlackMentionSuggestion, SlackSendChange } from '../slackSend';
import type { SlackEmojiListItem } from '../sourceEmoji';
import { messageReactionActionSchema } from './messageReactionSchema';
import type { MessageReactionResult, MessageReactionsChange } from '../messageReactions';
import type {
  ChatPage as SourceChatPage,
  ChatDraft,
  ChatRecordTarget,
  ChatReadJob,
  ChatFavoritesPage,
  ChatHistory,
  ChatLocalChange,
  ChatCatalogChange,
  ChatMessage,
  ChatNavigationState,
  ChatRecipient,
  ChatSendDismissal,
  ChatThreadPage,
  ChatThreadExcerpt,
  ChatThreadReplies,
  SourceConversation,
  SourceConversationRef,
} from '../chat';
import type { WhatsappHistory } from '../sourceStatusMetadata';
import type { EmailOriginal } from '../types/content.js';
import type { ContentMediaManifest, ContentMediaDescriptor } from '../contentMedia';
/**
 * The one declaration of Brief's window <-> main surface (ipc-boundary spec,
 * design.md Decision 5). Every request names its channel, the zod tuple its
 * arguments must match, and its result type; every event names its channel and
 * payload. The preload builds `window.brief` from this file and main registers
 * one handler per request through src/main/ipc/registry.ts, which validates
 * arguments against these schemas before any work.
 *
 * A request only end-to-end tests use carries `testHook: true`. A request
 * main answers by forwarding to one reader read, unchanged, carries
 * `read: '<read name>'`: declaring it here is the whole of its main side.
 *
 * Only structure is bounded here: free text (questions, prompts, search, titles,
 * links) is not length-capped, because D46 forbids a size check on the Ask
 * path and a refusal here would hide working input (Phase 2a review F1-F3).
 */
import type { SlackPicker, SlackSignInEvent } from '../slack.js';
import { ALLOWED_BACKFILL_DAYS } from '../backfillWindow.js';
import { z } from 'zod';
import { KNOWLEDGE_SCHEMA as ks } from './knowledgeSchema';
import type {
  KnowledgePage,
  KnowledgeSource,
  KnowledgeFileImportResult,
  KnowledgeFileDetail,
  KnowledgePdfEvent,
  KnowledgePdfPosition,
} from '../knowledge';
import type { HeldThreadSelection as KnowledgeHeldSelection } from '../askThreadReader';
import {
  REVIEW_SECTIONS,
  type PeopleReviewCounts,
  type PeopleReviewItem,
  type PeopleReviewPage,
} from '../peopleReview.js';
import { EVENT_CHANNELS, REQUEST_CHANNELS, BACKGROUND_READ_REQUEST_NAMES } from './channels.js';
import { IDENTITY_KINDS } from '../contactComposition.js';
import {
  CONTACT_LEVELS,
  CONTACT_NAME_MAX,
  GROUP_NAME_MAX,
  IDENTITY_FILTERS,
  RELATIONSHIP_MAX,
  SHARE_LABEL_MAX,
  type ContactGroup,
  type ContactGroupsView,
  type IdentitiesPage,
  type IdentityPreview,
} from '../contactManagement.js';
import { RAG_MODES } from '../ragSearch.js';
import {
  CONTACT_FILTERS,
  CONTACT_INTERACTION_SOURCES,
  CONTACT_KINDS,
  CONTACT_REPLY_SOURCES,
  PERMISSION_STATES,
} from '../types.js';
import type { RagResult, RagStatus } from '../ragSearch.js';
import type { SourceSyncSnapshot } from '../sourceSyncStatus.js';
import type { SetAsideEntry } from '../setAsideKinds.js';
import type { DriveOnlineSearchResult } from '../googleDriveSearch.js';
import { SEARCH_GROUP_IDS, type SearchCounts } from '../searchGroups.js';
import type { DrivePreview } from '../googleDrivePreview.js';
import type { SourceDataChange } from '../sourceDataChange.js';
import type {
  RecordDeletePreview,
  RecordPurgeJob,
  RecordPurgeProgress,
  SourceEvidencePurge,
  SourceVersionBackfillStatus,
} from '../sourceLifecycle.js';
import type { EmbeddingSnapshot } from '../embeddingModels.js';
import type {
  InspectionSummary,
  InspectionPage,
  AccountContentResult,
  InspectionDetail,
  InboxAccountCount,
  InboxDetailResult,
} from '../sourceInspection.js';
import { INSPECTION_SOURCES, INBOX_FEED_SOURCES } from '../sourceInspection.js';
import { BRAND_IDS } from '../sourceBrands.js';
import type { AppleSourceCardPage, AppleSourceCardDetail } from '../appleSourceCards.js';
import type { ContactComposition } from '../contactComposition.js';
import type {
  NameLinkPreview,
  NameReviewResult,
  NameSuggestion,
  NameSuggestionEvidence,
} from '../contactRecognition.js';
import type { GoogleCardAccount, GoogleSourceCardPage, GoogleSourceCardDetail } from '../googleSourceCards.js';
import {
  ASK_BACKEND_IDS,
  LLMAPI_EFFORT_LEVELS,
  KEYED_ASK_BACKEND_IDS,
  type AskBackendReadiness,
  type AskKeyStatus,
  type AskModelList,
  type KeyedAskBackendId,
  type LlmapiModelList,
} from '../askBackends.js';
import { DECISION_PROVIDER_IDS } from '../decisionProviders.js';
import type {
  ChatDeltaEvent,
  ChatPage,
  ChatStateEvent,
  ChatToolEvent,
  ChatsChangedEvent,
  ChatView,
  LlmSettings,
  IndexStats,
  ContactSummary,
  ContactDetail,
  ContactMergePreview,
  ContactFilter,
  ContactInteractionPage,
  ContactUpcomingPage,
  ContactSourceCounts,
  ContactInteractionText,
  ContactReplyChannel,
  ChatSummary,
  SearchResults,
  Preferences,
  RecentEmoji,
  ConnectorState,
  SetupState,
} from '../types.js';
import { SETUP_STARTED_FROM, SETUP_STATUSES } from '../types.js';
import { SLACK_CUSTOM_NAME } from '../sourceBody/slackEmoji.js';
import { SOURCE_DESCRIPTOR_KINDS } from '../sourceDescriptors.js';

/** The largest page any list request may ask for (src/db/_cursor.ts MAX_LIMIT). */
const MAX_LIMIT = 1000;
/** An opaque identifier Brief issued: a record, Contact, chat, message or account id. */
const id = z.string().min(1).max(65_536);
/** Opaque: a Contacts cursor carries a display name, so its length is the data's, not ours. */
const cursor = z.string();
const limit = z.number().int().min(1).max(MAX_LIMIT);
/** A stored attachment or file copy: always a sha256 hex digest, never a path or a source name. */
const fileId = z.string().regex(/^[0-9a-f]{64}$/);
const identityKey = z.object({ kind: z.enum(IDENTITY_KINDS), value: z.string().min(1) }).strict();
/** An identity the user can attach, detach or share: never a card, never Brief's own local identity. */
const placeableKind = z.enum(['email', 'phone', 'handle']);
const placeableKey = z.object({ kind: placeableKind, value: z.string().min(1).max(320) }).strict();
const reviewRevision = z.string().regex(/^[0-9a-f]{64}$/);
const linkPreviewShape = z
  .object({
    fromId: id,
    targetId: id,
    identity: placeableKey,
    expectedRevision: reviewRevision,
    fromName: z.string(),
    fromAttention: z
      .object({
        level: z.enum(ATTENTION_LEVELS),
        explicit: z.boolean(),
        source: z
          .object({ kind: z.enum(['group', 'unknown', 'everyone', 'services', 'personal', 'favorites']) })
          .passthrough(),
      })
      .passthrough(),
    targetName: z.string(),
    targetAttention: z
      .object({
        level: z.enum(ATTENTION_LEVELS),
        explicit: z.boolean(),
        source: z
          .object({ kind: z.enum(['group', 'unknown', 'everyone', 'services', 'personal', 'favorites']) })
          .passthrough(),
      })
      .passthrough(),
    identityEvidence: z
      .array(
        z
          .object({
            source: z.string().min(1).max(64),
            accountId: id,
            account: z.string().max(256),
            records: z.number().int().nonnegative(),
            cards: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(20),
    identityEvidenceTruncated: z.boolean(),
    explicitPolicyConflict: z.boolean(),
  })
  .strict();
const linkPreview = z.custom<NameLinkPreview>((value) => linkPreviewShape.safeParse(value).success);
const connectorId = z.string().min(1).max(64);
/** Only a Brief-minted local ID; never a provider URL, native ID or file path. */
const composeId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const composeRevision = z.number().int().nonnegative().safe();
/** One composer's text: each header field up to 10,000 characters, Markdown up to 1,048,576 characters. */
const composeHeader = z.string().max(10_000);
const composeFields = z
  .object({
    to: composeHeader,
    cc: composeHeader,
    bcc: composeHeader,
    subject: composeHeader,
    markdown: z.string().max(1_048_576),
  })
  .strict();
/**
 * What a composer starts from: a stored record id (never a provider id), the account a New message is written from, or
 * a session main ended by close that the composer resumes (R45).
 */
const composeTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['reply', 'reply-all', 'forward', 'draft']), recordId: id }).strict(),
  // `to`: a Contact's reply box addresses the new message; main checks each entry is one address (D148).
  z
    .object({
      kind: z.literal('new'),
      accountId: id,
      to: z.array(z.string().max(320)).max(50).optional(),
    })
    .strict(),
  z.object({ kind: z.literal('resume'), composeId }).strict(),
]);

interface RequestOptions {
  readonly execution: 'reader' | 'specialized-read' | 'main-state-read' | 'effect';
  /** Only end-to-end tests use this request. */
  readonly testHook?: true;
  /**
   * A pure reader forward: main answers it with the named reader read
   * (READS in src/main/workers/reader-protocol.ts) and nothing else, after the sender
   * and argument checks (src/main/ipc/forward.ts). The typecheck requires the
   * read to exist, these arguments to fit its arguments and its result to fit
   * this result; no domain module writes a handler for it.
   */
  readonly read?: string;
}
interface RequestSpec<A extends z.ZodTuple, R> extends RequestOptions {
  readonly channel: `brief:${string}`;
  readonly args: A;
  /** Phantom: carries the result type; never read at runtime. */
  readonly result?: R;
}
const request =
  <R>() =>
  <A extends z.ZodTuple, const O extends RequestOptions>(
    channel: `brief:${string}`,
    args: A,
    opts: O,
  ): RequestSpec<A, R> & O => ({
    // Options first: an option can never replace the declared channel or argument schema.
    ...opts,
    channel,
    args,
  });
const none = z.tuple([]);
/** The sources whose sends a conversation shows from their send stores (messaging-polish D4, D9). */
const sentChatSource = z.enum(['whatsapp', 'imessage', 'slack']);
/** One part of a send: a WhatsApp operation, a Messages part or a Slack attempt id. */
const sendPartId = z.string().min(1).max(200);
/** An Ask backend whose key can be saved in Settings. */
const savedAskKeyBackend = z.enum(KEYED_ASK_BACKEND_IDS) satisfies z.ZodType<KeyedAskBackendId>;
/** A priority's quadrant (add-inbox-priorities): 1 Urgent and important, 2, 3, or 4 Neither. */
const priorityQuadrant = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
/**
 * A priority's text as the user typed it. The owner trims it and refuses an empty text or one over 200 characters
 * with its reason (`{ ok: false }`), so the contract bounds only the transport.
 */
const priorityText = z.string().max(65_536);
/** A place in a quadrant: an index past the end places the priority last. A quadrant holds at most 20. */
const priorityPlace = z
  .object({ quadrant: priorityQuadrant, index: z.number().int().min(0).max(PRIORITY_LIMIT) })
  .strict();
/**
 * An Inbox list page with the generation it was read under, in the same
 * snapshot as its rows (refactoring-roadmap-2026-10 D4): the attention
 * generation for Prioritized, the visible accounts' committed generations for
 * Standard. Main does not fence these pages; a consumer compares generations,
 * and the change event re-reads page 1 as for every other paged list. Optional
 * because a page from an older main has none.
 */
export type InboxListPage = InspectionPage & { generation?: string };

const llmPatch = z
  .object({
    ask: z
      .object({
        backend: z.enum(ASK_BACKEND_IDS).optional(),
        systemPrompt: z.string().optional(),
        models: z
          .object({
            openrouter: z.string().max(256).nullable().optional(),
            anthropic: z.string().max(256).nullable().optional(),
            openai: z.string().max(256).nullable().optional(),
            ollama: z.string().max(256).nullable().optional(),
            llmapi: z.string().max(256).nullable().optional(),
          })
          .strict()
          .optional(),
        efforts: z
          .object({ llmapi: z.enum(LLMAPI_EFFORT_LEVELS).nullable().optional() })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    // The Priority matching switch (add-inbox-priorities D2).
    priorityMatching: z.boolean().optional(),
    // The decision model per provider (unify-ai-provider D2); null = that provider's default.
    decisionModels: z
      .object({
        llmapi: z.string().max(256).nullable().optional(),
        openrouter: z.string().max(256).nullable().optional(),
        openai: z.string().max(256).nullable().optional(),
      })
      .strict()
      .optional(),
    // The Matching model per vendor (simplify-ai-provider-settings D1); null = that vendor's default. Only
    // OpenRouter lists both kinds, so only its entry carries one.
    matchingModels: z
      .object({
        openrouter: z
          .object({ id: z.string().trim().min(1).max(256), kind: z.enum(['decision', 'chat']) })
          .strict()
          .nullable()
          .optional(),
        anthropic: z.string().trim().min(1).max(256).nullable().optional(),
        openai: z.string().trim().min(1).max(256).nullable().optional(),
        ollama: z.string().trim().min(1).max(256).nullable().optional(),
        llmapi: z.string().trim().min(1).max(256).nullable().optional(),
      })
      .strict()
      .optional(),
    // OpenRouter's Shortlist model; null = Voyage 2.5 Lite.
    shortlistModel: z.string().trim().max(256).refine(supportedPriorityReranker).nullable().optional(),
    priorityMatchingConsent: z.boolean().optional(),
  })
  .strict();
const historyPatch = z
  .object({
    historyEnabled: z.boolean().optional(),
    includeSentReplies: z.boolean().optional(),
    teamsHistoryEnabled: z.boolean().optional(),
    teamsIncludeSentReplies: z.boolean().optional(),
  })
  .strict();
const providerSubmission = z
  .object({
    vendor: z.enum(ASK_BACKEND_IDS),
    active: z.enum(ASK_BACKEND_IDS),
    expected: z
      .object({
        llm: z.string().optional(),
        history: z.string().optional(),
        vision: z.string().optional(),
        key: z.string().optional(),
      })
      .strict(),
    credential: z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('set'), key: z.string().trim().min(1).max(512) }).strict(),
        z.object({ action: z.literal('remove') }).strict(),
      ])
      .optional(),
    llm: llmPatch.optional(),
    history: historyPatch.optional(),
    vision: z
      .object({ enabled: z.boolean(), model: z.string().trim().max(200) })
      .strict()
      .optional(),
  })
  .strict()
  .refine(({ active, vendor, expected, credential, llm, history, vision }) => {
    if (!credential && !llm && !history && !vision) return false;
    if (credential && (vendor === 'ollama' || !expected.key)) return false;
    if (vendor !== active && (llm || history || vision)) return false;
    if (llm && (!expected.llm || llm.ask?.backend !== undefined || llm.decisionModels !== undefined)) return false;
    if (history && !expected.history) return false;
    if (vision && (!expected.vision || (vision.enabled && !vision.model))) return false;
    if (vendor !== 'openrouter' && llm?.shortlistModel !== undefined) return false;
    if (vendor !== 'llmapi' && llm?.ask?.efforts) return false;
    return [llm?.ask?.models, llm?.matchingModels].every((m) => !m || Object.keys(m).every((k) => k === vendor));
  });
export const REQUESTS = {
  saveProviderSettings: request<ProviderSaveResult>()(
    REQUEST_CHANNELS.saveProviderSettings,
    z.tuple([providerSubmission]),
    { execution: 'effect' },
  ),
  slackSendDraftAttempt: request<SlackSendAttempt | null>()(
    REQUEST_CHANNELS.slackSendDraftAttempt,
    z.tuple([z.string().uuid()]),
    { execution: 'reader' },
  ),
  imessageStartDraft: request<ChatDraft>()(REQUEST_CHANNELS.imessageStartDraft, z.tuple([imessageStartDraftSchema]), {
    execution: 'effect',
  }),
  imessageSendAction: request<ImessageBatch | null>()(
    REQUEST_CHANNELS.imessageSendAction,
    z.tuple([imessageSendActionSchema]),
    { execution: 'effect' },
  ),
  imessageBatch: request<ImessageBatch | null>()(REQUEST_CHANNELS.imessageBatch, z.tuple([id, id]), {
    execution: 'reader',
  }),
  imessageBatches: request<ImessageBatchPage>()(REQUEST_CHANNELS.imessageBatches, z.tuple([imessageBatchQuerySchema]), {
    execution: 'reader',
  }),
  openImessageInMessages: request<ImessageHandoffResult>()(
    REQUEST_CHANNELS.openImessageInMessages,
    z.tuple([imessageHandoffSchema]),
    { execution: 'effect' },
  ),
  slackSendAction: request<SlackSendAttempt>()(REQUEST_CHANNELS.slackSendAction, z.tuple([slackSendActionSchema]), {
    execution: 'effect',
  }),
  whatsappStartDraft: request<ChatDraft>()(REQUEST_CHANNELS.whatsappStartDraft, z.tuple([whatsappStartDraftSchema]), {
    execution: 'effect',
  }),
  whatsappSavePendingDraft: request<ChatDraft>()(
    REQUEST_CHANNELS.whatsappSavePendingDraft,
    z.tuple([whatsappSavePendingDraftSchema]),
    { execution: 'effect' },
  ),
  whatsappSendAction: request<WhatsappSendResult>()(
    REQUEST_CHANNELS.whatsappSendAction,
    z.tuple([whatsappSendActionSchema]),
    { execution: 'effect' },
  ),
  whatsappBatch: request<WhatsappBatch | null>()(REQUEST_CHANNELS.whatsappBatch, z.tuple([id, id]), {
    execution: 'reader',
  }),
  whatsappBatches: request<{ rows: WhatsappBatch[]; nextCursor: string | null }>()(
    REQUEST_CHANNELS.whatsappBatches,
    z.tuple([
      z
        .object({
          accountId: id,
          draftId: id.optional(),
          targetJid: id.optional(),
          cursor: cursor.optional(),
          limit: z.number().int().min(1).max(50).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader' },
  ),
  slackSendAttempt: request<SlackSendAttempt | null>()(
    REQUEST_CHANNELS.slackSendAttempt,
    z.tuple([z.string().uuid()]),
    { execution: 'reader' },
  ),
  slackSendAttempts: request<{ items: SlackSendAttempt[]; nextCursor: string | null }>()(
    REQUEST_CHANNELS.slackSendAttempts,
    z.tuple([slackSendListSchema]),
    { execution: 'reader' },
  ),
  slackMentionSuggestions: request<SlackMentionSuggestion[]>()(
    REQUEST_CHANNELS.slackMentionSuggestions,
    z.tuple([slackMentionSchema]),
    { execution: 'reader' },
  ),
  slackEmojiCatalog: request<SlackEmojiListItem[]>()(
    REQUEST_CHANNELS.slackEmojiCatalog,
    z.tuple([slackEmojiCatalogSchema]),
    { execution: 'reader' },
  ),
  // A reaction the user chose for one Slack or WhatsApp message, or Dismiss of a failed or not-confirmed one
  // (add-emoji-reactions-and-picker D2). Main resolves the account and target; the renderer never names them.
  messageReactionAction: request<MessageReactionResult>()(
    REQUEST_CHANNELS.messageReactionAction,
    z.tuple([messageReactionActionSchema]),
    { execution: 'effect' },
  ),
  listKnowledge: request<KnowledgePage>()(REQUEST_CHANNELS.listKnowledge, z.tuple([ks.list]), { execution: 'reader' }),
  fileIndexStatus: request<FileIndexStatus>()(REQUEST_CHANNELS.fileIndexStatus, none, { execution: 'main-state-read' }),
  configureFileIndex: request<void>()(
    REQUEST_CHANNELS.configureFileIndex,
    z.tuple([
      z.union([
        z
          .object({ change: z.literal('account'), source: z.enum(FILE_SOURCES), accountId: id, enabled: z.boolean() })
          .strict(),
        z
          .object({
            change: z.literal('vision'),
            vendor: z.enum(ASK_BACKEND_IDS),
            model: z.string().trim().max(200),
            enabled: z.boolean(),
          })
          .strict(),
        z
          .object({
            change: z.literal('search'),
            allowance: z.number().int().positive().max(1000000).nullable(),
          })
          .strict(),
        z
          .object({
            vendor: z.string().max(30).nullable(),
            model: z.string().trim().max(200),
            paused: z.boolean(),
            excluded: z.array(z.enum(FILE_SOURCES)).max(FILE_SOURCES.length),
            allowance: z.number().int().positive().max(1000000).nullable(),
          })
          .strict(),
      ]),
    ]),
    { execution: 'effect' },
  ),
  fileIndexAction: request<void>()(
    REQUEST_CHANNELS.fileIndexAction,
    z.tuple([z.enum(['retry', 'download', 'cancel', 'pause', 'resume', 'preview'])]),
    { execution: 'effect' },
  ),
  inspectFilePage: request<FilePageDetails | null>()(
    REQUEST_CHANNELS.inspectFilePage,
    z.tuple([ks.file, z.number().int().positive()]),
    { execution: 'reader' },
  ),
  resolveFileMatch: request<import('../knowledge').KnowledgeFileKey | null>()(
    REQUEST_CHANNELS.resolveFileMatch,
    z.tuple([z.string().min(1).max(2000), z.string().min(1).max(1000), z.number().int().positive()]),
    { execution: 'reader' },
  ),
  knowledgeSources: request<KnowledgeSource[]>()(REQUEST_CHANNELS.knowledgeSources, none, { execution: 'reader' }),
  inspectKnowledge: request<InspectionDetail | null>()(REQUEST_CHANNELS.inspectKnowledge, z.tuple([ks.detail]), {
    execution: 'reader',
  }),
  inspectKnowledgeFile: request<KnowledgeFileDetail | null>()(
    REQUEST_CHANNELS.inspectKnowledgeFile,
    z.tuple([ks.file]),
    { execution: 'reader' },
  ),
  knowledgeFileAction: request<void>()(REQUEST_CHANNELS.knowledgeFileAction, z.tuple([ks.file, ks.fileAction]), {
    execution: 'effect',
  }),
  knowledgeImage: request<{ grantId: string; url: string } | null>()(
    REQUEST_CHANNELS.knowledgeImage,
    z.tuple([ks.added]),
    { execution: 'effect' },
  ),
  openKnowledgeFilePreview: request<string>()(
    REQUEST_CHANNELS.openKnowledgeFilePreview,
    z.tuple([ks.file, ks.bounds, ks.position.nullable(), ks.lease]),
    { execution: 'effect' },
  ),
  updateKnowledgeFilePreview: request<void>()(
    REQUEST_CHANNELS.updateKnowledgeFilePreview,
    z.tuple([ks.lease, ks.bounds.nullable()]),
    { execution: 'effect' },
  ),
  closeKnowledgeFilePreview: request<KnowledgePdfPosition | null>()(
    REQUEST_CHANNELS.closeKnowledgeFilePreview,
    z.tuple([ks.lease]),
    { execution: 'effect' },
  ),
  resolveKnowledgeAttachment: request<KnowledgeHeldSelection | null>()(
    REQUEST_CHANNELS.resolveKnowledgeAttachment,
    z.tuple([ks.attachment]),
    { execution: 'reader' },
  ),
  knowledgeChatHistory: request<InboxChatHistory>()(
    REQUEST_CHANNELS.knowledgeChatHistory,
    z.tuple([ks.attachment, ks.selection, ks.chat]),
    { execution: 'reader' },
  ),
  knowledgeEmailHistory: request<InboxEmailHistory>()(
    REQUEST_CHANNELS.knowledgeEmailHistory,
    z.tuple([ks.attachment, ks.selection, ks.email]),
    { execution: 'reader' },
  ),
  knowledgeAttachmentDetail: request<InspectionDetail | null>()(
    REQUEST_CHANNELS.knowledgeAttachmentDetail,
    z.tuple([ks.attachment, id]),
    { execution: 'reader' },
  ),
  activateKnowledgeAttachment: request<void>()(REQUEST_CHANNELS.activateKnowledgeAttachment, z.tuple([ks.attachment]), {
    execution: 'effect',
  }),
  setKnowledgeStar: request<void>()(REQUEST_CHANNELS.setKnowledgeStar, z.tuple([ks.key, z.boolean()]), {
    execution: 'effect',
  }),
  knowledgeAddFiles: request<KnowledgeFileImportResult[]>()(REQUEST_CHANNELS.knowledgeAddFiles, none, {
    execution: 'effect',
  }),
  resolveAskThreadTarget: request<AskThreadTargetResult>()(
    REQUEST_CHANNELS.resolveAskThreadTarget,
    z.tuple([ats.selection]),
    { execution: 'reader' },
  ),
  readAskThreadChatHistory: request<InboxChatHistory>()(
    REQUEST_CHANNELS.readAskThreadChatHistory,
    z.tuple([ats.chat]),
    { execution: 'reader' },
  ),
  readAskThreadEmailHistory: request<InboxEmailHistory>()(
    REQUEST_CHANNELS.readAskThreadEmailHistory,
    z.tuple([ats.email]),
    { execution: 'reader' },
  ),
  inspectAskThreadContent: request<InspectionDetail | null>()(
    REQUEST_CHANNELS.inspectAskThreadContent,
    z.tuple([ats.inspect]),
    { execution: 'reader' },
  ),
  listInboxConversations: request<InboxConversationPage>()(
    REQUEST_CHANNELS.listInboxConversations,
    z.tuple([ins.page]),
    { execution: 'reader' },
  ),
  // add-inbox-priorities D8: each group's "N done" and one group's done conversations, in the section's scope.
  listPriorityDoneCounts: request<InboxPriorityDoneCount[]>()(
    REQUEST_CHANNELS.listPriorityDoneCounts,
    z.tuple([ins.priorityDoneScope]),
    { execution: 'reader', read: 'listPriorityDoneCounts' },
  ),
  listPriorityDoneConversations: request<InboxConversationPage>()(
    REQUEST_CHANNELS.listPriorityDoneConversations,
    z.tuple([ins.priorityDonePage]),
    { execution: 'reader', read: 'listPriorityDoneConversations' },
  ),
  resolveInboxConversationTarget: request<InboxConversationTarget | null>()(
    REQUEST_CHANNELS.resolveInboxConversationTarget,
    z.tuple([ins.target]),
    { execution: 'reader' },
  ),
  inboxEmailHistory: request<InboxEmailHistory>()(REQUEST_CHANNELS.inboxEmailHistory, z.tuple([ins.emailHistory]), {
    execution: 'reader',
  }),
  inboxChatHistory: request<InboxChatHistory>()(REQUEST_CHANNELS.inboxChatHistory, z.tuple([ins.chatHistory]), {
    execution: 'reader',
  }),
  inspectInboxContext: request<InspectionDetail | null>()(REQUEST_CHANNELS.inspectInboxContext, z.tuple([ins.target]), {
    execution: 'reader',
  }),
  markChatConversationRead: request<ChatReadJob>()(
    REQUEST_CHANNELS.markChatConversationRead,
    z.tuple([cs.conversation]),
    { execution: 'effect' },
  ),
  chatFavoriteState: request<boolean>()(REQUEST_CHANNELS.chatFavoriteState, z.tuple([cs.favorite]), {
    execution: 'reader',
  }),
  chatDiscussionState: request<{ parentId: string; followed: boolean }>()(
    REQUEST_CHANNELS.chatDiscussionState,
    z.tuple([cs.discussion]),
    { execution: 'reader' },
  ),
  chatReadJobs: request<ChatReadJob[]>()(REQUEST_CHANNELS.chatReadJobs, none, { execution: 'reader' }),
  // Inbox filters (consolidate-inbox-filters): the saved source choice, Brief stars, the filtered lists and their
  // per-account counts, and Mark all read. The navigation pair is a small local row; the lists, counts, stars and
  // Mark all read need main's account fence, so none of them is a plain reader forward.
  inboxNavigation: request<InboxNavigationState>()(REQUEST_CHANNELS.inboxNavigation, none, { execution: 'reader' }),
  setInboxNavigation: request<InboxNavigationState>()(REQUEST_CHANNELS.setInboxNavigation, z.tuple([ins.navigation]), {
    execution: 'effect',
  }),
  // Account modes (add-account-modes D3): the app's one mode and each account's kind, a small local row like the
  // navigation pair. A save announces the Inbox-local change `account-mode`.
  accountMode: request<AccountModeView>()(REQUEST_CHANNELS.accountMode, none, { execution: 'reader' }),
  setAccountMode: request<AccountModeView>()(
    REQUEST_CHANNELS.setAccountMode,
    z.tuple([z.enum(['all', 'work', 'personal'])]),
    { execution: 'effect' },
  ),
  setAccountKind: request<AccountModeView>()(
    REQUEST_CHANNELS.setAccountKind,
    z.tuple([z.string().min(1).max(512), z.enum(['work', 'personal', 'both']).nullable()]),
    { execution: 'effect' },
  ),
  setAccountGroupKind: request<AccountModeView>()(
    REQUEST_CHANNELS.setAccountGroupKind,
    z.tuple([
      z.enum(['apple', 'google', 'microsoft', 'whatsapp', 'slack']),
      z.string().min(1).max(512),
      z.enum(['work', 'personal', 'both']),
    ]),
    { execution: 'effect' },
  ),
  setInboxStar: request<void>()(REQUEST_CHANNELS.setInboxStar, z.tuple([ins.star]), { execution: 'effect' }),
  // A row's Mark as read on a mail thread (harmonize-inbox-view-controls D7): Brief's choice only, never a provider.
  markInboxConversationRead: request<{ marked: number }>()(
    REQUEST_CHANNELS.markInboxConversationRead,
    // The row's view: Starred reads what Starred lists; All and Unread read Inbox membership (the default).
    z.tuple([ins.conversation, z.enum(['all', 'starred']).optional()]),
    { execution: 'effect' },
  ),
  listAttentionConversations: request<AttentionConversationPage>()(
    REQUEST_CHANNELS.listAttentionConversations,
    z.tuple([
      z
        .object({
          source: z.enum(INBOX_FEED_SOURCES),
          accountId: id,
          limit: z.number().int().min(1).max(50).optional(),
          cursor: z.string().max(512).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader' },
  ),
  listAttentionConversationMembers: request<AttentionConversationMembersPage>()(
    REQUEST_CHANNELS.listAttentionConversationMembers,
    z.tuple([
      z
        .object({
          conversation: ins.conversation,
          limit: z.number().int().min(1).max(50).optional(),
          cursor: z.string().max(512).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader' },
  ),
  setConversationAttention: request<void>()(
    REQUEST_CHANNELS.setConversationAttention,
    z.tuple([z.object({ conversation: ins.conversation, level: z.enum(ATTENTION_LEVELS).nullable() }).strict()]),
    { execution: 'effect' },
  ),
  // Done for now (prioritized-attention-by-turn D6): `through` is the order value of the newest message the row
  // showed, or null to clear; the reply is the value it replaced, which Undo sends back.
  setConversationDone: request<{ replaced: number | null }>()(
    REQUEST_CHANNELS.setConversationDone,
    z.tuple([z.object({ conversation: ins.conversation, through: z.number().int().nullable() }).strict()]),
    { execution: 'effect' },
  ),
  // The Undo of a Done (add-inbox-priorities D8): main takes back the conversation's last Done, so an earlier Done
  // keeps its own value and time. The reply is the mark now in force, or null. The toast's Undo and a done row's undo
  // control both call it.
  undoConversationDone: request<number | null>()(REQUEST_CHANNELS.undoConversationDone, z.tuple([ins.conversation]), {
    execution: 'effect',
  }),
  // The Priorities page (add-inbox-priorities D10, src/main/ipc/priorities.ts). The list and the new-day prompt are one
  // reader read with main's local day. Each write answers `{ ok: true, … }` or `{ ok: false, reason }` (nothing
  // written) and announces the Inbox change `priorities`.
  listPriorities: request<PrioritiesView>()(REQUEST_CHANNELS.listPriorities, none, { execution: 'reader' }),
  addPriority: request<PriorityWriteResult<{ priority: Priority }>>()(
    REQUEST_CHANNELS.addPriority,
    z.tuple([z.object({ quadrant: priorityQuadrant, text: priorityText }).strict()]),
    { execution: 'effect' },
  ),
  editPriorityText: request<PriorityWriteResult<{ priority: Priority }>>()(
    REQUEST_CHANNELS.editPriorityText,
    z.tuple([z.object({ id, text: priorityText }).strict()]),
    { execution: 'effect' },
  ),
  removePriority: request<PriorityWriteResult>()(
    REQUEST_CHANNELS.removePriority,
    z.tuple([z.object({ id }).strict()]),
    {
      execution: 'effect',
    },
  ),
  movePriority: request<PriorityWriteResult>()(
    REQUEST_CHANNELS.movePriority,
    z.tuple([z.object({ id, to: priorityPlace }).strict()]),
    { execution: 'effect' },
  ),
  setPriorityToday: request<PriorityWriteResult>()(
    REQUEST_CHANNELS.setPriorityToday,
    z.tuple([z.object({ id, marked: z.boolean() }).strict()]),
    { execution: 'effect' },
  ),
  // Clear today's focus: every Today mark and nothing else.
  clearPriorityTodayMarks: request<PriorityWriteResult>()(REQUEST_CHANNELS.clearPriorityTodayMarks, none, {
    execution: 'effect',
  }),
  // The new-day prompt's Keep or Reset, for main's local day.
  answerPriorityDayPrompt: request<PriorityWriteResult>()(
    REQUEST_CHANNELS.answerPriorityDayPrompt,
    z.tuple([z.object({ choice: z.enum(['keep', 'reset']) }).strict()]),
    { execution: 'effect' },
  ),
  summarizeInboxPriorityRows: request<PriorityRowSummary[]>()(
    REQUEST_CHANNELS.summarizeInboxPriorityRows,
    z.tuple([ins.page, z.string().min(1).max(8192), id, z.array(id).max(50).optional()]),
    { execution: 'effect' },
  ),
  getInboxPriorityRowOriginal: request<string | null>()(
    REQUEST_CHANNELS.getInboxPriorityRowOriginal,
    z.tuple([ins.page, z.string().min(1).max(8192), id, id, id]),
    { execution: 'reader', read: 'getInboxPriorityRowOriginal' },
  ),
  // The matcher's state (D3); its changes arrive as onPriorityMatchingStatus.
  getPriorityMatchingStatus: request<PriorityMatchingStatus>()(REQUEST_CHANNELS.getPriorityMatchingStatus, none, {
    execution: 'main-state-read',
  }),
  inboxStarred: request<InboxStarredPage>()(REQUEST_CHANNELS.inboxStarred, z.tuple([ins.starredPage]), {
    execution: 'reader',
  }),
  // Exact-message stars (complete-uat-ws03-chat-threads-stars D5): the Star control's states and a Starred
  // conversation's starred messages are pure reader forwards; Star, Unstar and Retry are main's effects
  // (src/main/ipc/messageStars.ts), which commit the choice, announce `stars` and hand a supported star to its writer.
  messageStarStates: request<MessageStarState[]>()(
    REQUEST_CHANNELS.messageStarStates,
    z.tuple([z.array(id).max(MESSAGE_STAR_BATCH)]),
    { execution: 'reader', read: 'messageStarStates' },
  ),
  inboxStarredMessages: request<StarredMessagesPage>()(
    REQUEST_CHANNELS.inboxStarredMessages,
    z.tuple([ins.conversation, cursor.max(4096).optional()]),
    { execution: 'reader', read: 'inboxStarredMessages' },
  ),
  setMessageStar: request<MessageStarState>()(REQUEST_CHANNELS.setMessageStar, z.tuple([id, z.boolean()]), {
    execution: 'effect',
  }),
  retryMessageStar: request<MessageStarState>()(REQUEST_CHANNELS.retryMessageStar, z.tuple([id]), {
    execution: 'effect',
  }),
  // Allow star sync: the account's provider consent for star writes (Gmail's gmail.modify), from a Not synced star by
  // its record or from Settings by its account (src/main/ipc/messageStars.ts).
  allowStarSync: request<StarSyncConsentResult>()(
    REQUEST_CHANNELS.allowStarSync,
    z.tuple([z.union([z.object({ recordId: id }).strict(), z.object({ accountId: id }).strict()])]),
    { execution: 'effect' },
  ),
  inboxDrafts: request<InboxOutboxPage>()(REQUEST_CHANNELS.inboxDrafts, z.tuple([ins.listPage]), {
    execution: 'reader',
  }),
  inboxSent: request<InboxOutboxPage>()(REQUEST_CHANNELS.inboxSent, z.tuple([ins.listPage]), { execution: 'reader' }),
  inboxFilterCounts: request<InboxFilterAccountCount[]>()(REQUEST_CHANNELS.inboxFilterCounts, none, {
    execution: 'reader',
  }),
  startInboxMarkAllRead: request<ChatReadJob>()(
    REQUEST_CHANNELS.startInboxMarkAllRead,
    z.tuple([z.object({ choice: ins.choice }).strict()]),
    { execution: 'effect' },
  ),
  cancelInboxMarkAllRead: request<ChatReadJob>()(
    REQUEST_CHANNELS.cancelInboxMarkAllRead,
    z.tuple([z.object({ jobId: z.string().uuid() }).strict()]),
    { execution: 'effect' },
  ),

  chatNavigation: request<ChatNavigationState>()(REQUEST_CHANNELS.chatNavigation, none, { execution: 'reader' }),
  setChatNavigation: request<ChatNavigationState>()(REQUEST_CHANNELS.setChatNavigation, z.tuple([cs.navigation]), {
    execution: 'effect',
  }),
  chatRecentDirects: request<SourceConversation[]>()(REQUEST_CHANNELS.chatRecentDirects, z.tuple([cs.scope]), {
    execution: 'reader',
    testHook: true,
  }),
  readTeamsView: request<TeamsView>()(REQUEST_CHANNELS.readTeamsView, z.tuple([teamsQuery]), { execution: 'reader' }),
  getTeamsDraft: request<TeamsDraft>()(REQUEST_CHANNELS.getTeamsDraft, z.tuple([teamsDraftTarget]), {
    execution: 'reader',
  }),
  saveTeamsDraft: request<TeamsDraft>()(REQUEST_CHANNELS.saveTeamsDraft, z.tuple([teamsDraftUpdate]), {
    execution: 'effect',
  }),
  // A new Teams chat's draft (unify-teams-shared-surfaces 5.11): a chat_drafts row without a conversation.
  getNewTeamsChatDraft: request<SavedNewTeamsChatDraft | null>()(
    REQUEST_CHANNELS.getNewTeamsChatDraft,
    z.tuple([newTeamsChatDraftQuery]),
    { execution: 'reader' },
  ),
  saveNewTeamsChatDraft: request<NewTeamsChatDraft>()(
    REQUEST_CHANNELS.saveNewTeamsChatDraft,
    z.tuple([newTeamsChatDraft]),
    { execution: 'effect' },
  ),
  getTeamsImportSettings: request<TeamsImportSettings>()(REQUEST_CHANNELS.getTeamsImportSettings, z.tuple([id]), {
    execution: 'reader',
  }),
  setTeamsImportWindow: request<TeamsImportSettings>()(
    REQUEST_CHANNELS.setTeamsImportWindow,
    z.tuple([
      id,
      z
        .number()
        .int()
        .refine((days) => (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days)),
    ]),
    { execution: 'effect' },
  ),
  setTeamsImportChoice: request<TeamsImportSettings>()(
    REQUEST_CHANNELS.setTeamsImportChoice,
    z.tuple([id, id, z.boolean()]),
    { execution: 'effect' },
  ),
  getTeamsSourceStates: request<TeamsSourceState[]>()(REQUEST_CHANNELS.getTeamsSourceStates, none, {
    execution: 'main-state-read',
  }),
  connectTeamsSource: request<TeamsSourceState>()(
    REQUEST_CHANNELS.connectTeamsSource,
    z.tuple([id, z.string().uuid().optional()]),
    {
      execution: 'effect',
    },
  ),
  pauseTeamsSource: request<TeamsSourceState>()(REQUEST_CHANNELS.pauseTeamsSource, z.tuple([id]), {
    execution: 'effect',
  }),
  disconnectTeamsSource: request<TeamsSourceState>()(
    REQUEST_CHANNELS.disconnectTeamsSource,
    z.tuple([id, z.enum(['keep', 'delete'])]),
    { execution: 'effect' },
  ),
  setTeamsAttention: request<void>()(
    REQUEST_CHANNELS.setTeamsAttention,
    z.tuple([id, id, z.enum(ATTENTION_LEVELS).nullable()]),
    { execution: 'effect' },
  ),
  getTeamsRecipients: request<{ id: string; name: string }[]>()(REQUEST_CHANNELS.getTeamsRecipients, z.tuple([id]), {
    execution: 'main-state-read',
  }),
  pickTeamsFiles: request<{ id: string; name: string }[]>()(
    REQUEST_CHANNELS.pickTeamsFiles,
    z.tuple([id, id, id.nullable()]),
    { execution: 'effect' },
  ),
  // Held grants of the shown messages only. Opening a conversation acquires no provider page.
  teamsMessagePermissions: request<TeamsPermissions>()(
    REQUEST_CHANNELS.teamsMessagePermissions,
    z.tuple([
      id,
      id,
      id.nullable(),
      z.array(z.object({ id, revision: z.number().int().nonnegative().safe() }).strict()).max(50),
    ]),
    { execution: 'main-state-read' },
  ),
  previewTeamsFile: request<{ url: string; grantId: string } | null>()(
    REQUEST_CHANNELS.previewTeamsFile,
    z.tuple([id, id, id, id]),
    {
      execution: 'effect',
    },
  ),
  teamsAction: request<TeamsActionResult>()(
    REQUEST_CHANNELS.teamsAction,
    z.tuple([
      z
        .object({
          accountKey: id,
          attempt: id,
          draft: teamsDraftUpdate.pick({ version: true, generation: true }).optional(),
          newChat: z.object({ id, revision: z.number().int().nonnegative().safe() }).strict().optional(),
          action: teamsActionSchema,
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  chatConversations: request<SourceChatPage<SourceConversation>>()(
    REQUEST_CHANNELS.chatConversations,
    z.tuple([cs.conversations]),
    { execution: 'reader' },
  ),
  newMessageDestination: request<import('../newMessageSend').NewMessageDestination>()(
    REQUEST_CHANNELS.newMessageDestination,
    z.tuple([
      z
        .object({
          source: z.enum(['gmail', 'apple-mail', 'outlook-mail', 'slack', 'whatsapp', 'imessage']),
          accountId: id,
          draftId: id,
          attemptId: id,
        })
        .strict(),
    ]),
    { execution: 'reader' },
  ),
  chatRecordTarget: request<ChatRecordTarget | null>()(REQUEST_CHANNELS.chatRecordTarget, z.tuple([cs.native]), {
    execution: 'reader',
  }),
  chatNativeRecord: request<string | null>()(REQUEST_CHANNELS.chatNativeRecord, z.tuple([cs.conversation, cs.native]), {
    execution: 'reader',
  }),
  // unify-teams-shared-surfaces: an earlier Teams link names the Microsoft key; main answers the shared conversation.
  chatTeamsLink: request<{
    conversation: SourceConversationRef;
    messageId: string | null;
    accountKey: string;
  } | null>()(
    REQUEST_CHANNELS.chatTeamsLink,
    z.tuple([
      z.object({ accountId: cs.native, nativeConversationId: cs.native, message: cs.native.nullable() }).strict(),
    ]),
    { execution: 'reader' },
  ),
  chatSelectedMessages: request<ChatMessage[]>()(
    REQUEST_CHANNELS.chatSelectedMessages,
    z.tuple([cs.conversation, z.array(cs.native).max(50)]),
    { execution: 'reader' },
  ),
  chatHistory: request<ChatHistory>()(REQUEST_CHANNELS.chatHistory, z.tuple([cs.history]), { execution: 'reader' }),
  chatThreadExcerpts: request<ChatThreadExcerpt[]>()(
    REQUEST_CHANNELS.chatThreadExcerpts,
    z.tuple([cs.threadExcerpts]),
    { execution: 'reader' },
  ),
  chatThreadReplies: request<ChatThreadReplies>()(REQUEST_CHANNELS.chatThreadReplies, z.tuple([cs.threadReplies]), {
    execution: 'reader',
  }),
  chatThreads: request<ChatThreadPage>()(REQUEST_CHANNELS.chatThreads, z.tuple([cs.threads]), { execution: 'reader' }),
  chatRecipients: request<ChatRecipient[]>()(
    REQUEST_CHANNELS.chatRecipients,
    z.tuple([cs.source, cs.native, z.string().max(512), z.array(cs.native).max(100)]),
    { execution: 'reader' },
  ),
  matchChatRecipients: request<SourceConversationRef | null>()(
    REQUEST_CHANNELS.matchChatRecipients,
    z.tuple([cs.source, cs.native, z.array(cs.recipient).min(1).max(100)]),
    { execution: 'reader' },
  ),
  chatDraftForConversation: request<ChatDraft | null>()(
    REQUEST_CHANNELS.chatDraftForConversation,
    z.tuple([cs.conversation, cs.native.nullable()]),
    { execution: 'reader' },
  ),
  chatDraft: request<ChatDraft | null>()(REQUEST_CHANNELS.chatDraft, z.tuple([z.string().uuid()]), {
    execution: 'reader',
  }),
  addChatDraftFiles: request<void>()(REQUEST_CHANNELS.addChatDraftFiles, z.tuple([z.string().uuid()]), {
    execution: 'effect',
  }),
  removeChatDraftFile: request<void>()(
    REQUEST_CHANNELS.removeChatDraftFile,
    z.tuple([z.string().regex(/^[a-f0-9]{64}$/)]),
    { execution: 'effect' },
  ),
  revealChatDraftFile: request<void>()(
    REQUEST_CHANNELS.revealChatDraftFile,
    z.tuple([z.string().regex(/^[a-f0-9]{64}$/)]),
    { execution: 'effect' },
  ),
  saveChatDraft: request<ChatDraft>()(REQUEST_CHANNELS.saveChatDraft, z.tuple([cs.save]), { execution: 'effect' }),
  discardChatDraft: request<void>()(
    REQUEST_CHANNELS.discardChatDraft,
    z.tuple([z.string().uuid(), z.number().int().min(1)]),
    { execution: 'effect' },
  ),
  chatFavorites: request<ChatFavoritesPage>()(
    REQUEST_CHANNELS.chatFavorites,
    z.tuple([
      z
        .object({
          cursor: z.string().max(4096).optional(),
          limit: z.number().int().min(1).max(50).optional(),
          scope: cs.scope.optional(),
        })
        .strict(),
    ]),
    { execution: 'reader' },
  ),
  setChatFavorite: request<void>()(REQUEST_CHANNELS.setChatFavorite, z.tuple([cs.favorite, z.boolean()]), {
    execution: 'effect',
  }),
  removeChatFavorite: request<void>()(REQUEST_CHANNELS.removeChatFavorite, z.tuple([cs.native]), {
    execution: 'effect',
  }),
  setChatFollow: request<void>()(REQUEST_CHANNELS.setChatFollow, z.tuple([cs.discussion, z.boolean()]), {
    execution: 'effect',
  }),
  markChatRecords: request<void>()(
    REQUEST_CHANNELS.markChatRecords,
    z.tuple([z.array(cs.native).max(50), z.boolean()]),
    { execution: 'effect' },
  ),
  // messaging-polish D9: hide one Not sent or Not confirmed send part from its conversation. Main writes only the
  // dismissal row; it never sends, cancels or changes a part, and never releases a draft.
  dismissChatSend: request<void>()(
    REQUEST_CHANNELS.dismissChatSend,
    z.tuple([z.object({ source: sentChatSource, operationId: sendPartId }).strict()]),
    { execution: 'effect' },
  ),
  // The hidden parts, with their reasons, among the shown parts of a conversation or draft (useConversationSends).
  dismissedChatSends: request<ChatSendDismissal[]>()(
    REQUEST_CHANNELS.dismissedChatSends,
    z.tuple([z.object({ source: sentChatSource, operationIds: z.array(sendPartId).max(1000) }).strict()]),
    { execution: 'reader', read: 'listDismissedChatSends' },
  ),

  // Debug search preview and the source index (basic-rag-search).
  sourceSearchPreviewEnabled: request<boolean>()(REQUEST_CHANNELS.sourceSearchPreviewEnabled, none, {
    execution: 'main-state-read',
  }),
  sourceSearch: request<RagResult>()(
    REQUEST_CHANNELS.sourceSearch,
    z.tuple([
      z
        .object({
          query: z.string(),
          k: z.number().int().min(1).max(50).optional(),
          mode: z.enum(RAG_MODES).optional(),
        })
        .strict(),
      z
        .string()
        .regex(/^[a-zA-Z0-9-]{1,128}$/)
        .optional(),
    ]),
    { execution: 'specialized-read' },
  ),
  cancelSourceSearch: request<void>()(
    REQUEST_CHANNELS.cancelSourceSearch,
    z.tuple([z.string().regex(/^[a-zA-Z0-9-]{1,128}$/)]),
    { execution: 'effect' },
  ),
  sourceSearchStatus: request<RagStatus>()(REQUEST_CHANNELS.sourceSearchStatus, none, {
    execution: 'specialized-read',
  }),
  sourceSearchRebuild: request<RagStatus>()(REQUEST_CHANNELS.sourceSearchRebuild, none, { execution: 'effect' }),
  // Local embedding model (Settings).
  getSourceEmbeddings: request<EmbeddingSnapshot>()(REQUEST_CHANNELS.getSourceEmbeddings, none, {
    execution: 'specialized-read',
  }),
  useInstalledSourceEmbedding: request<EmbeddingSnapshot>()(REQUEST_CHANNELS.useInstalledSourceEmbedding, none, {
    execution: 'effect',
  }),
  downloadSourceEmbedding: request<EmbeddingSnapshot>()(REQUEST_CHANNELS.downloadSourceEmbedding, none, {
    execution: 'effect',
  }),
  cancelSourceEmbedding: request<EmbeddingSnapshot>()(REQUEST_CHANNELS.cancelSourceEmbedding, none, {
    execution: 'effect',
  }),
  disableSourceEmbedding: request<EmbeddingSnapshot>()(REQUEST_CHANNELS.disableSourceEmbedding, none, {
    execution: 'effect',
  }),
  // Debug.
  getStats: request<IndexStats>()(REQUEST_CHANNELS.getStats, none, { execution: 'specialized-read' }),
  rebuildSearchIndex: request<{ rows: number }>()(REQUEST_CHANNELS.rebuildSearchIndex, none, { execution: 'effect' }),
  // Contacts.
  listContacts: request<ContactSummary[]>()(REQUEST_CHANNELS.listContacts, none, {
    execution: 'reader',
    testHook: true,
  }),
  // total and counts come with a first page, or with counts: true (move-list-reads-off-main D6).
  listContactsPage: request<{
    items: ContactSummary[];
    nextCursor: string | null;
    total?: number;
    counts?: Record<ContactFilter, number>;
    statusCounts?: Record<'all' | 'known' | 'unknown', number>;
    updating?: boolean;
  }>()(
    REQUEST_CHANNELS.listContactsPage,
    // `group`: a group's id, or 'none' for Contacts in no group (add-contact-management).
    z.tuple([
      z
        .object({
          limit,
          cursor: cursor.optional(),
          filter: z.enum(CONTACT_FILTERS).optional(),
          counts: z.boolean().optional(),
          query: z.string().max(256).optional(),
          region: z.string().max(10).optional(),
          attention: z.enum(ATTENTION_LEVELS).optional(),
          status: z.enum(['known', 'unknown']).optional(),
          group: z.string().min(1).max(200).optional(),
          // restructure-people-three-tabs D3: personal choices only, and the Recent first order.
          explicit: z.boolean().optional(),
          order: z.enum(['recent', 'name']).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader' },
  ),
  // The user's own Contacts, groups and levels (add-contact-management). Reads go to the reader worker; writes stay on main.
  attentionGroups: request<AttentionGroupsView>()(
    REQUEST_CHANNELS.attentionGroups,
    z.tuple([
      z
        .object({ cursor: cursor.max(512).optional(), limit: z.number().int().min(1).max(50).optional() })
        .strict()
        .optional(),
    ]),
    { execution: 'reader', read: 'attentionGroups' },
  ),
  // restructure-people-three-tabs D6-D8: the board's preview and source chain, and the People › Review queue.
  attentionPreview: request<AttentionPreview>()(
    REQUEST_CHANNELS.attentionPreview,
    z.tuple([
      z
        .object({
          limit: z.union([z.literal(3), z.literal(50)]),
          cursor: cursor.max(512).optional(),
          ids: z.array(id.max(512)).max(50).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'attentionPreview' },
  ),
  contactAttentionSources: request<AttentionSources | null>()(REQUEST_CHANNELS.contactAttentionSources, z.tuple([id]), {
    execution: 'reader',
    read: 'contactAttentionSources',
  }),
  peopleReviewCounts: request<PeopleReviewCounts>()(REQUEST_CHANNELS.peopleReviewCounts, none, {
    execution: 'reader',
    read: 'peopleReviewCounts',
  }),
  listPeopleReview: request<PeopleReviewPage>()(
    REQUEST_CHANNELS.listPeopleReview,
    z.tuple([
      z
        .object({
          section: z.enum(REVIEW_SECTIONS),
          limit: z.number().int().min(1).max(50),
          cursor: cursor.max(512).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'listPeopleReview' },
  ),
  peopleReviewItem: request<PeopleReviewItem | null>()(
    REQUEST_CHANNELS.peopleReviewItem,
    z.tuple([z.object({ kind: z.enum(['contact', 'suggestion', 'name-match']), id: id.max(512) }).strict()]),
    { execution: 'reader', read: 'peopleReviewItem' },
  ),
  attentionPolicy: request<AttentionPolicy>()(REQUEST_CHANNELS.attentionPolicy, none, {
    execution: 'reader',
    read: 'attentionPolicy',
  }),
  setMessageAttention: request<void>()(
    REQUEST_CHANNELS.setMessageAttention,
    z.tuple([
      z.enum(MESSAGE_ATTENTION_TYPES),
      z.enum(['all', ...INBOX_FEED_SOURCES]),
      z.enum(ATTENTION_LEVELS).nullable(),
    ]),
    { execution: 'effect' },
  ),
  setContactAttention: request<{ contactId: string }>()(
    REQUEST_CHANNELS.setContactAttention,
    z.tuple([id, z.enum(ATTENTION_LEVELS).nullable()]),
    { execution: 'effect' },
  ),
  // The window reads Prioritized counts with its grouped conversations (listInboxConversations); e2e and the hot-read probe read these.
  inboxAttentionCounts: request<InboxAttentionCount[]>()(
    REQUEST_CHANNELS.inboxAttentionCounts,
    z.tuple([
      z
        .object({
          unread: z.boolean().optional(),
          source: z.enum(INBOX_FEED_SOURCES).optional(),
          accountId: id.optional(),
        })
        .strict()
        .optional(),
    ]),
    { execution: 'reader', testHook: true, read: 'inboxAttentionCounts' },
  ),
  listContactGroups: request<ContactGroupsView>()(
    REQUEST_CHANNELS.listContactGroups,
    z.tuple([
      z
        .object({ cursor: cursor.max(512).optional(), limit: z.number().int().min(1).max(50).optional() })
        .strict()
        .optional(),
    ]),
    { execution: 'reader', read: 'listContactGroups' },
  ),
  // refresh-people-and-suggest-groups D2: People › Favorites and pinned Groups (reader forwards), and Group presentation.
  listPeopleFavoritesPage: request<PeopleFavoritesPage>()(
    REQUEST_CHANNELS.listPeopleFavoritesPage,
    z.tuple([
      z
        .object({ cursor: cursor.max(512).optional(), limit: z.number().int().min(1).max(50).optional() })
        .strict()
        .optional(),
    ]),
    { execution: 'reader', read: 'listPeopleFavoritesPage' },
  ),
  // refresh-people-and-suggest-groups D10: Group suggestion review. Main adds the current prompt revision to reads.
  listContactGroupSuggestions: request<GroupSuggestionsPage>()(
    REQUEST_CHANNELS.listContactGroupSuggestions,
    z.tuple([
      z
        .object({ cursor: cursor.max(512).optional(), limit: z.number().int().min(1).max(50).optional() })
        .strict()
        .optional(),
    ]),
    { execution: 'reader' },
  ),
  getContactGroupSuggestion: request<GroupSuggestionDetail | null>()(
    REQUEST_CHANNELS.getContactGroupSuggestion,
    z.tuple([z.object({ suggestionId: id }).strict()]),
    { execution: 'reader' },
  ),
  saveContactGroupSuggestionDraft: request<GroupSuggestionDraft>()(
    REQUEST_CHANNELS.saveContactGroupSuggestionDraft,
    z.tuple([
      z
        .object({
          suggestionId: id,
          expectedRevision: z.number().int().min(1),
          patch: z
            .object({
              // No new free-text cap beyond the draft's own: the name is checked as a Group name at creation.
              name: z.string().max(200).optional(),
              level: z.enum(['forward', 'usual', 'quiet']).optional(),
              add: z.array(id).max(500).optional(),
              remove: z.array(id).max(500).optional(),
            })
            .strict(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  searchGroupMemberCandidates: request<GroupMemberCandidatesPage>()(
    REQUEST_CHANNELS.searchGroupMemberCandidates,
    z.tuple([
      z
        .object({
          suggestionId: id,
          query: z.string().max(256),
          cursor: cursor.max(512).optional(),
          limit: z.number().int().min(1).max(50).optional(),
          region: z.string().max(10).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'searchGroupMemberCandidates' },
  ),
  acceptContactGroupSuggestion: request<GroupSuggestionReceipt>()(
    REQUEST_CHANNELS.acceptContactGroupSuggestion,
    z.tuple([
      z
        .object({
          suggestionId: id,
          expectedSuggestionRevision: z.number().int().min(1),
          expectedDraftRevision: z.number().int().min(1),
          expectedContactsRevision: z.string().min(1).max(64),
          requestId: z.string().min(1).max(128),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  dismissContactGroupSuggestion: request<void>()(
    REQUEST_CHANNELS.dismissContactGroupSuggestion,
    z.tuple([z.object({ suggestionId: id, expectedRevision: z.number().int().min(1) }).strict()]),
    { execution: 'effect' },
  ),
  getContactGroupSuggestionStatus: request<GroupSuggestionStatus>()(
    REQUEST_CHANNELS.getContactGroupSuggestionStatus,
    none,
    { execution: 'main-state-read' },
  ),
  retryContactGroupSuggestions: request<{ started: boolean; reason?: string }>()(
    REQUEST_CHANNELS.retryContactGroupSuggestions,
    none,
    { execution: 'effect' },
  ),
  getGroupSuggestionSettings: request<GroupSuggestionSettingsView>()(
    REQUEST_CHANNELS.getGroupSuggestionSettings,
    none,
    { execution: 'main-state-read' },
  ),
  saveGroupSuggestionSettings: request<GroupSuggestionSettingsView>()(
    REQUEST_CHANNELS.saveGroupSuggestionSettings,
    z.tuple([
      z
        .object({
          enabled: z.boolean().optional(),
          // The route fingerprint the disclosure showed; enabling refuses a different current route (route-changed).
          expectedRoute: z.string().min(1).max(300).optional(),
          // No new free-text cap in shared IPC (D3); provider input limits stay visible as failures.
          instructions: z.string().optional(),
          resetInstructions: z.boolean().optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  listIdentitiesPage: request<IdentitiesPage>()(
    REQUEST_CHANNELS.listIdentitiesPage,
    z.tuple([
      z
        .object({ filter: z.enum(IDENTITY_FILTERS), limit, cursor: cursor.optional(), counts: z.boolean().optional() })
        .strict(),
    ]),
    { execution: 'reader', read: 'listIdentitiesPage' },
  ),
  previewIdentity: request<IdentityPreview>()(
    REQUEST_CHANNELS.previewIdentity,
    z.tuple([placeableKind, z.string().max(320)]),
    { execution: 'reader' },
  ),
  contactNameSuggestions: request<NameSuggestion[]>()(REQUEST_CHANNELS.contactNameSuggestions, z.tuple([id]), {
    execution: 'reader',
    read: 'contactNameSuggestions',
  }),
  contactNameSuggestionEvidence: request<NameSuggestionEvidence[]>()(
    REQUEST_CHANNELS.contactNameSuggestionEvidence,
    z.tuple([id, id, z.number().int().min(1).max(20).optional()]),
    { execution: 'reader', read: 'contactNameSuggestionEvidence' },
  ),
  contactNameReviewRevision: request<string>()(
    REQUEST_CHANNELS.contactNameReviewRevision,
    z.tuple([id, placeableKey]),
    { execution: 'reader', read: 'contactNameReviewRevision' },
  ),
  previewContactNameLink: request<NameLinkPreview>()(
    REQUEST_CHANNELS.previewContactNameLink,
    z.tuple([id, id, placeableKey]),
    { execution: 'reader', read: 'previewContactNameLink' },
  ),
  previewContactMerge: request<ContactMergePreview>()(REQUEST_CHANNELS.previewContactMerge, z.tuple([id, id]), {
    execution: 'reader',
    read: 'previewContactMerge',
  }),
  approveContactName: request<NameReviewResult>()(
    REQUEST_CHANNELS.approveContactName,
    z.tuple([
      z
        .object({
          contactId: id,
          identity: placeableKey,
          name: z
            .string()
            .min(1)
            .max(CONTACT_NAME_MAX * 2),
          expectedRevision: reviewRevision,
          attention: z.enum(ATTENTION_LEVELS).optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  dismissContactNameSuggestion: request<void>()(
    REQUEST_CHANNELS.dismissContactNameSuggestion,
    z.tuple([id, id, reviewRevision]),
    { execution: 'effect' },
  ),
  undoContactNameReview: request<void>()(REQUEST_CHANNELS.undoContactNameReview, z.tuple([id]), {
    execution: 'effect',
  }),
  confirmContactNameLink: request<{ contactId: string; pending: true }>()(
    REQUEST_CHANNELS.confirmContactNameLink,
    z.tuple([linkPreview, z.boolean()]),
    { execution: 'effect' },
  ),
  createContact: request<{ contactId: string }>()(
    REQUEST_CHANNELS.createContact,
    z.tuple([
      z
        .object({
          name: z
            .string()
            .min(1)
            .max(CONTACT_NAME_MAX * 2),
          relationship: z
            .string()
            .max(RELATIONSHIP_MAX * 2)
            .nullable()
            .optional(),
          groupIds: z.array(id).max(100).optional(),
          identities: z
            .array(
              z
                .object({
                  kind: placeableKind,
                  value: z.string().min(1).max(320),
                  placement: z.enum(['move', 'share']),
                  knownHolders: z.array(id).max(50).optional(),
                })
                .strict(),
            )
            .max(50)
            .optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  updateContactProfile: request<{ contactId: string }>()(
    REQUEST_CHANNELS.updateContactProfile,
    z.tuple([
      id,
      z
        .object({
          name: z
            .string()
            .max(CONTACT_NAME_MAX * 2)
            .nullable()
            .optional(),
          relationship: z
            .string()
            .max(RELATIONSHIP_MAX * 2)
            .nullable()
            .optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  // The second argument is the detailsRevision the Reset details… dialog previewed; main refuses a stale one (details-changed).
  resetContactDetails: request<{ contactId: string; exists: boolean }>()(
    REQUEST_CHANNELS.resetContactDetails,
    z.tuple([id, z.string()]),
    { execution: 'effect' },
  ),
  deleteContact: request<{ contactId: string; exists: boolean }>()(
    REQUEST_CHANNELS.deleteContact,
    z.tuple([id, z.string()]),
    { execution: 'effect' },
  ),
  setContactHidden: request<{ contactId: string }>()(REQUEST_CHANNELS.setContactHidden, z.tuple([id, z.boolean()]), {
    execution: 'effect',
  }),
  attachIdentity: request<{ contactId: string }>()(
    REQUEST_CHANNELS.attachIdentity,
    z.tuple([id, placeableKind, z.string().min(1).max(320), z.enum(['move', 'share']), z.array(id).max(50).optional()]),
    { execution: 'effect' },
  ),
  detachIdentity: request<{ contactId: string }>()(REQUEST_CHANNELS.detachIdentity, z.tuple([id, placeableKey]), {
    execution: 'effect',
  }),
  // The fourth argument is the holders the Identities row showed when Change… opened; main refuses a stale one (holders-changed).
  setIdentityHolders: request<void>()(
    REQUEST_CHANNELS.setIdentityHolders,
    z.tuple([
      placeableKey,
      z.array(id).min(1).max(20),
      z
        .string()
        .max(SHARE_LABEL_MAX * 2)
        .nullable()
        .optional(),
      z.array(id).max(50).optional(),
    ]),
    { execution: 'effect' },
  ),
  createContactGroup: request<ContactGroup>()(
    REQUEST_CHANNELS.createContactGroup,
    z.tuple([
      z
        .string()
        .min(1)
        .max(GROUP_NAME_MAX * 2),
      z.enum(CONTACT_LEVELS).optional(),
    ]),
    { execution: 'effect' },
  ),
  renameContactGroup: request<void>()(
    REQUEST_CHANNELS.renameContactGroup,
    z.tuple([
      id,
      z
        .string()
        .min(1)
        .max(GROUP_NAME_MAX * 2),
    ]),
    { execution: 'effect' },
  ),
  deleteContactGroup: request<void>()(REQUEST_CHANNELS.deleteContactGroup, z.tuple([id]), { execution: 'effect' }),
  setContactGroupLevel: request<void>()(REQUEST_CHANNELS.setContactGroupLevel, z.tuple([id, z.enum(CONTACT_LEVELS)]), {
    execution: 'effect',
  }),
  setContactLevelDefaults: request<void>()(
    REQUEST_CHANNELS.setContactLevelDefaults,
    z.tuple([
      z
        .object({
          favorites: z.enum(CONTACT_LEVELS).optional(),
          everyone: z.enum(CONTACT_LEVELS).optional(),
          services: z.enum(CONTACT_LEVELS).optional(),
          unknown: z.enum(CONTACT_LEVELS).optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  addContactToGroup: request<void>()(REQUEST_CHANNELS.addContactToGroup, z.tuple([id, id]), { execution: 'effect' }),
  removeContactFromGroup: request<void>()(REQUEST_CHANNELS.removeContactFromGroup, z.tuple([id, id]), {
    execution: 'effect',
  }),
  getContactComposition: request<ContactComposition | null>()(REQUEST_CHANNELS.getContactComposition, z.tuple([id]), {
    execution: 'reader',
    read: 'getContactComposition',
  }),
  // A Contact decision answers once its row is committed; the regrouping runs in the backfill worker and is
  // announced as a Contacts change (refactoring-roadmap-2026-10 D8).
  splitContactIdentity: request<{ pending: true }>()(
    REQUEST_CHANNELS.splitContactIdentity,
    z.tuple([id, identityKey]),
    { execution: 'effect' },
  ),
  // The third argument is previewContactMerge's digest: main refuses merge-changed or merge-same (D3).
  mergeContacts: request<{ pending: true }>()(
    REQUEST_CHANNELS.mergeContacts,
    z.tuple([id, id, z.string().min(1).max(128)]),
    { execution: 'effect' },
  ),
  decideContactNameMatch: request<{ ok: true; pending?: true } | { ok: false; reason: 'changed' }>()(
    REQUEST_CHANNELS.decideContactNameMatch,
    z.tuple([
      z
        .object({
          contactId: id,
          revision: z.string().min(1).max(128),
          action: z.enum(['merge', 'dismiss']),
          selected: z.array(id).max(50),
        })
        .strict()
        .refine(({ action, selected }) =>
          action === 'dismiss'
            ? selected.length === 0
            : selected.length >= 2 && new Set(selected).size === selected.length,
        ),
    ]),
    { execution: 'effect' },
  ),
  setContactKind: request<{ pending: true }>()(REQUEST_CHANNELS.setContactKind, z.tuple([id, z.enum(CONTACT_KINDS)]), {
    execution: 'effect',
  }),
  // The second argument is the correction as listed (its kind, time and every row it stands for: a split's
  // cuts): main refuses decision-changed unless all still stand, so a stale Undo never removes a newer decision (D3).
  undoContactDecision: request<{ pending: true }>()(
    REQUEST_CHANNELS.undoContactDecision,
    z.tuple([
      id,
      z
        .object({
          decision: z.enum(['merge', 'split']),
          decidedAt: z.number().int().nonnegative(),
          pairs: z
            .array(z.object({ a: identityKey, b: identityKey }).strict())
            .min(1)
            .max(10_000),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  listAppleSourceCards: request<AppleSourceCardPage>()(
    REQUEST_CHANNELS.listAppleSourceCards,
    z.tuple([cursor.nullable(), limit, id.optional()]),
    { execution: 'reader' },
  ),
  getAppleSourceCard: request<AppleSourceCardDetail | null>()(
    REQUEST_CHANNELS.getAppleSourceCard,
    z.tuple([id, id.optional()]),
    {
      execution: 'reader',
    },
  ),
  googleCardAccounts: request<GoogleCardAccount[]>()(REQUEST_CHANNELS.googleCardAccounts, none, {
    execution: 'reader',
  }),
  listGoogleSourceCards: request<GoogleSourceCardPage>()(
    REQUEST_CHANNELS.listGoogleSourceCards,
    z.tuple([id, cursor.nullable(), limit]),
    { execution: 'reader' },
  ),
  getGoogleSourceCard: request<GoogleSourceCardDetail | null>()(
    REQUEST_CHANNELS.getGoogleSourceCard,
    z.tuple([id, id]),
    { execution: 'reader' },
  ),
  getContact: request<ContactDetail | null>()(REQUEST_CHANNELS.getContact, z.tuple([id]), {
    execution: 'reader',
    read: 'getContact',
  }),
  getContactForSourceCard: request<string | null>()(REQUEST_CHANNELS.getContactForSourceCard, z.tuple([id]), {
    execution: 'reader',
  }),
  listContactInteractions: request<ContactInteractionPage>()(
    REQUEST_CHANNELS.listContactInteractions,
    z.tuple([
      id,
      z
        .object({
          limit,
          cursor: cursor.optional(),
          sources: z.array(z.enum(CONTACT_INTERACTION_SOURCES)).max(CONTACT_INTERACTION_SOURCES.length).optional(),
          scope: z.literal('exchanges').optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'listContactInteractions' },
  ),
  listContactUpcomingEvents: request<ContactUpcomingPage>()(
    REQUEST_CHANNELS.listContactUpcomingEvents,
    z.tuple([
      id,
      z
        .object({
          limit: z.union([z.literal(1), z.literal(50)]),
          now: z.number().int().safe(),
          timeZone: z
            .string()
            .min(1)
            .max(100)
            .refine((zone) => {
              try {
                new Intl.DateTimeFormat('en-US', { timeZone: zone });
                return true;
              } catch {
                return false;
              }
            }),
          cursor: cursor.max(4096).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'listContactUpcomingEvents' },
  ),
  getContactSourceCounts: request<ContactSourceCounts>()(
    REQUEST_CHANNELS.getContactSourceCounts,
    z.tuple([id, z.literal('exchanges').optional()]),
    {
      execution: 'reader',
      read: 'contactSourceCounts',
    },
  ),
  getContactInteractionText: request<ContactInteractionText | null>()(
    REQUEST_CHANNELS.getContactInteractionText,
    z.tuple([id, id, z.literal('exchanges').optional()]),
    { execution: 'reader', read: 'contactInteractionText' },
  ),
  // native-email-rendering D11: the Contact page's email pane, the Inbox reader on the opened email's held thread.
  contactEmailThread: request<ContactEmailThreadTarget | null>()(
    REQUEST_CHANNELS.contactEmailThread,
    z.tuple([ces.selection]),
    { execution: 'reader', read: 'contactEmailThread' },
  ),
  readContactEmailHistory: request<InboxEmailHistory>()(
    REQUEST_CHANNELS.readContactEmailHistory,
    z.tuple([ces.email]),
    { execution: 'reader', read: 'readContactEmailHistory' },
  ),
  inspectContactEmail: request<InspectionDetail | null>()(
    REQUEST_CHANNELS.inspectContactEmail,
    z.tuple([ces.inspect]),
    { execution: 'reader', read: 'inspectContactEmail' },
  ),
  readContactSlackThread: request<ContactSlackThread | null>()(
    REQUEST_CHANNELS.readContactSlackThread,
    z.tuple([
      z
        .object({
          contactId: id,
          recordId: id,
          generation: z.number().int().nonnegative().optional(),
          cursor: cursor.optional(),
          direction: z.enum(['older', 'newer']).optional(),
          limit: z.number().int().min(1).max(50),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'readContactSlackThread' },
  ),
  // add-contact-ask-and-reply: a Contact's Ask pane and reply box (D146, D148).
  contactAskChats: request<ChatSummary[]>()(REQUEST_CHANNELS.contactAskChats, z.tuple([id]), {
    execution: 'reader',
    read: 'contactAskChats',
  }),
  contactReplyChannels: request<ContactReplyChannel[]>()(REQUEST_CHANNELS.contactReplyChannels, z.tuple([id]), {
    execution: 'reader',
    read: 'contactReplyChannels',
  }),
  /** The channel the user chose in a Contact's reply box, and the draft it reopens there (D148). */
  setContactReplyChannel: request<void>()(
    REQUEST_CHANNELS.setContactReplyChannel,
    z.tuple([
      z
        .object({
          contactId: id,
          source: z.enum(CONTACT_REPLY_SOURCES),
          accountId: id,
          address: z.string().min(1).max(320),
          draftRef: z.string().max(200).nullable(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  /** The reply box found a channel's kept draft gone without the user acting: forget it, keeping the choice's time. */
  clearContactReplyDraft: request<void>()(
    REQUEST_CHANNELS.clearContactReplyDraft,
    z.tuple([
      z
        .object({
          contactId: id,
          source: z.enum(CONTACT_REPLY_SOURCES),
          accountId: id,
          draftRef: z.string().min(1).max(200),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  // Content: inspection and stored files.
  /**
   * A record's local media grant. Only the retained-record detail owner (the Content page) declares
   * 'retained-detail'; every other reader is refused a record retained Deleted at source (retain-deleted-source-records).
   */
  contentMedia: request<ContentMediaManifest | null>()(
    REQUEST_CHANNELS.contentMedia,
    z.tuple([id, fileId.optional(), fileId.optional(), z.literal('retained-detail').optional()]),
    { execution: 'specialized-read' },
  ),
  /** A Contact conversation's thumbnail grants for the records in view (D106). */
  contactMediaPreviews: request<ContentMediaManifest[]>()(
    REQUEST_CHANNELS.contactMediaPreviews,
    z.tuple([z.array(id).min(1).max(20)]),
    { execution: 'specialized-read' },
  ),
  prepareContentMedia: request<ContentMediaDescriptor | null>()(
    REQUEST_CHANNELS.prepareContentMedia,
    z.tuple([
      z
        .object({
          grantId: fileId,
          fileId,
          requestId: fileId,
          page: z.number().int().min(0).max(99),
          normalize: z.boolean(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  openContentPdf: request<boolean>()(REQUEST_CHANNELS.openContentPdf, z.tuple([fileId, fileId]), {
    execution: 'effect',
  }),
  releaseContentMedia: request<void>()(
    REQUEST_CHANNELS.releaseContentMedia,
    z.tuple([z.string().regex(/^[0-9a-f]{64}$/)]),
    { execution: 'effect' },
  ),
  saveSourceFileCopy: request<void>()(REQUEST_CHANNELS.saveSourceFileCopy, z.tuple([fileId]), { execution: 'effect' }),
  attachmentAction: request<void>()(
    REQUEST_CHANNELS.attachmentAction,
    z.tuple([fileId, z.enum(['retry', 'cancel', 'reveal', 'fetch', 'view'])]),
    { execution: 'effect' },
  ),
  inspectionSummaries: request<InspectionSummary[]>()(REQUEST_CHANNELS.inspectionSummaries, none, {
    execution: 'reader',
  }),
  listInspectedContent: request<InspectionPage>()(
    REQUEST_CHANNELS.listInspectedContent,
    z.tuple([
      z
        .object({ source: z.enum(INSPECTION_SOURCES), accountId: id.optional(), cursor: cursor.optional(), limit })
        .strict(),
    ]),
    { execution: 'reader', read: 'listInspectedContent' },
  ),
  readAccountContent: request<AccountContentResult>()(
    REQUEST_CHANNELS.readAccountContent,
    z.tuple([
      z
        .object({
          brand: z.enum(BRAND_IDS as [(typeof BRAND_IDS)[number], ...(typeof BRAND_IDS)[number][]]),
          key: z.string().min(1).max(65_536),
          source: z.union([z.literal('all'), z.enum(INSPECTION_SOURCES)]).optional(),
          cursor: cursor.optional(),
          issueCursor: cursor.optional(),
          limit: z.number().int().min(1).max(50),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'readAccountContent' },
  ),
  listInboxSource: request<InboxListPage>()(
    REQUEST_CHANNELS.listInboxSource,
    z.tuple([
      z
        .object({
          source: z.enum(INBOX_FEED_SOURCES),
          accountId: id.optional(),
          cursor: cursor.optional(),
          limit: z.number().int().min(1).max(50),
          unread: z.boolean().optional(),
          mode: z.enum(['standard', 'prioritized']).optional(),
          bucket: z.enum(['attention', 'caught-up', 'muted']).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'listInboxSource' },
  ),
  /** Eligible Inbox items per account; `unread` counts only the unread ones (inbox-unread-filter). */
  inboxAccountCounts: request<InboxAccountCount[]>()(
    REQUEST_CHANNELS.inboxAccountCounts,
    z.tuple([z.object({ unread: z.boolean().optional() }).strict().optional()]),
    { execution: 'reader', read: 'inboxAccountCounts' },
  ),
  inspectContent: request<InspectionDetail | null>()(
    REQUEST_CHANNELS.inspectContent,
    z.tuple([
      id,
      z
        .object({
          brand: z.enum(BRAND_IDS as [(typeof BRAND_IDS)[number], ...(typeof BRAND_IDS)[number][]]),
          key: z.string().min(1).max(65536),
          source: z.union([z.literal('all'), z.enum(INSPECTION_SOURCES)]).optional(),
        })
        .strict()
        .optional(),
    ]),
    {
      execution: 'reader',
    },
  ),
  /**
   * Delete from Brief (retain-deleted-source-records, design Decision 5): the readonly preview of one record's scope and
   * the token a confirmation must present. Only the stored record ID crosses; null when there is nothing to delete.
   */
  sourceRecordDeletePreview: request<RecordDeletePreview | null>()(
    REQUEST_CHANNELS.sourceRecordDeletePreview,
    z.tuple([z.object({ recordId: id }).strict()]),
    { execution: 'reader', read: 'sourceRecordDeletePreview' },
  ),
  /**
   * Accept a confirmed Delete from Brief in main (the one acceptance owner: every window drops the record's evidence at
   * once). Rejects `stale-delete-preview` when the record's scope changed since the preview.
   */
  sourceRecordDelete: request<RecordPurgeJob>()(
    REQUEST_CHANNELS.sourceRecordDelete,
    z.tuple([z.object({ recordId: id, token: z.string().min(1).max(128) }).strict()]),
    { execution: 'effect' },
  ),
  /** The record's newest Delete from Brief cleanup (content-free); null when it has none. */
  sourceRecordPurgeProgress: request<RecordPurgeProgress | null>()(
    REQUEST_CHANNELS.sourceRecordPurgeProgress,
    z.tuple([z.object({ recordId: id }).strict()]),
    { execution: 'reader', read: 'sourceRecordPurgeProgress' },
  ),
  /** Retry a failed Delete from Brief cleanup by its job's identity. */
  retrySourceRecordPurge: request<void>()(
    REQUEST_CHANNELS.retrySourceRecordPurge,
    z.tuple([z.object({ jobId: z.string().uuid() }).strict()]),
    { execution: 'effect' },
  ),
  /** The bounded upgrade's honest progress (plan section 8): complete only once every phase finished. */
  sourceVersionBackfillStatus: request<SourceVersionBackfillStatus>()(
    REQUEST_CHANNELS.sourceVersionBackfillStatus,
    none,
    { execution: 'reader', read: 'sourceVersionBackfillStatus' },
  ),
  inspectInboxContent: request<InboxDetailResult>()(
    REQUEST_CHANNELS.inspectInboxContent,
    z.tuple([id, z.enum(['standard', 'prioritized']).optional()]),
    { execution: 'reader' },
  ),
  /** Inbox's All sources feed (inbox-all-sources): every account of mail and chats, merged newest first. */
  listInboxFeed: request<InboxListPage>()(
    REQUEST_CHANNELS.listInboxFeed,
    z.tuple([
      z
        .object({
          cursor: cursor.optional(),
          limit: z.number().int().min(1).max(50),
          unread: z.boolean().optional(),
          mode: z.enum(['standard', 'prioritized']).optional(),
          bucket: z.enum(['attention', 'caught-up', 'muted']).optional(),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'listInboxFeed' },
  ),
  /** Inbox read state, kept in Brief only (recordReadState.ts): true read, false unread. Never written to a provider. */
  setRecordRead: request<void>()(REQUEST_CHANNELS.setRecordRead, z.tuple([id, z.boolean()]), { execution: 'effect' }),
  // native-email-rendering: a full reader's original view; recording the open makes it an effect, not a reader read.
  emailOriginal: request<EmailOriginal | null>()(REQUEST_CHANNELS.emailOriginal, z.tuple([id]), {
    execution: 'effect',
  }),
  releaseEmailOriginal: request<void>()(
    REQUEST_CHANNELS.releaseEmailOriginal,
    z.tuple([z.string().regex(/^[0-9a-f]{64}$/)]),
    { execution: 'effect' },
  ),
  // Search.
  search: request<SearchResults>()(
    REQUEST_CHANNELS.search,
    z.tuple([
      z.string(),
      z
        .object({
          perGroupLimit: limit.optional(),
          group: z.enum(SEARCH_GROUP_IDS).optional(),
          contactId: id.optional(),
        })
        .strict()
        .optional(),
    ]),
    { execution: 'specialized-read' },
  ),
  // Keyword-match counts for the Search page's tabs, asked after the results land (add-search-source-filters).
  searchCounts: request<SearchCounts>()(REQUEST_CHANNELS.searchCounts, z.tuple([z.string(), id.optional()]), {
    execution: 'specialized-read',
  }),
  onlineDriveSearch: request<DriveOnlineSearchResult>()(
    REQUEST_CHANNELS.onlineDriveSearch,
    z.tuple([z.string().min(2).max(256)]),
    { execution: 'specialized-read' },
  ),
  cancelOnlineDriveSearch: request<void>()(REQUEST_CHANNELS.cancelOnlineDriveSearch, none, { execution: 'effect' }),
  resolveDriveHit: request<string | null>()(
    REQUEST_CHANNELS.resolveDriveHit,
    z.tuple([id, z.string().min(1).max(1024), z.string().uuid()]),
    { execution: 'specialized-read' },
  ),
  cancelDriveHit: request<void>()(REQUEST_CHANNELS.cancelDriveHit, z.tuple([z.string().uuid()]), {
    execution: 'effect',
  }),
  drivePreview: request<DrivePreview>()(REQUEST_CHANNELS.drivePreview, z.tuple([id]), {
    execution: 'specialized-read',
  }),
  releaseDrivePreview: request<void>()(
    REQUEST_CHANNELS.releaseDrivePreview,
    z.tuple([z.string().regex(/^[0-9a-f]{64}$/)]),
    { execution: 'effect' },
  ),
  openDriveFile: request<boolean>()(REQUEST_CHANNELS.openDriveFile, z.tuple([id]), { execution: 'effect' }),
  // Settings and sources.
  getPreferences: request<Preferences>()(REQUEST_CHANNELS.getPreferences, none, { execution: 'main-state-read' }),
  setPreferences: request<Preferences>()(
    REQUEST_CHANNELS.setPreferences,
    z.tuple([
      z
        .object({
          permissions: z
            .object({
              contacts: z.enum(PERMISSION_STATES).optional(),
              calendars: z.enum(PERMISSION_STATES).optional(),
              full_disk_access: z.enum(PERMISSION_STATES).optional(),
              automation: z.enum(PERMISSION_STATES).optional(),
            })
            .strict()
            .optional(),
          fda_check_pending: z.boolean().optional(),
          automaticDownloads: z
            .record(
              z.string(),
              z.union([z.literal(5), z.literal(10), z.literal(25), z.literal(50), z.literal(100), z.literal('manual')]),
            )
            .optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  // First-run Setup's saved choices (self-contained-mac-install D6): null until the page first changes something.
  getSetup: request<SetupState | null>()(REQUEST_CHANNELS.getSetup, none, { execution: 'main-state-read' }),
  // A partial update returning the whole Setup. It records intent only: nothing here connects, prompts or downloads.
  updateSetup: request<SetupState>()(
    REQUEST_CHANNELS.updateSetup,
    z.tuple([
      z
        .object({
          status: z.enum(SETUP_STATUSES as [SetupState['status'], ...SetupState['status'][]]).optional(),
          checked: z
            .array(z.string().refine((kind) => (SOURCE_DESCRIPTOR_KINDS as readonly string[]).includes(kind)))
            .max(SOURCE_DESCRIPTOR_KINDS.length)
            .optional(),
          importWindow: z
            .number()
            .refine((d) => (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(d), 'invalid-window')
            .nullable()
            .optional(),
          startedFrom: z
            .enum(SETUP_STARTED_FROM as [SetupState['startedFrom'], ...SetupState['startedFrom'][]])
            .optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  // The emoji picker's recent list (add-emoji-reactions-and-picker D7), newest first. Adding one returns the new list.
  getRecentEmoji: request<RecentEmoji[]>()(REQUEST_CHANNELS.getRecentEmoji, none, { execution: 'main-state-read' }),
  addRecentEmoji: request<RecentEmoji[]>()(
    REQUEST_CHANNELS.addRecentEmoji,
    z.tuple([
      z.union([
        z.object({ char: z.string().min(1).max(64) }).strict(),
        z.object({ custom: z.string().regex(SLACK_CUSTOM_NAME), accountId: z.string().uuid() }).strict(),
      ]),
    ]),
    { execution: 'effect' },
  ),
  getWhatsappHistory: request<WhatsappHistory>()(REQUEST_CHANNELS.getWhatsappHistory, none, {
    execution: 'specialized-read',
  }),
  listConnectorStatus: request<ConnectorState[]>()(REQUEST_CHANNELS.listConnectorStatus, none, {
    execution: 'main-state-read',
  }),
  listSourceSyncStatus: request<SourceSyncSnapshot[]>()(REQUEST_CHANNELS.listSourceSyncStatus, none, {
    execution: 'specialized-read',
  }),
  /**
   * The items and parts that 1 account's runs set aside (make-source-imports-resilient task 2.5): kind, reason code
   * and times, oldest first, with no provider key.
   */
  checkConnections: request<void>()(
    REQUEST_CHANNELS.checkConnections,
    z.tuple([z.object({ accountId: id.optional() }).strict()]),
    { execution: 'effect' },
  ),
  retrySourceRead: request<boolean>()(REQUEST_CHANNELS.retrySourceRead, z.tuple([id]), { execution: 'effect' }),
  sourceSetAside: request<SetAsideEntry[]>()(REQUEST_CHANNELS.sourceSetAside, z.tuple([id]), {
    execution: 'specialized-read',
  }),
  connectConnector: request<ConnectorState>()(
    REQUEST_CHANNELS.connectConnector,
    z.tuple([
      connectorId,
      z
        .object({
          backfillDays: z.number().int().min(1).max(3650).optional(),
          accountKey: z.string().min(1).optional(),
          googlePermissions: z.boolean().optional(),
          /** Bind a signed-in session that the user chose after `several-signed-in`, with no window (D3). */
          chooseSignedIn: z.boolean().optional(),
          browserSignInRequestId: z.string().uuid().optional(),
          context: z.enum(['personal', 'work', 'ambiguous']).optional(),
        })
        .strict()
        .optional(),
    ]),
    { execution: 'effect' },
  ),
  /** Obsidian (D100): relabel one vault's notes; main owns the vault, nothing is re-read. */
  setObsidianVaultContext: request<ConnectorState>()(
    REQUEST_CHANNELS.setObsidianVaultContext,
    z.tuple([id, z.enum(['personal', 'work', 'ambiguous'])]),
    { execution: 'effect' },
  ),
  /** Obsidian (D103): main builds the obsidian:// request from the stored note; no URL or path comes from here. */
  openInObsidian: request<{ ok: true } | { ok: false; error: string }>()(
    REQUEST_CHANNELS.openInObsidian,
    z.tuple([id]),
    { execution: 'effect' },
  ),
  /** Slack: one workspace's channel picker (catalog, selection, suggestion signals). */
  getSlackPicker: request<SlackPicker>()(REQUEST_CHANNELS.getSlackPicker, z.tuple([id]), {
    execution: 'reader',
  }),
  /** Slack: the picker's retry; reads the catalog again (never read, failed, or 6 h old) or searches suggestions again (at most once a minute), then the picker shows them loading. */
  refreshSlackPicker: request<SlackPicker>()(
    REQUEST_CHANNELS.refreshSlackPicker,
    z.tuple([id, z.enum(['catalog', 'suggestions'])]),
    { execution: 'effect' },
  ),
  /** Slack: save the picker; the first (or next) check follows. Refused while the catalog has never been read. */
  setSlackSelection: request<ConnectorState>()(
    REQUEST_CHANNELS.setSlackSelection,
    z.tuple([
      id,
      z
        .array(z.object({ conversationId: z.string().regex(/^[CDG][A-Z0-9]{2,40}$/), selected: z.boolean() }).strict())
        .max(10_000),
    ]),
    { execution: 'effect' },
  ),
  /** Slack: the workspace's import window, from the shared choices. */
  setSlackWindow: request<ConnectorState>()(
    REQUEST_CHANNELS.setSlackWindow,
    z.tuple([
      id,
      z
        .number()
        .int()
        .refine((d) => (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(d), 'invalid-window'),
    ]),
    { execution: 'effect' },
  ),
  /** Slack (D120): the user confirmed Free up space for one workspace. */
  freeSlackFiles: request<{ files: number; bytes: number }>()(REQUEST_CHANNELS.freeSlackFiles, z.tuple([id]), {
    execution: 'effect',
  }),
  /** A missing `retention` is refused by the retention rules themselves (a missing choice never deletes). */
  disconnectConnector: request<ConnectorState>()(
    REQUEST_CHANNELS.disconnectConnector,
    z.tuple([
      connectorId,
      z
        .object({ retention: z.enum(['keep', 'delete']).optional(), accountId: id.optional() })
        .strict()
        .optional(),
    ]),
    { execution: 'effect' },
  ),
  retrySourceRetention: request<'complete' | 'pending' | 'unavailable'>()(
    REQUEST_CHANNELS.retrySourceRetention,
    z.tuple([id]),
    { execution: 'effect' },
  ),
  /** The upgrade notice of the browser session (add-browser-session-sources D9), or null when none shows. */
  browserUpgradeNotice: request<BrowserUpgradeNotice | null>()(REQUEST_CHANNELS.browserUpgradeNotice, none, {
    execution: 'main-state-read',
  }),
  /** Settings showed the upgrade notice: the removal of earlier local Apple data can start (D9 step 5). */
  browserUpgradeNoticeShown: request<void>()(REQUEST_CHANNELS.browserUpgradeNoticeShown, none, {
    execution: 'effect',
  }),
  /** The accounts that Repair sign-ins offers, with their count (add-browser-session-sources D17). */
  browserRepairCandidates: request<{ count: number; candidates: readonly BrowserRepairCandidate[] }>()(
    REQUEST_CHANNELS.browserRepairCandidates,
    none,
    { execution: 'main-state-read' },
  ),
  /** Repair sign-ins: the one request that opens the browser for every account that needs sign-in. */
  browserRepairStart: request<BrowserRepairResult>()(
    REQUEST_CHANNELS.browserRepairStart,
    z.tuple([z.string().uuid().optional()]),
    {
      execution: 'effect',
    },
  ),
  /**
   * Check again: reads the identity of a source's account that shows "Brief needs an update", and returns its state
   * after the read (add-browser-session-sources D7). It reads only, and writes nothing at the provider.
   */
  /** The signed-in sessions that a Connect found and did not bind, for the user to choose (D3). */
  browserSignedInChoices: request<readonly BrowserSignedInChoice[]>()(REQUEST_CHANNELS.browserSignedInChoices, none, {
    execution: 'main-state-read',
  }),
  /** The current sign-in progress of every provider, for a window that opens during a sign-in (D1). */
  browserSignInProgress: request<readonly BrowserSignInProgress[]>()(REQUEST_CHANNELS.browserSignInProgress, none, {
    execution: 'main-state-read',
  }),
  /** Cancels the specified visible sign-in attempt, including a repair. */
  browserSignInCancel: request<boolean>()(
    REQUEST_CHANNELS.browserSignInCancel,
    z.tuple([z.number().int().positive()]),
    {
      execution: 'effect',
    },
  ),
  /** Not now: the user closes the list of signed-in sessions of a provider. Binds nothing. */
  dismissBrowserSignedInChoice: request<void>()(
    REQUEST_CHANNELS.dismissBrowserSignedInChoice,
    z.tuple([z.enum(['google', 'microsoft', 'slack', 'whatsapp', 'apple'])]),
    { execution: 'effect' },
  ),
  checkBrowserAccount: request<BrowserCheckOutcome>()(
    REQUEST_CHANNELS.checkBrowserAccount,
    z.tuple([connectorId, id]),
    {
      execution: 'effect',
    },
  ),
  deleteSourceData: request<ConnectorState>()(
    REQUEST_CHANNELS.deleteSourceData,
    z.tuple([connectorId, z.object({ accountId: id.optional() }).strict().optional()]),
    { execution: 'effect' },
  ),
  /** With `accountId`, stop that source account (Google); without, the source's pending Connect or Google sign-in. */
  cancelConnect: request<ConnectorState>()(
    REQUEST_CHANNELS.cancelConnect,
    z.tuple([connectorId, z.object({ accountId: id.optional() }).strict().optional()]),
    { execution: 'effect' },
  ),
  openExternal: request<void>()(REQUEST_CHANNELS.openExternal, z.tuple([z.string().min(1)]), { execution: 'effect' }),
  // Full Disk Access.
  // Read-only: opens the iMessage chat.db read-only. Setup re-checks Full Disk Access with it when Brief's window regains focus.
  probeFda: request<'granted' | 'denied' | 'no-file'>()(REQUEST_CHANNELS.probeFda, none, {
    execution: 'main-state-read',
  }),
  getAppBundlePath: request<string>()(REQUEST_CHANNELS.getAppBundlePath, none, { execution: 'main-state-read' }),
  getBootBanner: request<'fda-granted' | 'fda-still-denied' | null>()(REQUEST_CHANNELS.getBootBanner, none, {
    execution: 'effect',
  }),
  requestFdaRestart: request<void>()(REQUEST_CHANNELS.requestFdaRestart, none, { execution: 'effect' }),
  startFdaWatcher: request<boolean>()(REQUEST_CHANNELS.startFdaWatcher, none, { execution: 'effect' }),
  stopFdaWatcher: request<void>()(REQUEST_CHANNELS.stopFdaWatcher, none, { execution: 'effect' }),
  // Ask (mcp-tool-ask).
  askSend: request<{ chatId: string; userMessageId: string; assistantMessageId: string }>()(
    REQUEST_CHANNELS.askSend,
    z.tuple([
      z
        .object({
          chatId: id.nullable(),
          parentMessageId: id.nullable(),
          question: z.string(),
          mention: z
            .object({ contactId: id, start: z.number().int().nonnegative(), end: z.number().int().positive() })
            .strict()
            .optional(),
          contextRecordIds: z.array(id).max(20).optional(),
          // A first question asked from this Contact's page links the new chat to it (add-contact-ask-and-reply D146).
          contactId: id.optional(),
        })
        .strict(),
    ]),
    { execution: 'effect' },
  ),
  askRegenerate: request<{ assistantMessageId: string }>()(
    REQUEST_CHANNELS.askRegenerate,
    z.tuple([z.object({ userMessageId: id }).strict()]),
    { execution: 'effect' },
  ),
  askCancel: request<void>()(REQUEST_CHANNELS.askCancel, z.tuple([z.object({ assistantMessageId: id }).strict()]), {
    execution: 'effect',
  }),
  // Whether each cloud Ask backend's key is set, and where it comes from: never the key (complete-uat-ws06-ask-sessions
  // D3, self-contained-mac-install D3).
  getAskBackendReadiness: request<AskBackendReadiness>()(REQUEST_CHANNELS.getAskBackendReadiness, none, {
    execution: 'main-state-read',
  }),
  // Save or remove a cloud Ask key (self-contained-mac-install D3): write-only. The key crosses renderer → main here,
  // once; both return each backend's status, never a key.
  saveAskKey: request<Record<KeyedAskBackendId, AskKeyStatus>>()(
    REQUEST_CHANNELS.saveAskKey,
    z.tuple([z.object({ backend: savedAskKeyBackend, key: z.string().max(512) }).strict()]),
    { execution: 'effect' },
  ),
  removeAskKey: request<Record<KeyedAskBackendId, AskKeyStatus>>()(
    REQUEST_CHANNELS.removeAskKey,
    z.tuple([z.object({ backend: savedAskKeyBackend }).strict()]),
    { execution: 'effect' },
  ),
  // llmapi.ai's public model list for the LLM API dropdown; main reads it without the key (add-llmapi-ask-backend).
  getLlmapiModels: request<LlmapiModelList>()(REQUEST_CHANNELS.getLlmapiModels, none, {
    execution: 'specialized-read',
  }),
  getOpenRouterModels: request<AskModelList>()(REQUEST_CHANNELS.getOpenRouterModels, none, {
    execution: 'specialized-read',
  }),
  getOpenRouterStructuredModels: request<AskModelList>()(REQUEST_CHANNELS.getOpenRouterStructuredModels, none, {
    execution: 'specialized-read',
  }),
  // The decision models one provider serves (unify-ai-provider D7): llmapi.ai and OpenRouter from their public lists,
  // OpenAI from Brief's list checked against the account with the key main holds. Never a key.
  getDecisionModels: request<AskModelList>()(
    REQUEST_CHANNELS.getDecisionModels,
    z.tuple([z.enum(DECISION_PROVIDER_IDS)]),
    { execution: 'specialized-read' },
  ),
  // The OpenAI account's chat models for the Ask model dropdown, read by main with the key it holds (D7).
  getOpenAiModels: request<AskModelList>()(REQUEST_CHANNELS.getOpenAiModels, none, {
    execution: 'specialized-read',
  }),
  // The user's Ollama at 127.0.0.1:11434 (simplify-ai-provider-settings D4, D12): its state and the installed models
  // each list allows. `true` reads it again ("Check again"). The read carries no user data.
  getOllamaCatalog: request<OllamaCatalog>()(REQUEST_CHANNELS.getOllamaCatalog, z.tuple([z.boolean()]), {
    execution: 'specialized-read',
  }),
  // Whether Ollama.app is in /Applications or ~/Applications; always false on Windows.
  ollamaAppInstalled: request<boolean>()(REQUEST_CHANNELS.ollamaAppInstalled, none, { execution: 'main-state-read' }),
  // "Open Ollama" opens the installed app; "Get Ollama" opens ollama.com/download. Brief starts no process itself.
  openOllama: request<void>()(REQUEST_CHANNELS.openOllama, none, { execution: 'effect' }),
  getOllama: request<void>()(REQUEST_CHANNELS.getOllama, none, { execution: 'effect' }),
  // Chats.
  getChat: request<ChatView | null>()(REQUEST_CHANNELS.getChat, z.tuple([id]), { execution: 'reader' }),
  listChats: request<ChatPage>()(
    REQUEST_CHANNELS.listChats,
    z.tuple([z.object({ cursor: cursor.nullable() }).strict()]),
    { execution: 'reader' },
  ),
  switchBranch: request<ChatView | null>()(
    REQUEST_CHANNELS.switchBranch,
    z.tuple([z.object({ chatId: id, messageId: id, delta: z.union([z.literal(-1), z.literal(1)]) }).strict()]),
    { execution: 'effect' },
  ),
  deleteChat: request<void>()(REQUEST_CHANNELS.deleteChat, z.tuple([id]), { execution: 'effect' }),
  // Per-feature LLM settings (D74).
  getLlmSettings: request<LlmSettings>()(REQUEST_CHANNELS.getLlmSettings, none, { execution: 'main-state-read' }),
  getPriorityContextSettings: request<PriorityContextSettings>()(REQUEST_CHANNELS.getPriorityContextSettings, none, {
    execution: 'main-state-read',
  }),
  setPriorityContextSettings: request<PriorityContextSettings>()(
    REQUEST_CHANNELS.setPriorityContextSettings,
    z.tuple([historyPatch]),
    { execution: 'effect', testHook: true },
  ),
  setLlmSettings: request<LlmSettings>()(REQUEST_CHANNELS.setLlmSettings, z.tuple([llmPatch]), { execution: 'effect' }),
  // Provider-neutral email composition. Main owns every provider operation; only local IDs and Markdown cross IPC.
  composeOpen: request<ComposeSession>()(REQUEST_CHANNELS.composeOpen, z.tuple([composeTarget]), {
    execution: 'effect',
  }),
  /**
   * The Inbox reply box's To, Cc and subject before its draft exists (edit-email-recipients D4): main applies the
   * draft's addressing rule to the held message. No compose grant, session, draft, provider request or body read.
   */
  composeReplyPreview: request<ComposeReplyPreview>()(
    REQUEST_CHANNELS.composeReplyPreview,
    z.tuple([z.object({ kind: z.enum(['reply', 'reply-all', 'forward']), recordId: id }).strict()]),
    { execution: 'main-state-read' },
  ),
  composeSave: request<ComposeSession>()(
    REQUEST_CHANNELS.composeSave,
    z.tuple([composeId, composeRevision, composeFields]),
    {
      execution: 'effect',
    },
  ),
  composeFlush: request<ComposeSession>()(REQUEST_CHANNELS.composeFlush, z.tuple([composeId]), { execution: 'effect' }),
  composeSend: request<ComposeSession & { sendAttemptId: string }>()(
    REQUEST_CHANNELS.composeSend,
    z.tuple([composeId, composeRevision]),
    {
      execution: 'effect',
    },
  ),
  /** Check again is read-only with respect to provider mutation. */
  composeCheckSent: request<ComposeSession>()(REQUEST_CHANNELS.composeCheckSent, z.tuple([composeId]), {
    execution: 'effect',
  }),
  composeResolveConflict: request<ComposeSession>()(
    REQUEST_CHANNELS.composeResolveConflict,
    z.tuple([composeId, z.enum(['load-provider', 'keep-separate']), composeRevision]),
    { execution: 'effect' },
  ),
  /**
   * The explicit choice for an imported provider draft whose formatting cannot round-trip (REV-08, D5): Convert replaces
   * that same provider draft after a fresh revision check; separate continues in a new private draft. Continue in the
   * provider's own app is not a request: it opens the draft's link and writes nothing.
   */
  composeResolveImport: request<ComposeSession>()(
    REQUEST_CHANNELS.composeResolveImport,
    z.tuple([composeId, z.enum(['convert', 'separate']), composeRevision]),
    { execution: 'effect' },
  ),
  composeCloneFrom: request<ComposeSession>()(
    REQUEST_CHANNELS.composeCloneFrom,
    z.tuple([composeId, composeRevision, id]),
    { execution: 'effect' },
  ),
  /** Leave anyway: drops this window's composer without a provider mutation. */
  composeAbandon: request<void>()(REQUEST_CHANNELS.composeAbandon, z.tuple([composeId]), { execution: 'effect' }),
  composeDiscard: request<ComposeDiscardResult>()(REQUEST_CHANNELS.composeDiscard, z.tuple([composeId]), {
    execution: 'effect',
  }),
  composeClose: request<ComposeCloseResult>()(REQUEST_CHANNELS.composeClose, z.tuple([composeId]), {
    execution: 'effect',
  }),
  composePickAttachments: request<ComposeAttachmentPick>()(
    REQUEST_CHANNELS.composePickAttachments,
    z.tuple([composeId, composeRevision]),
    { execution: 'effect' },
  ),
  composeRemoveAttachment: request<ComposeSession>()(
    REQUEST_CHANNELS.composeRemoveAttachment,
    z.tuple([composeId, composeRevision, composeId]),
    { execution: 'effect' },
  ),
  /**
   * A thread's saved reply drafts, so the Inbox reply box can resume one after a restart: the held message ids the
   * reader already shows (1-200), answered with draft ids and times only, never fields or body (design decision 7).
   */
  emailThreadReplyDrafts: request<EmailThreadReplyDraft[]>()(
    REQUEST_CHANNELS.emailThreadReplyDrafts,
    z.tuple([
      z
        .object({
          source: z.enum(['gmail', 'apple-mail', 'outlook-mail']),
          accountId: id,
          recordIds: z.array(id).min(1).max(200),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'threadReplyDrafts' },
  ),
  /**
   * A recipient field's suggestions (edit-email-recipients D5): up to 8 email identities Brief already holds that match
   * 2-256 typed characters, leaving out up to 200 addresses already chosen. Local reads only, no provider request.
   */
  emailRecipientSuggestions: request<EmailRecipientSuggestion[]>()(
    REQUEST_CHANNELS.emailRecipientSuggestions,
    z.tuple([
      z
        .object({
          query: z.string().min(2).max(256),
          // 320: the longest address mail allows (64-character local part, @, 255-character domain).
          exclude: z.array(z.string().max(320)).max(200),
        })
        .strict(),
    ]),
    { execution: 'reader', read: 'emailRecipientSuggestions' },
  ),
  /** Enabled mail accounts and their provider identity for a New message's From. */
  composeAccounts: request<ComposeAccount[]>()(REQUEST_CHANNELS.composeAccounts, none, { execution: 'effect' }),
  /**
   * The compose guard's answer to onComposeQuit (R76): 'closed' (every composer closed; the quit goes on), 'unsaved'
   * (a save failed; the quit is cancelled for the leave prompt), or 'leave' (Leave anyway: quit without asking).
   */
  composeQuitAnswer: request<void>()(
    REQUEST_CHANNELS.composeQuitAnswer,
    z.tuple([z.enum(['closed', 'unsaved', 'leave'])]),
    { execution: 'effect' },
  ),
} as const;

interface EventSpec<P> {
  readonly channel: `brief:${string}`;
  readonly payload?: P;
}
const event = <P>(channel: `brief:${string}`): EventSpec<P> => ({ channel });

/** Main -> window events. Main sends them only through src/main/ipc/events.ts. */
export const EVENTS = {
  onKnowledgeFilePreviewChanged: event<KnowledgePdfEvent>(EVENT_CHANNELS.onKnowledgeFilePreviewChanged),
  onSlackSendChanged: event<SlackSendChange>(EVENT_CHANNELS.onSlackSendChanged),
  onImessageSendChanged: event<{ accountId: string; batchId: string }>(EVENT_CHANNELS.onImessageSendChanged),
  onWhatsappSendChanged: event<{ accountId: string; batchId: string }>(EVENT_CHANNELS.onWhatsappSendChanged),
  /** A record's reaction requests changed (accepted, settled or dismissed): re-read that record's reactions. */
  onMessageReactionsChanged: event<MessageReactionsChange>(EVENT_CHANNELS.onMessageReactionsChanged),
  onChatCatalogChanged: event<ChatCatalogChange>(EVENT_CHANNELS.onChatCatalogChanged),
  onChatLocalChanged: event<ChatLocalChange>(EVENT_CHANNELS.onChatLocalChanged),
  /** An Inbox-local change: the saved source choice, a Brief star, or Mark all read progress (`kind`). */
  onInboxLocalChanged: event<InboxLocalChange>(EVENT_CHANNELS.onInboxLocalChanged),
  /** A provider-neutral composer status; revisions fence late updates in the renderer. */
  onComposeStatus: event<ComposeStatus>(EVENT_CHANNELS.onComposeStatus),
  /** Brief is quitting: the compose guard closes every composer and answers composeQuitAnswer (R76). */
  onComposeQuit: event<void>(EVENT_CHANNELS.onComposeQuit),
  onSourceEmbeddingsChanged: event<EmbeddingSnapshot>(EVENT_CHANNELS.onSourceEmbeddingsChanged),
  /** A connector's status changed; re-read listConnectorStatus. */
  onConnectorStatusChanged: event<void>(EVENT_CHANNELS.onConnectorStatusChanged),
  onSourceDataChanged: event<SourceDataChange>(EVENT_CHANNELS.onSourceDataChanged),
  /** Source evidence was deleted from Brief (a record's Delete from Brief or an account Delete was accepted). */
  onSourceEvidencePurged: event<SourceEvidencePurge>(EVENT_CHANNELS.onSourceEvidencePurged),
  /** Group suggestion analysis status changed (refresh-people-and-suggest-groups D5); never message text. */
  onContactGroupSuggestionStatus: event<GroupSuggestionStatus>(EVENT_CHANNELS.onContactGroupSuggestionStatus),
  /** Priority matching's state changed (add-inbox-priorities D3); counts only, never message or priority text. */
  onPriorityMatchingStatus: event<PriorityMatchingStatus>(EVENT_CHANNELS.onPriorityMatchingStatus),
  onFdaWatcherGrant: event<void>(EVENT_CHANNELS.onFdaWatcherGrant),
  onChatTool: event<ChatToolEvent>(EVENT_CHANNELS.onChatTool),
  onChatDelta: event<ChatDeltaEvent>(EVENT_CHANNELS.onChatDelta),
  onChatState: event<ChatStateEvent>(EVENT_CHANNELS.onChatState),
  onChatsChanged: event<ChatsChangedEvent>(EVENT_CHANNELS.onChatsChanged),
  /** WhatsApp pairing progress: a code to draw (a module matrix, never the raw payload), then linked, failed or cancelled. */
  /** Slack sign-in progress (D116): states and a fixed error code; never a token, cookie or URL. */
  onSlackSignIn: event<SlackSignInEvent>(EVENT_CHANNELS.onSlackSignIn),
  /** The progress of each account in the open repair session (D17). */
  onBrowserRepairProgress: event<BrowserRepairProgress>(EVENT_CHANNELS.onBrowserRepairProgress),
  /** The accounts that Repair sign-ins offers changed. */
  onBrowserRepairCandidatesChanged: event<void>(EVENT_CHANNELS.onBrowserRepairCandidatesChanged),
  /** The sign-in progress of every provider changed: a phase or a result (clarify-source-connection-settings D1). */
  onBrowserSignInProgress: event<readonly BrowserSignInProgress[]>(EVENT_CHANNELS.onBrowserSignInProgress),
} as const;

export type Requests = typeof REQUESTS;
export type RequestName = keyof Requests;
export type RequestArgs<K extends RequestName> = z.input<Requests[K]['args']>;
/**
 * What the handler receives: the arguments after validation. zod types an
 * optional field as `x?: T | undefined`; the app is compiled with
 * exactOptionalPropertyTypes, so a missing field is typed `x?: T`.
 */
export type ParsedArgs<K extends RequestName> = Exact<z.output<Requests[K]['args']>>;
type Exact<T> = T extends readonly unknown[]
  ? { [I in keyof T]: Exact<T[I]> }
  : T extends Record<string, unknown>
    ? { [P in keyof T]: Exact<Exclude<T[P], undefined>> }
    : T;
export type RequestResult<K extends RequestName> = Requests[K] extends RequestSpec<z.ZodTuple, infer R> ? R : never;
/** The requests main answers by forwarding to one reader read (`read` in their options). */
export type ForwardRequestName = {
  [K in RequestName]: Requests[K] extends { readonly read: string } ? K : never;
}[RequestName];
/** The reader read a forwarded request names. */
export type ForwardRead<K extends ForwardRequestName> = Requests[K] extends { readonly read: infer N extends string }
  ? N
  : never;
export type Events = typeof EVENTS;
export type EventName = keyof Events;
export type EventPayload<K extends EventName> = Events[K] extends EventSpec<infer P> ? P : never;

/** `window.brief`, derived from the declaration. */
export type ReadRequestName = {
  [K in RequestName]: Requests[K]['execution'] extends 'effect' ? never : K;
}[RequestName];
export type BackgroundReadApi = { [K in ReadRequestName]: (...args: RequestArgs<K>) => Promise<RequestResult<K>> };

export type BriefApi = {
  [K in RequestName]: (...args: RequestArgs<K>) => Promise<RequestResult<K>>;
} & {
  [K in EventName]: (cb: (payload: EventPayload<K>) => void) => () => void;
} & { readonly platform: import('../platformCapabilities').PlatformId; readonly backgroundReads: BackgroundReadApi };

// The channel map and the declaration name the same requests and events.
type SameKeys<A, B> = [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never] ? true : never;
const _requestKeys: SameKeys<typeof REQUEST_CHANNELS, Requests> = true;
const _eventKeys: SameKeys<typeof EVENT_CHANNELS, Events> = true;
const _readKeys: SameKeys<
  Record<(typeof BACKGROUND_READ_REQUEST_NAMES)[number], unknown>,
  Record<ReadRequestName, unknown>
> = true;

export const backgroundReadEnvelope = z
  .object({
    __briefRead: z.object({ lane: z.literal('background'), args: z.array(z.unknown()) }).strict(),
  })
  .strict();
void _requestKeys;
void _eventKeys;
void _readKeys;
import type { ImessageBatch, ImessageBatchPage } from '../imessageSend';
import type { ImessageHandoffResult } from '../imessageHandoff';
import {
  imessageStartDraftSchema,
  imessageSendActionSchema,
  imessageBatchQuerySchema,
  imessageHandoffSchema,
} from './imessageSendSchema';
