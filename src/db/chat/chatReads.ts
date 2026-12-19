/**
 * Provider Chat's reader reads (src/db/readerReads.ts): catalogs, histories,
 * the Threads feed, favorites, drafts, recipients and read jobs. Main fences
 * every one on the accounts' generations (src/main/ipc/chat.ts).
 */
import { readTeamsView } from '../teams/teamsReads';
import { page, type ReaderReads } from '../readerReads';
import { getSlackSendAttempt, getSlackSendDraftAttempt, listSlackSendAttempts } from '../slack/slackSendAttempts';
import { getWhatsappBatch, getWhatsappOperation, listWhatsappBatches } from '../whatsapp/whatsappSendReads';
import { slackMentionSuggestions } from '../slack/slackMentions';
import { chatFavoriteState, chatDiscussionState } from './chatTargetState';
import { chatRecordTarget, chatNativeRecord, teamsConversationLink } from './chatTargets';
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
import { newMessageDestination } from './newMessageDestination';
import { chatRecipientSuggestions, matchChatRecipients, prepareChatDraftRecipients } from './chatRecipients';
import { listChatReadJobs } from './chatReadJobs';
import { listDismissedChatSends } from './chatSendDismissals';

export const chatReads = {
  newMessageDestination: page(newMessageDestination),
  readTeamsView: page(readTeamsView),
  getWhatsappBatch: page(getWhatsappBatch),
  getImessageBatch: page(getImessageBatch),
  listImessageBatches: page(listImessageBatches),
  getWhatsappOperation: page(getWhatsappOperation),
  listWhatsappBatches: page(listWhatsappBatches),
  getSlackSendAttempt: page(getSlackSendAttempt),
  getSlackSendDraftAttempt: page(getSlackSendDraftAttempt),
  listSlackSendAttempts: page(listSlackSendAttempts),
  listDismissedChatSends: page(listDismissedChatSends),
  slackMentionSuggestions: page(slackMentionSuggestions),
  readChatThreadExcerpts: page(readChatThreadExcerpts),
  readChatThreadReplies: page(readChatThreadReplies),
  chatFavoriteState: page(chatFavoriteState),
  chatDiscussionState: page(chatDiscussionState),
  chatRecordTarget: page(chatRecordTarget),
  chatNativeRecord: page(chatNativeRecord),
  teamsConversationLink: page(teamsConversationLink),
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
