import { attentionGroups } from '../../db/contacts/contactGroups';
import { attentionPolicy, inboxAttentionCounts, inboxListGeneration } from '../../db/inbox/inboxAttention';
import { setChatFollow } from '../../db/chat/chatLocalState';
import {
  createChatWithFirstTurn,
  insertAssistantMessage,
  insertToolCall,
  finishToolCall,
  getChat,
} from '../../db/ask/chats';
import type { SourceEntry } from '../../shared/web/types';
import type { HeldThreadSelection } from '../../shared/web/askThreadReader';
import type { KnowledgeAttachmentKey } from '../../shared/web/knowledge';
import type { GmailAttachment } from '../../source/payloads/gmail';
import { knowledgeGeneration, listKnowledge, resolveKnowledgeAttachment } from '../../db/knowledge/knowledgeReads';
/** The reader utilityProcess's dispatch (move-list-reads-off-main), over a read-only connection. */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import {
  inspectionSummaries,
  listInspectedContent,
  listInboxSource,
  readAccountContent,
} from '../../db/source/sourceInspection';
import { inboxAccountCounts } from '../../db/inbox/inboxMembership';
import { readContentMedia } from '../../db/contentMedia';
import { countRecords } from '../../db/recordCounts';
import { listThreads } from '../../db/threadListing';
import { getContact, listContactsPage } from '../../db/contacts/contacts';
import { getContactComposition } from '../../db/contacts/contactComposition';
import {
  contactInteractionText,
  contactSourceCounts,
  listContactInteractions,
} from '../../db/contacts/contactRelations';
import { listContactUpcomingEvents } from '../../db/contacts/contactUpcomingEvents';
import { readContactSlackThread } from '../../db/contacts/contactSlackThread';
import { listInboxFeed } from '../../db/inbox/inboxFeed';
import { setLaunchLocation } from '../../db/launchLocation';
import { createReaderWorker } from './reader-worker';
import { answerRead, readConsistently, readErrorCode, READS, type ReaderReply, type ReadName } from './reader-protocol';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function profile(): { writer: Db; reader: Db } {
  const dir = mkdtempSync(join(tmpdir(), 'brief-reader-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  const writer = open(path);
  seedRecord(writer, 'gmail', 'one', {
    edit: (p) => {
      p.title = 'Offsite';
    },
  });
  seedRecord(writer, 'gmail', 'two');
  const ts = Date.now();
  writer
    .prepare(
      'INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run('c1', 'Ana', null, null, ts, ts);
  return { writer, reader: openReadOnly(path) };
}

it('answers each read exactly as the direct call does', () => {
  const { writer, reader } = profile();
  try {
    const replies: ReaderReply[] = [];
    const worker = createReaderWorker(reader, (reply) => replies.push(reply));
    const gmail = inspectionSummaries(writer).find((s) => s.source === 'gmail')!;
    const request = { source: 'gmail' as const, accountId: gmail.accountId!, limit: 50 };
    const accountRequest = { brand: 'google' as const, key: `id:gmail:${request.accountId}`, limit: 50 };
    const message = seedRecord(writer, 'imessage', 'chat-one');
    const slackMessage = seedRecord(writer, 'slack', 'send-reader');
    const contactSlack = { contactId: 'c1', recordId: slackMessage.id, limit: 50 };
    // add-knowledge-library: a mail and a chat message that each hold a real PDF, and a note.
    const pdf: GmailAttachment = {
      partKey: '1',
      attachmentId: 'reader-file',
      filename: 'Roadmap.pdf',
      mimeType: 'application/pdf',
      disposition: 'attachment',
      contentId: null,
      size: 1024,
      bodyFormat: null,
      charset: null,
      inlineData: null,
    };
    const knowledgeMail = seedRecord(writer, 'gmail', 'knowledge-mail', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [pdf];
      },
    });
    const knowledgeChat = seedRecord(writer, 'imessage', 'knowledge-chat', {
      edit: (p) => {
        if (p.source !== 'imessage') return;
        p.attachments = [
          {
            key: 'reader-file',
            filename: '~/Library/Messages/Attachments/aa/01/X/Roadmap.pdf',
            transferName: 'Roadmap.pdf',
            uti: 'com.adobe.pdf',
            mimeType: 'application/pdf',
            size: 1024,
            sticker: false,
            originalPath: '/fixture/Roadmap.pdf',
            missing: false,
          },
        ];
      },
    });
    const note = seedRecord(writer, 'apple-notes', 'knowledge-note');
    const conversation = { source: 'imessage' as const, accountId: message.account_id, nativeConversationId: 'chat' };
    const inboxConversation = {
      source: 'imessage' as const,
      accountId: message.account_id,
      identity: { kind: 'native' as const, id: 'chat' },
    };
    const identity = { kind: 'email' as const, value: 'ana@example.test' };
    writer
      .prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
      .run('c2', 'Bob', 1, 1);
    writer
      .prepare('INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES(?,?,?,0)')
      .run(identity.kind, identity.value, 'c1');
    const scope = { sources: ['imessage' as const], accountIds: [message.account_id] };
    const discussion = { ...conversation, parentId: 'chat-one' };
    setChatFollow(writer, discussion, true, 0);
    const excerpt = READS.readChatThreadExcerpts(writer, { scope, discussions: [discussion] })[0]!;
    const inboxMail = { scope: {}, recordId: 'gmail:one', limit: 50 },
      inboxChat = { scope: {}, recordId: message.id, limit: 50 };
    const saved = (record: ReturnType<typeof seedRecord>) => {
      const { chatId, userMessageId } = createChatWithFirstTurn(writer, { question: 'Inspect this thread' }, 100);
      const { assistantMessageId } = insertAssistantMessage(writer, { parentMessageId: userMessageId }, 101);
      const toolCallId = insertToolCall(
        writer,
        { messageId: assistantMessageId, seq: 0, name: 'search', arguments: {} },
        102,
      );
      const entry: SourceEntry = {
        contentId: record.id,
        source: record.kind,
        sentRevision: record.revision,
        reference: { kind: 'source', source: record.kind, accountId: record.account_id, recordId: record.id },
        context: 'work',
        timestamp: 100,
        title: 'Saved evidence',
        threadId: null,
        bodyStatus: 'ok',
        deepLink: null,
        participants: [],
        metadataLines: [],
        topics: [],
        bodyMd: 'Frozen evidence',
      };
      finishToolCall(writer, { toolCallId, ok: true, resultText: '{}', sent: [{ entry, sentAs: 'snippet' }] }, 103);
      return {
        chatId,
        itemId: getChat(writer, chatId)!.items[0]!.id,
        headMessageId: assistantMessageId,
        recordId: record.id,
        limit: 25,
      };
    };
    const askChat = saved(message),
      askMail = saved(seedRecord(writer, 'gmail', 'reader-mail'));
    // Knowledge reads take the scope generation main read first; a changed scope refuses the read.
    const generation = knowledgeGeneration(writer);
    const knowledgeFile = (recordId: string): KnowledgeAttachmentKey => {
      const key = listKnowledge(writer, { view: 'attachments', sort: 'recent' }).rows.find(
        (row) => row.key.kind === 'attachment' && row.key.recordId === recordId,
      )?.key;
      if (key?.kind !== 'attachment') throw new Error('Knowledge fixture attachment missing');
      return key;
    };
    const held = (key: KnowledgeAttachmentKey): HeldThreadSelection => {
      const target = resolveKnowledgeAttachment(writer, key);
      if (!target) throw new Error('Knowledge fixture origin missing');
      return { recordId: target.recordId, conversation: target.conversation };
    };
    const mailFile = knowledgeFile(knowledgeMail.id),
      chatFile = knowledgeFile(knowledgeChat.id);
    const knowledgeCases: Array<[ReadName, unknown[]]> = [
      ['listKnowledge', [generation, { view: 'all', sort: 'recent' }]],
      ['knowledgeSources', [generation]],
      ['inspectKnowledge', [generation, { kind: 'note', recordId: note.id }]],
      ['inspectKnowledgeFile', [generation, mailFile]],
      ['resolveKnowledgeAttachment', [generation, mailFile]],
      ['knowledgeEmailHistory', [generation, mailFile, held(mailFile), { limit: 25 }]],
      ['knowledgeChatHistory', [generation, chatFile, held(chatFile), { limit: 25 }]],
      ['knowledgeAttachmentDetail', [generation, mailFile, mailFile.recordId]],
    ];
    const chatCases: Array<[ReadName, unknown[]]> = [
      ['resolveAskThreadTarget', [askChat]],
      ['readAskThreadChatHistory', [askChat]],
      ['readAskThreadEmailHistory', [askMail]],
      ['inspectAskThreadContent', [askMail]],
      ['listInboxConversations', [{ limit: 50 }]],
      // add-inbox-priorities D8: the done counts and one group's done list.
      ['listPriorityDoneCounts', [{}]],
      ['listPriorityDoneConversations', [{ groupId: 'always', limit: 50 }]],
      ['resolveInboxConversationTarget', [{ scope: {}, recordId: 'gmail:one' }]],
      ['readInboxEmailHistory', [inboxMail]],
      ['readInboxChatHistory', [inboxChat]],
      // consolidate-inbox-filters: the filtered views, their counts and Mark all read's snapshot.
      ['listInboxStarred', [{ choice: { kind: 'all' } }]],
      // complete-uat-ws03-chat-threads-stars D5: exact-message star states and a Starred conversation's messages.
      ['messageStarStates', [[message.id, 'gmail:one']]],
      ['inboxStarredMessages', [inboxConversation]],
      ['listInboxDrafts', [{ choice: { kind: 'all' } }]],
      ['listInboxSent', [{ choice: { kind: 'all' } }]],
      ['inboxFilterCounts', []],
      ['inboxUnreadSnapshot', [{ choice: { kind: 'all' } }]],
      ['chatFavoriteState', [{ kind: 'conversation', conversation }]],
      ['chatDiscussionState', [{ ...conversation, parentId: 'chat-one' }]],
      ['chatRecordTarget', [message.id]],
      ['chatNativeRecord', [conversation, 'chat-one']],
      // unify-teams-shared-surfaces: an earlier Teams link resolves to the shared conversation (none held here).
      ['teamsConversationLink', [{ accountId: 'no-teams', nativeConversationId: 'chat', message: null }]],
      ['readTeamsView', [{}]],
      ['listChatConversations', [{ scope }]],
      ['listRecentChatDirects', [scope, 0]],
      ['readChatHistory', [{ conversation }]],
      ['readSelectedChatMessages', [conversation, [message.id], 0]],
      ['readChatThreadExcerpts', [{ scope, discussions: [discussion] }]],
      ['readChatThreadReplies', [{ scope, discussion, excerptGeneration: excerpt.generation }]],
      ['listChatThreads', [{ scope }]],
      ['listChatFavorites', [{ scope }]],
      ['getChatDraft', ['absent']],
      ['chatDraftForConversation', [conversation, null]],
      ['chatRecipientSuggestions', ['imessage', message.account_id, '555', []]],
      [
        'matchChatRecipients',
        ['imessage', message.account_id, READS.chatRecipientSuggestions(writer, 'imessage', message.account_id, '555')],
      ],
      ['prepareChatDraftRecipients', [READS.chatRecipientSuggestions(writer, 'imessage', message.account_id, '555')]],
      ['listChatReadJobs', []],
      // A new message's destination: no batch is held for this send, so both calls answer `stopped`.
      [
        'newMessageDestination',
        [{ source: 'imessage', accountId: message.account_id, draftId: 'absent', attemptId: 'absent' }],
      ],
    ];
    const cases: Array<[ReadName, unknown[], unknown]> = [
      ...(
        [
          ['inspectContent', ['gmail:one']],
          ['inspectInboxContent', ['gmail:one']],
          ['inboxContextDetail', [{ scope: {}, recordId: 'gmail:one' }]],
          ['getChat', [askMail.chatId]],
          ['listChats', [{ cursor: null }]],
          ['slackPickerRows', ['absent', 0]],
          ['getSlackSendAttempt', ['absent']],
          ['getSlackSendDraftAttempt', ['absent']],
          ['listSlackSendAttempts', [{ accountId: slackMessage.account_id, limit: 50 }]],
          ['getWhatsappBatch', ['absent', 'absent']],
          ['getImessageBatch', ['absent', 'absent']],
          ['listImessageBatches', [{ accountId: 'absent', limit: 50 }]],
          ['getWhatsappOperation', ['absent', 'absent']],
          ['listWhatsappBatches', [{ accountId: 'absent', limit: 50 }]],
          ['listDismissedChatSends', [{ source: 'whatsapp', operationIds: ['absent'] }]],
          ['slackMentionSuggestions', [{ accountId: slackMessage.account_id, query: '' }]],
          ['slackEmojiCatalog', [{ accountId: slackMessage.account_id }]],
          ['emailComposeDraft', ['absent']],
          ['emailComposeDrafts', [{}]],
          ['emailComposeHistory', ['absent']],
          ['emailComposeAttempt', ['absent']],
          ['threadReplyDrafts', [{ source: 'gmail', accountId: 'absent', recordIds: ['gmail:one'] }]],
          // retain-deleted-source-records: Delete from Brief's preview and cleanup readback, and the upgrade's status.
          ['sourceRecordDeletePreview', [{ recordId: message.id }]],
          ['sourceRecordPurgeProgress', [{ recordId: message.id }]],
          ['sourceVersionBackfillStatus', []],
        ] as Array<[ReadName, unknown[]]>
      ).map(([name, args]): [ReadName, unknown[], unknown] => [
        name,
        args,
        (READS[name] as (db: Db, ...args: unknown[]) => unknown)(writer, ...args),
      ]),
      ...[...chatCases, ...knowledgeCases].map(([name, args]): [ReadName, unknown[], unknown] => [
        name,
        args,
        (READS[name] as (db: Db, ...args: unknown[]) => unknown)(writer, ...args),
      ]),
      ['readContentMedia', ['gmail:one'], readContentMedia(writer, 'gmail:one')],
      ['inspectionSummaries', [], inspectionSummaries(writer)],
      ['listInspectedContent', [request], listInspectedContent(writer, request)],
      ['readAccountContent', [accountRequest], readAccountContent(writer, accountRequest)],
      ['attentionGroups', [], attentionGroups(writer)],
      ['attentionPolicy', [], attentionPolicy(writer)],
      // restructure-people-three-tabs: the clock is pinned so both calls describe the same window.
      ['attentionPreview', [{ limit: 3, now: 1 }], READS.attentionPreview(writer, { limit: 3, now: 1 })],
      ['contactAttentionSources', ['none'], READS.contactAttentionSources(writer, 'none')],
      ['peopleReviewCounts', [{ now: 1 }], READS.peopleReviewCounts(writer, { now: 1 })],
      [
        'listPeopleReview',
        [{ section: 'new-senders', limit: 50, now: 1 }],
        READS.listPeopleReview(writer, { section: 'new-senders', limit: 50, now: 1 }),
      ],
      [
        'peopleReviewItem',
        [{ kind: 'contact', id: 'none' }, 1],
        READS.peopleReviewItem(writer, { kind: 'contact', id: 'none' }, 1),
      ],
      ['inboxAttentionCounts', [], inboxAttentionCounts(writer)],
      [
        'listAttentionConversations',
        [{ source: 'imessage', accountId: message.account_id, limit: 50 }],
        READS.listAttentionConversations(writer, { source: 'imessage', accountId: message.account_id, limit: 50 }),
      ],
      [
        'listAttentionConversationMembers',
        [{ conversation: inboxConversation, limit: 50 }],
        READS.listAttentionConversationMembers(writer, { conversation: inboxConversation, limit: 50 }),
      ],
      [
        'listInboxSource',
        [request],
        { ...listInboxSource(writer, request), generation: inboxListGeneration(writer, request) },
      ],
      ['inboxAccountCounts', [], inboxAccountCounts(writer)],
      [
        'listInboxFeed',
        [{ limit: 50 }],
        { ...listInboxFeed(writer, { limit: 50 }), generation: inboxListGeneration(writer, {}) },
      ],
      ['listContactsPage', [{ limit: 50 }], listContactsPage(writer, { limit: 50 })],
      ['getContact', ['c1'], getContact(writer, 'c1')],
      ['contactNameSuggestions', ['c1'], READS.contactNameSuggestions(writer, 'c1')],
      [
        'contactNameSuggestionEvidence',
        ['c1', 'missing'],
        READS.contactNameSuggestionEvidence(writer, 'c1', 'missing'),
      ],
      ['contactNameReviewRevision', ['c1', identity], READS.contactNameReviewRevision(writer, 'c1', identity)],
      ['previewContactNameLink', ['c1', 'c2', identity], READS.previewContactNameLink(writer, 'c1', 'c2', identity)],
      // complete-uat-ws04-contacts-groups D5: Merge with…'s confirmation.
      ['previewContactMerge', ['c1', 'c2'], READS.previewContactMerge(writer, 'c1', 'c2')],
      ['getContactComposition', ['c1'], getContactComposition(writer, 'c1')],
      ['listContactInteractions', ['c1', { limit: 50 }], listContactInteractions(writer, 'c1', { limit: 50 })],
      [
        'listContactUpcomingEvents',
        ['c1', { limit: 1, now: 100, timeZone: 'UTC' }],
        listContactUpcomingEvents(writer, 'c1', { limit: 1, now: 100, timeZone: 'UTC' }),
      ],
      ['contactSourceCounts', ['c1'], contactSourceCounts(writer, 'c1')],
      ['contactInteractionText', ['c1', 'gmail:r1'], contactInteractionText(writer, 'c1', 'gmail:r1')],
      // native-email-rendering: the original view's stored HTML and the Contact email pane.
      ['emailOriginalSource', ['gmail:r1'], READS.emailOriginalSource(writer, 'gmail:r1')],
      [
        'readContactEmailHistory',
        [{ contactId: 'c1', recordId: 'gmail:r1', limit: 50 }],
        READS.readContactEmailHistory(writer, { contactId: 'c1', recordId: 'gmail:r1', limit: 50 }),
      ],
      [
        'contactEmailThread',
        [{ contactId: 'c1', recordId: 'gmail:r1' }],
        READS.contactEmailThread(writer, { contactId: 'c1', recordId: 'gmail:r1' }),
      ],
      [
        'inspectContactEmail',
        [{ contactId: 'c1', recordId: 'gmail:r1', messageId: 'gmail:r1' }],
        READS.inspectContactEmail(writer, { contactId: 'c1', recordId: 'gmail:r1', messageId: 'gmail:r1' }),
      ],
      ['readContactSlackThread', [contactSlack], readContactSlackThread(writer, contactSlack)],
      // add-contact-management.
      ['listContactGroups', [], READS.listContactGroups(writer)],
      // refresh-people-and-suggest-groups D2.
      ['listPeopleFavoritesPage', [{ now: 1 }], READS.listPeopleFavoritesPage(writer, { now: 1 })],
      ['contactGroupSuggestionInput', [{ now: 1 }], READS.contactGroupSuggestionInput(writer, { now: 1 })],
      ['listContactGroupSuggestions', [{}], READS.listContactGroupSuggestions(writer, {})],
      [
        'getContactGroupSuggestion',
        [{ suggestionId: 'none' }],
        READS.getContactGroupSuggestion(writer, { suggestionId: 'none' }),
      ],
      [
        'searchGroupMemberCandidates',
        [{ suggestionId: 'none', query: 'ana' }],
        READS.searchGroupMemberCandidates(writer, { suggestionId: 'none', query: 'ana' }),
      ],
      [
        'listIdentitiesPage',
        [{ filter: 'all', limit: 50 }],
        READS.listIdentitiesPage(writer, { filter: 'all', limit: 50 }),
      ],
      [
        'previewIdentity',
        ['phone', '(415) 555-0100', 'US'],
        READS.previewIdentity(writer, 'phone', '(415) 555-0100', 'US'),
      ],
      // Ask's scope reads (broaden-ask-tools D6).
      ['countRecords', [{}, 'source', 20, 'UTC'], countRecords(writer, {}, 'source', 20, 'UTC')],
      [
        'listThreads',
        [{ scope: {}, limit: 20, region: 'US', now: 0 }],
        listThreads(writer, { scope: {}, limit: 20, region: 'US', now: 0 }),
      ],
      // The launch location (complete-uat-ws10-navigation-recovery D3).
      ['launchLocation', [], READS.launchLocation(writer)],
      // A Contact's Ask pane and reply box (add-contact-ask-and-reply D146, D148).
      ['contactAskChats', ['c1'], READS.contactAskChats(writer, 'c1')],
      ['contactReplyChannels', ['c1'], READS.contactReplyChannels(writer, 'c1')],
      // A mail composer's recipient suggestions (edit-email-recipients D5).
      [
        'emailRecipientSuggestions',
        [{ query: 'ex', exclude: [] }],
        READS.emailRecipientSuggestions(writer, { query: 'ex', exclude: [] }),
      ],
      // Priority matching's background reads (add-inbox-priorities D3, D4).
      ['priorityRankingCorpus', [0], READS.priorityRankingCorpus(writer, 0)],
      ['priorityRankingFence', [0], READS.priorityRankingFence(writer, 0)],
      ['priorityInputs', [[message.id], 0, 4000], READS.priorityInputs(writer, [message.id], 0, 4000)],
      ['priorityRankingCache', ['missing-priority', 'missing-key'], undefined],
      [
        'priorityDecisionCache',
        [[{ recordId: message.id, key: 'missing-key', modeRevision: 0, evidenceSignature: null }]],
        {},
      ],
      ['missingPriorityWork', [0, 10], READS.missingPriorityWork(writer, 0, 10)],
      ['countPriorityWork', [0], READS.countPriorityWork(writer, 0)],
      ['priorityEvidencePage', [0, ''], READS.priorityEvidencePage(writer, 0, '')],
      ['preparePriorityInput', [message.id, 0, 4000], READS.preparePriorityInput(writer, message.id, 0, 4000)],
      ['priorityMatchText', [message.id, 0], READS.priorityMatchText(writer, message.id, 0)],
      ['priorityRowSummaryInputs', [{ mode: 'prioritized', bucket: 'attention', limit: 25 }, 'stale', 'always'], []],
      ['cachedPriorityRowSummaries', [[{ id: message.id, version: 'missing' }], 'model-a'], []],
      [
        'currentPriorityRowSummaryInputs',
        [{ mode: 'prioritized', bucket: 'attention', limit: 25 }, 'always'],
        READS.currentPriorityRowSummaryInputs(
          writer,
          { mode: 'prioritized', bucket: 'attention', limit: 25 },
          'always',
        ),
      ],
      [
        'getInboxPriorityRowOriginal',
        [{ mode: 'prioritized', bucket: 'attention', limit: 25 }, 'stale', 'always', message.id, 'v1'],
        null,
      ],
      // The Priorities page's list and new-day prompt, with main's local day (add-inbox-priorities D10).
      ['prioritiesView', ['2026-12-01', 1000, 2000], READS.prioritiesView(writer, '2026-12-01', 1000, 2000)],
    ];
    expect(cases.map(([name]) => name).sort()).toEqual(Object.keys(READS).sort());
    // The preview compared is a real one (a token the worker must reproduce), not an absent record's null.
    expect(cases.find(([name]) => name === 'sourceRecordDeletePreview')![2]).toMatchObject({ recordId: message.id });
    // Each Knowledge value compared reaches the seeded rows, not an absent item's null or an empty page.
    const knowledge = (name: ReadName) => cases.find(([n]) => n === name)![2];
    expect(knowledge('listKnowledge')).toMatchObject({ total: 3 });
    expect(knowledge('inspectKnowledge')).toMatchObject({ id: note.id });
    expect(knowledge('inspectKnowledgeFile')).toMatchObject({ row: { key: mailFile, title: 'Roadmap.pdf' } });
    expect(knowledge('resolveKnowledgeAttachment')).toMatchObject({ recordId: knowledgeMail.id });
    expect(knowledge('knowledgeEmailHistory')).toMatchObject({
      rows: [expect.objectContaining({ id: knowledgeMail.id })],
    });
    expect(knowledge('knowledgeChatHistory')).toMatchObject({
      history: { messages: expect.arrayContaining([expect.objectContaining({ id: knowledgeChat.id })]) },
    });
    expect(knowledge('knowledgeAttachmentDetail')).toMatchObject({ id: knowledgeMail.id });
    cases.forEach(([name, args], i) => worker.handle({ id: i + 1, type: 'read', name, args }));
    expect(replies).toEqual(cases.map(([, , value], i) => ({ id: i + 1, type: 'result', value })));
  } finally {
    reader.close();
    writer.close();
  }
});

it('answers a refusal with a code and never with record text', () => {
  const { writer, reader } = profile();
  try {
    const bad = answerRead(reader, {
      id: 1,
      type: 'read',
      name: 'listInspectedContent',
      args: [{ source: 'gmail', limit: 50, cursor: 'Offsite|nope' }],
    });
    expect(bad).toMatchObject({ id: 1, type: 'error' });
    expect(JSON.stringify(bad)).not.toContain('Offsite');
    const badInbox = answerRead(reader, {
      id: 3,
      type: 'read',
      name: 'listInboxSource',
      args: [{ source: 'gmail', limit: 50, cursor: 'Offsite|nope' }],
    });
    expect(badInbox.type).toBe('error');
    expect(JSON.stringify(badInbox)).not.toContain('Offsite');
    // Mark all read's snapshot refusals reach main as their codes (a changed snapshot restarts from page 1).
    expect(
      answerRead(reader, {
        id: 4,
        type: 'read',
        name: 'inboxUnreadSnapshot',
        args: [{ choice: { kind: 'all' }, limit: 501 }],
      }),
    ).toEqual({ id: 4, type: 'error', code: 'invalid-inbox-request' });
    expect(readErrorCode(new Error('inbox-snapshot-changed'))).toBe('inbox-snapshot-changed');
    expect(answerRead(reader, { id: 2, type: 'read', name: 'constructor' as ReadName, args: [] })).toEqual({
      id: 2,
      type: 'error',
      code: 'unknown-read',
    });
    // A read that tried to write would fail in the reader: its connection is read-only.
    expect(() => reader.prepare('DELETE FROM contacts').run()).toThrow(/readonly/);
    expect(writer.prepare('SELECT count(*) n FROM contacts').get()).toEqual({ n: 1 });
  } finally {
    reader.close();
    writer.close();
  }
});

it('runs each read inside one read transaction, so its statements share a snapshot', () => {
  const { writer, reader } = profile();
  try {
    expect(readConsistently(reader, () => reader.inTransaction)).toBe(true);
    expect(reader.inTransaction).toBe(false);
    // A write committed between two statements of one read is not seen by the second.
    const counts = readConsistently(reader, () => {
      const before = (reader.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n;
      writer
        .prepare(
          'INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run('c2', 'Bo', null, null, 1, 1);
      const after = (reader.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n;
      return [before, after];
    });
    expect(counts).toEqual([1, 1]);
    expect((reader.prepare('SELECT count(*) n FROM contacts').get() as { n: number }).n).toBe(2);
  } finally {
    reader.close();
    writer.close();
  }
});

it('launchLocation answers over the read-only connection (complete-uat-ws10-navigation-recovery D3)', () => {
  const { writer, reader } = profile();
  try {
    setLaunchLocation(writer, '/contact/c1', 1);
    expect(answerRead(reader, { id: 1, type: 'read', name: 'launchLocation', args: [] })).toEqual({
      id: 1,
      type: 'result',
      value: { href: '/contact/c1' },
    });
    setLaunchLocation(writer, '/contact/gone', 2);
    expect(answerRead(reader, { id: 2, type: 'read', name: 'launchLocation', args: [] })).toEqual({
      id: 2,
      type: 'result',
      value: { href: null, reason: 'unavailable' },
    });
  } finally {
    reader.close();
    writer.close();
  }
});
