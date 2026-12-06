/**
 * Provider Chat's reader reads (src/db/readerReads.ts): catalogs, histories,
 * the Threads feed, favorites, drafts, recipients and read jobs. Main fences
 * every one on the accounts' generations (src/main/ipc/chat.ts).
 */
import { page, type ReaderReads } from '../readerReads';
import { getSlackSendAttempt, getSlackSendDraftAttempt, listSlackSendAttempts } from '../slack/slackSendAttempts';
import { getWhatsappBatch, getWhatsappOperation, listWhatsappBatches } from '../whatsapp/whatsappSendReads';
import { slackMentionSuggestions } from '../slack/slackMentions';
import { chatFavoriteState, chatDiscussionState } from './chatTargetState';
import { chatRecordTarget, chatNativeRecord } from './chatTargets';
import {
  listChatConversations,
  listRecentChatDirects,
  readChatHistory,
  readSelectedChatMessages,
} from './chatConversations';
import { readChatThreadExcerpts, readChatThreadReplies } from './chatThreadMessages';
import { listChatThreads } from './chatThreads';
import { listChatFavorites } from './chatFavorites';
import { getChatDraft, chatDraftForConversation } from './chatDrafts';
import { chatRecipientSuggestions, matchChatRecipients, prepareChatDraftRecipients } from './chatRecipients';
import { listChatReadJobs } from './chatReadJobs';

export const chatReads = {
  getWhatsappBatch: page(getWhatsappBatch),
  getImessageBatch: page(getImessageBatch),
  listImessageBatches: page(listImessageBatches),
  getWhatsappOperation: page(getWhatsappOperation),
  listWhatsappBatches: page(listWhatsappBatches),
  getSlackSendAttempt: page(getSlackSendAttempt),
  getSlackSendDraftAttempt: page(getSlackSendDraftAttempt),
  listSlackSendAttempts: page(listSlackSendAttempts),
  slackMentionSuggestions: page(slackMentionSuggestions),
  readChatThreadExcerpts: page(readChatThreadExcerpts),
  readChatThreadReplies: page(readChatThreadReplies),
  chatFavoriteState: page(chatFavoriteState),
  chatDiscussionState: page(chatDiscussionState),
  chatRecordTarget: page(chatRecordTarget),
  chatNativeRecord: page(chatNativeRecord),
  listChatConversations: page(listChatConversations),
  listRecentChatDirects: page(listRecentChatDirects),
  readChatHistory: page(readChatHistory),
  readSelectedChatMessages: page(readSelectedChatMessages),
  listChatThreads: page(listChatThreads),
  listChatFavorites: page(listChatFavorites),
  getChatDraft: page(getChatDraft),
  chatDraftForConversation: page(chatDraftForConversation),
  chatRecipientSuggestions: page(chatRecipientSuggestions),
  matchChatRecipients: page(matchChatRecipients),
  prepareChatDraftRecipients: page(prepareChatDraftRecipients),
  listChatReadJobs: page(listChatReadJobs),
} satisfies ReaderReads;
import { getImessageBatch } from '../imessage/imessageSendAttempts';
import { listImessageBatches } from '../imessage/imessageSendReads';
