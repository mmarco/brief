import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from './runtime';
import { createWorkspace } from './workspace';
import { createMessagingHandlers } from './messaging';
import { createPeopleHandlers } from './people';
import { createSearchHandlers } from './search';

function harness() {
  const notices: string[] = [];
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const workspace = createWorkspace();
  const runtime = createRuntime(storage, '/demo/', (message) => notices.push(message));
  return { handlers: createMessagingHandlers(workspace, runtime), runtime, workspace, notices, storage };
}

describe('browser sandbox messaging', () => {
  afterEach(() => vi.useRealTimers());
  it('keeps a message star and read choice across list and detail reads', async () => {
    const { handlers, workspace } = harness();
    const row = workspace.conversations.find((item) => item.representative.unread);
    expect(row).toBeDefined();
    if (!row) return;

    await handlers.setMessageStar?.(row.targetId, true);
    const states = await handlers.messageStarStates?.([row.targetId]);
    expect(states?.[0]?.starred).toBe(true);
    const starred = await handlers.inboxStarred?.({ choice: { kind: 'all' }, limit: 25 });
    expect(starred?.rows.some((item) => item.targetId === row.targetId)).toBe(true);

    await handlers.setRecordRead?.(row.targetId, true);
    const unread = await handlers.listInboxConversations?.({ limit: 25, unread: true });
    expect(unread?.rows.some((item) => item.targetId === row.targetId)).toBe(false);
    const counts = await handlers.inboxFilterCounts?.();
    expect(counts?.find((item) => item.accountId === row.conversation.accountId)?.all).toBeGreaterThan(0);
    const job = await handlers.startInboxMarkAllRead?.({ choice: { kind: 'all' } });
    expect(job?.state).toBe('complete');
    expect((await handlers.listInboxConversations?.({ limit: 25, unread: true }))?.rows).toHaveLength(0);
  });

  it('syncs native stars only with account consent and keeps other sources local', async () => {
    const { handlers, workspace, notices } = harness();
    const gmail = workspace.records.find((record) => record.source === 'gmail')!;
    const outlook = workspace.records.find((record) => record.source === 'outlook-mail')!;
    const slack = workspace.records.find((record) => record.source === 'slack')!;

    expect(await handlers.setMessageStar?.(gmail.id, true)).toMatchObject({ starred: true, sync: 'synced' });
    expect(await handlers.setMessageStar?.(slack.id, true)).toMatchObject({ starred: true, sync: 'local' });
    expect(await handlers.allowStarSync?.({ recordId: slack.id })).toEqual({ allowed: false });

    expect(await handlers.setMessageStar?.(outlook.id, true)).toMatchObject({
      starred: true,
      sync: 'not-synced',
      failure: 'consent',
    });
    expect(await handlers.retryMessageStar?.(outlook.id)).toMatchObject({ sync: 'not-synced', failure: 'consent' });
    expect(await handlers.allowStarSync?.({ accountId: outlook.accountId! })).toEqual({ allowed: true });
    expect(await handlers.messageStarStates?.([outlook.id])).toMatchObject([{ sync: 'not-synced' }]);
    expect(await handlers.retryMessageStar?.(outlook.id)).toMatchObject({
      starred: true,
      sync: 'synced',
      failure: null,
    });
    expect(notices.some((notice) => notice.includes('simulated') && notice.includes('provider'))).toBe(true);
  });

  it('restricts mail composition to connected mail accounts and saves local draft fields', async () => {
    vi.useFakeTimers();
    const { handlers, workspace } = harness();
    const accounts = await handlers.composeAccounts?.();
    expect(accounts?.length).toBeGreaterThan(0);
    expect(accounts?.every((account) => ['gmail', 'apple-mail', 'outlook-mail'].includes(account.provider))).toBe(true);
    const account = accounts?.[0];
    if (!account) return;
    const suggestions = await handlers.emailRecipientSuggestions?.({ query: 'anna', exclude: [] });
    expect(suggestions?.some((item) => item.name?.toLowerCase().includes('anna'))).toBe(true);
    const opened = await handlers.composeOpen?.({ kind: 'new', accountId: account.accountId });
    expect(opened?.status.state).toBe('local');
    if (!opened) return;
    const saved = await handlers.composeSave?.(opened.composeId, opened.revision, {
      to: 'anna@example.test',
      cc: '',
      bcc: '',
      subject: 'Q3 pricing',
      markdown: 'Updated tiers attached.',
    });
    expect(saved?.fields.subject).toBe('Q3 pricing');
    expect(saved?.status.state).toBe('saved');
    const picked = await handlers.composePickAttachments?.(saved!.composeId, saved!.revision);
    expect(picked?.session.attachments[0]?.name).toBe('pricing-tier-chart.svg');
    const removed = await handlers.composeRemoveAttachment?.(
      picked!.session.composeId,
      picked!.session.revision,
      picked!.session.attachments[0]!.attachmentId,
    );
    expect(removed?.attachments).toHaveLength(0);
    const ready = removed ?? saved;
    expect(workspace.records.some((item) => item.preview === 'Updated tiers attached.')).toBe(false);
    const draftPage = await handlers.inboxDrafts?.({ choice: { kind: 'all' }, limit: 25 });
    expect(draftPage?.rows.some((item) => item.draftId === saved?.composeId)).toBe(true);
    if (!saved) return;
    const queued = await handlers.composeSend?.(saved.composeId, ready.revision);
    expect(queued?.status.state).toBe('undo');
    const undone = await handlers.composeUndo?.(saved.composeId);
    expect(undone?.status.state).toBe('saved');
    expect((await handlers.inboxSent?.({ choice: { kind: 'all' }, limit: 25 }))?.rows).toHaveLength(0);
    await handlers.composeSend?.(saved.composeId, ready.revision);
    expect((await handlers.composeCheckSent?.(saved.composeId))?.status.state).toBe('undo');
    vi.advanceTimersByTime(5000);
    const sent = await handlers.composeCheckSent?.(saved.composeId);
    expect(sent?.status.state).toBe('sent');
    expect((await handlers.inboxSent?.({ choice: { kind: 'all' }, limit: 25 }))?.rows[0]?.excerpt).toBe(
      'Updated tiers attached.',
    );
  });

  it('settles a pending send on resume after reload and preserves an Undo made before the deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    const { handlers, workspace, storage, notices } = harness();
    const account = (await handlers.composeAccounts?.())?.[0]!;
    const draft = await handlers.composeOpen?.({ kind: 'new', accountId: account.accountId });
    const saved = await handlers.composeSave?.(draft!.composeId, draft!.revision, {
      to: 'anna@example.test',
      cc: '',
      bcc: '',
      subject: 'Pricing decision',
      markdown: 'Final tiers.',
    });
    await handlers.composeSend?.(saved!.composeId, saved!.revision);
    vi.clearAllTimers();
    vi.advanceTimersByTime(5001);
    const reloaded = createMessagingHandlers(
      workspace,
      createRuntime(storage, '/demo/', (message) => notices.push(message)),
    );
    expect((await reloaded.composeOpen?.({ kind: 'resume', composeId: saved!.composeId }))?.status.state).toBe('sent');
    expect((await reloaded.inboxSent?.({ choice: { kind: 'all' }, limit: 25 }))?.rows).toHaveLength(1);
    expect((await reloaded.composeOpen?.({ kind: 'resume', composeId: saved!.composeId }))?.status.state).toBe('sent');
    expect((await reloaded.inboxSent?.({ choice: { kind: 'all' }, limit: 25 }))?.rows).toHaveLength(1);

    const second = await reloaded.composeOpen?.({ kind: 'new', accountId: account.accountId });
    const secondSaved = await reloaded.composeSave?.(second!.composeId, second!.revision, {
      to: 'anna@example.test',
      cc: '',
      bcc: '',
      subject: 'Hold',
      markdown: 'Do not send.',
    });
    await reloaded.composeSend?.(secondSaved!.composeId, secondSaved!.revision);
    vi.clearAllTimers();
    const reopened = createMessagingHandlers(
      workspace,
      createRuntime(storage, '/demo/', (message) => notices.push(message)),
    );
    expect((await reopened.composeOpen?.({ kind: 'resume', composeId: secondSaved!.composeId }))?.status.state).toBe(
      'undo',
    );
    expect((await reopened.composeUndo?.(secondSaved!.composeId))?.status.state).toBe('saved');
    vi.advanceTimersByTime(5001);
    expect((await reopened.composeOpen?.({ kind: 'resume', composeId: secondSaved!.composeId }))?.status.state).toBe(
      'saved',
    );
    expect((await reopened.inboxSent?.({ choice: { kind: 'all' }, limit: 25 }))?.rows).toHaveLength(1);
  });

  it('places new mail in Inbox and links every recipient in Contact history and scoped Search', async () => {
    vi.useFakeTimers();
    const { handlers, workspace, runtime, storage, notices } = harness();
    const account = workspace.accounts.find((item) => item.source === 'gmail')!;
    const anna = workspace.contacts.find((item) => item.displayName === 'Anna Lopez')!;
    const dev = workspace.contacts.find((item) => item.displayName === 'Dev Shah')!;
    const draft = await handlers.composeOpen?.({ kind: 'new', accountId: account.id });
    const saved = await handlers.composeSave?.(draft!.composeId, draft!.revision, {
      to: 'anna@lumen.example',
      cc: 'dev@lumen.example',
      bcc: '',
      subject: 'Q3 final proposal',
      markdown: 'Our final pricing tiers are ready.',
    });
    await handlers.composeSend?.(saved!.composeId, saved!.revision);
    vi.advanceTimersByTime(5001);
    const sentRow = (await handlers.inboxSent?.({ choice: { kind: 'all' }, limit: 25 }))?.rows[0];
    const sentRecordId = sentRow?.recordId;
    expect(sentRecordId).toBeTruthy();
    expect(sentRow?.to).toContain('anna@lumen.example');
    expect(sentRow?.to).toContain('dev@lumen.example');
    const inbox = await handlers.listInboxConversations?.({ source: 'gmail', accountId: account.id, limit: 25 });
    expect(
      inbox?.rows.some((row) => row.targetId === sentRecordId && row.representative.who?.contact?.id === anna.id),
    ).toBe(true);
    const people = createPeopleHandlers(workspace, runtime);
    const search = createSearchHandlers(workspace, runtime);
    for (const contact of [anna, dev]) {
      expect(
        (await people.listContactInteractions?.(contact.id, { limit: 25 }))?.items.some(
          (item) => item.recordId === sentRecordId,
        ),
      ).toBe(true);
      expect(
        (await search.search?.('final pricing tiers', { contactId: contact.id }))?.sourceHits.some(
          (hit) => hit.recordId === sentRecordId,
        ),
      ).toBe(true);
    }
    const freshWorkspace = createWorkspace();
    const freshRuntime = createRuntime(storage, '/demo/', (message) => notices.push(message));
    const freshMessaging = createMessagingHandlers(freshWorkspace, freshRuntime);
    expect(
      (await freshMessaging.listInboxConversations?.({ source: 'gmail', accountId: account.id, limit: 25 }))?.rows.some(
        (row) => row.targetId === sentRecordId,
      ),
    ).toBe(true);
    expect(
      (
        await createPeopleHandlers(freshWorkspace, freshRuntime).listContactInteractions?.(dev.id, { limit: 25 })
      )?.items.some((item) => item.recordId === sentRecordId),
    ).toBe(true);
  });

  it('shows a chat favorite in the same scoped catalog', async () => {
    const { handlers, workspace, runtime } = harness();
    const row = workspace.conversations.find((item) => item.conversation.source === 'slack');
    expect(row).toBeDefined();
    if (!row) return;
    const ref = {
      source: 'slack' as const,
      accountId: row.conversation.accountId,
      nativeConversationId: row.conversation.identity.id,
    };
    const scope = { sources: ['slack' as const], accountIds: [ref.accountId] };
    const before = await handlers.chatConversations?.({ scope });
    expect(before?.items.some((item) => item.nativeConversationId === ref.nativeConversationId)).toBe(true);
    await handlers.setChatFavorite?.({ kind: 'conversation', conversation: ref }, true);
    const favorites = await handlers.chatFavorites?.({ scope });
    expect(
      favorites?.items.some(
        (item) =>
          item.target.kind === 'conversation' &&
          item.target.conversation.nativeConversationId === ref.nativeConversationId,
      ),
    ).toBe(true);
    const history = await handlers.chatHistory?.({ conversation: ref, limit: 25 });
    expect(history?.messages.some((item) => item.id === row.targetId)).toBe(true);
    await handlers.markChatRecords?.([row.targetId], true);
    const readHistory = await handlers.chatHistory?.({ conversation: ref, limit: 25 });
    expect(readHistory?.messages.find((item) => item.id === row.targetId)?.unread).toBe(false);
    const draft = await handlers.saveChatDraft?.({
      revision: 0,
      target: { ...ref, parentId: null, recipients: [] },
      body: 'I will post the revised pricing tiers.',
    });
    expect(draft?.body).toContain('revised pricing');
    if (!draft) return;
    const result = await handlers.slackSendAction?.({
      action: 'send',
      draftId: draft.id,
      revision: draft.revision,
      requestId: crypto.randomUUID(),
    });
    expect(result?.state).toBe('acknowledged');
    const afterSend = await handlers.chatHistory?.({ conversation: ref, limit: 25 });
    expect(afterSend?.messages.at(-1)?.preview).toBe('I will post the revised pricing tiers.');
    const sentId = afterSend?.messages.at(-1)?.id;
    // The send's destination is the conversation of the record this send saved; a send the sandbox does not hold stops.
    const send = { source: 'slack' as const, accountId: ref.accountId, draftId: draft.id };
    if (result?.state !== 'acknowledged') throw new Error('Expected an acknowledged Slack send');
    expect(await handlers.newMessageDestination?.({ ...send, attemptId: result.id })).toEqual({
      state: 'ready',
      recordId: sentId,
      conversation: row.conversation,
    });
    expect(await handlers.newMessageDestination?.({ ...send, attemptId: 'absent' })).toEqual({ state: 'stopped' });
    const contactId = row.representative.who?.contact?.id;
    expect(contactId).toBeTruthy();
    expect(
      (await createPeopleHandlers(workspace, runtime).listContactInteractions?.(contactId!, { limit: 25 }))?.items.some(
        (item) => item.recordId === sentId,
      ),
    ).toBe(true);
    expect(
      (
        await createSearchHandlers(workspace, runtime).search?.('revised pricing tiers', { contactId })
      )?.sourceHits.some((hit) => hit.recordId === sentId),
    ).toBe(true);
  });

  it('keeps Contact and saved-search favorites in Chat and People together', async () => {
    const { handlers, workspace, runtime } = harness();
    const anna = workspace.contacts.find((item) => item.displayName === 'Anna Lopez')!;
    const dev = workspace.contacts.find((item) => item.displayName === 'Dev Shah')!;
    const people = createPeopleHandlers(workspace, runtime);
    const initial = await handlers.chatFavorites?.({ limit: 50 });
    expect(initial?.items.some((item) => item.target.kind === 'contact' && item.target.contactId === anna.id)).toBe(
      true,
    );
    expect(initial?.items.some((item) => item.target.kind === 'contact' && item.target.contactId === dev.id)).toBe(
      true,
    );
    expect(await handlers.chatFavoriteState?.({ kind: 'contact', contactId: anna.id })).toBe(true);
    await handlers.setChatFavorite?.({ kind: 'contact', contactId: anna.id }, false);
    expect((await people.listPeopleFavoritesPage?.({ limit: 25 }))?.items.some((item) => item.id === anna.id)).toBe(
      false,
    );
    await handlers.setChatFavorite?.({ kind: 'contact', contactId: anna.id }, true);
    expect((await people.listPeopleFavoritesPage?.({ limit: 25 }))?.items.some((item) => item.id === anna.id)).toBe(
      true,
    );
    const searchTarget = { kind: 'search' as const, query: 'pricing tiers', contactId: anna.id };
    await handlers.setChatFavorite?.(searchTarget, true);
    const search = (await handlers.chatFavorites?.({ limit: 50 }))?.items.find((item) => item.target.kind === 'search');
    expect(search?.target).toEqual(searchTarget);
    expect(await handlers.chatFavoriteState?.(searchTarget)).toBe(true);
    await handlers.removeChatFavorite?.(search!.id);
    expect(await handlers.chatFavoriteState?.(searchTarget)).toBe(false);
  });

  it('opens a held Slack reply from Threads and follows its parent locally', async () => {
    const { handlers, workspace } = harness();
    const accountId = workspace.accounts.find((item) => item.source === 'slack' && item.kind === 'work')?.id;
    expect(accountId).toBeDefined();
    if (!accountId) return;
    const scope = { sources: ['slack' as const], accountIds: [accountId] };
    const threads = await handlers.chatThreads?.({ scope });
    expect(threads?.items.length).toBeGreaterThan(0);
    const first = threads?.items[0];
    if (!first) return;
    await handlers.setChatFollow?.(
      {
        source: first.source,
        accountId: first.accountId,
        nativeConversationId: first.nativeConversationId,
        parentId: first.parentId,
      },
      true,
    );
    expect(
      (
        await handlers.chatDiscussionState?.({
          source: first.source,
          accountId: first.accountId,
          nativeConversationId: first.nativeConversationId,
          parentId: first.parentId,
        })
      )?.followed,
    ).toBe(true);
    const excerpt = await handlers.chatThreadExcerpts?.({ scope, discussions: [first] });
    expect(excerpt?.[0]?.latest.length).toBeGreaterThan(0);
    expect(excerpt?.[0]?.latest[0]?.parentId).toBe(first.parentId);
  });

  it('grants only the seeded local media for an exact held record', async () => {
    const { handlers, workspace } = harness();
    const manifest = await handlers.contentMedia?.('sandbox-pricing-anna-email');
    expect(manifest?.attachments[0]?.kind).toBe('image');
    expect(manifest?.attachments[0]?.url).toMatch(/^data:image\/svg\+xml,/);
    expect(await handlers.contentMedia?.('missing-record')).toBeNull();
    const row = workspace.conversations.find((item) => item.conversation.source === 'slack');
    if (!row) return;
    const draft = await handlers.saveChatDraft?.({
      revision: 0,
      target: {
        source: 'slack',
        accountId: row.conversation.accountId,
        nativeConversationId: row.conversation.identity.id,
        parentId: null,
        recipients: [],
      },
      body: 'Here is the chart.',
    });
    if (!draft) return;
    await handlers.addChatDraftFiles?.(draft.id);
    const withFile = await handlers.chatDraft?.(draft.id);
    expect(withFile?.files[0]?.filename).toBe('pricing-tier-chart.svg');
    await handlers.removeChatDraftFile?.(withFile!.files[0]!.id);
    expect((await handlers.chatDraft?.(draft.id))?.files).toHaveLength(0);
  });

  it('keeps simulated reactions local and rejects unsupported sources', async () => {
    const { handlers, runtime } = harness();
    const added = await handlers.messageReactionAction?.({
      requestId: crypto.randomUUID(),
      recordId: 'sandbox-pricing-anna-slack',
      emoji: { char: '👍' },
      action: 'add',
    });
    expect(added).toEqual({ ok: true });
    expect(runtime.read<Record<string, string[]>>('message-reactions', {})['sandbox-pricing-anna-slack']).toContain(
      '👍',
    );
    const unsupported = await handlers.messageReactionAction?.({
      requestId: crypto.randomUUID(),
      recordId: 'sandbox-weekend-imessage',
      emoji: { char: '👍' },
      action: 'add',
    });
    expect(unsupported?.ok).toBe(false);
  });

  it('previews and sends WhatsApp text into its held local conversation', async () => {
    const { handlers, workspace, runtime } = harness();
    const row = workspace.conversations.find((item) => item.conversation.source === 'whatsapp');
    expect(row).toBeDefined();
    if (!row) return;
    const draft = await handlers.saveChatDraft?.({
      revision: 0,
      target: {
        source: 'whatsapp',
        accountId: row.conversation.accountId,
        nativeConversationId: row.conversation.identity.id,
        parentId: null,
        recipients: [],
      },
      body: 'The rehearsal is on Sunday.',
    });
    expect(draft).toBeDefined();
    if (!draft) return;
    const preview = await handlers.whatsappSendAction?.({
      action: 'preview',
      draftId: draft.id,
      revision: draft.revision,
    });
    expect(preview?.state).toBe('preview');
    const result = await handlers.whatsappSendAction?.({
      action: 'accept',
      draftId: draft.id,
      revision: draft.revision,
      requestId: crypto.randomUUID(),
    });
    expect(result?.state).toBe('accepted');
    const history = await handlers.chatHistory?.({
      conversation: {
        source: 'whatsapp',
        accountId: row.conversation.accountId,
        nativeConversationId: row.conversation.identity.id,
      },
    });
    expect(history?.messages.at(-1)?.preview).toBe('The rehearsal is on Sunday.');
    const contactId = row.representative.who?.contact?.id;
    expect(contactId).toBeTruthy();
    expect(
      (await createPeopleHandlers(workspace, runtime).listContactInteractions?.(contactId!, { limit: 25 }))?.items.some(
        (item) => item.recordId === history?.messages.at(-1)?.id,
      ),
    ).toBe(true);
  });

  it('shows a simulated Messages send only after an observed local part', async () => {
    const { handlers, workspace, runtime } = harness();
    const row = workspace.conversations.find((item) => item.conversation.source === 'imessage');
    expect(row).toBeDefined();
    if (!row) return;
    const draft = await handlers.saveChatDraft?.({
      revision: 0,
      target: {
        source: 'imessage',
        accountId: row.conversation.accountId,
        nativeConversationId: row.conversation.identity.id,
        parentId: null,
        recipients: [],
      },
      body: 'See you on Sunday.',
    });
    expect(draft).toBeDefined();
    if (!draft) return;
    const result = await handlers.imessageSendAction?.({
      action: 'accept',
      draftId: draft.id,
      revision: draft.revision,
      requestId: crypto.randomUUID(),
      expectedService: 'imessage',
    });
    expect(result?.parts[0]?.state).toBe('observed');
    const history = await handlers.chatHistory?.({
      conversation: {
        source: 'imessage',
        accountId: row.conversation.accountId,
        nativeConversationId: row.conversation.identity.id,
      },
    });
    expect(history?.messages.at(-1)?.preview).toBe('See you on Sunday.');
    const contactId = row.representative.who?.contact?.id;
    expect(contactId).toBeTruthy();
    expect(
      (await createPeopleHandlers(workspace, runtime).listContactInteractions?.(contactId!, { limit: 25 }))?.items.some(
        (item) => item.recordId === history?.messages.at(-1)?.id,
      ),
    ).toBe(true);
  });

  it('offers held chat recipients and resolves a selected conversation', async () => {
    const { handlers, workspace } = harness();
    const row = workspace.conversations.find(
      (item) => item.conversation.source === 'whatsapp' && item.representative.who?.identity,
    );
    expect(row).toBeDefined();
    if (!row) return;
    const query = row.representative.who?.name.slice(0, 2) ?? '';
    const recipients = await handlers.chatRecipients?.('whatsapp', row.conversation.accountId, query, []);
    expect(recipients?.length).toBeGreaterThan(0);
    const match = await handlers.matchChatRecipients?.('whatsapp', row.conversation.accountId, [recipients![0]!]);
    expect(match?.nativeConversationId).toBe(row.conversation.identity.id);
    const started = await handlers.whatsappStartDraft?.({
      mode: 'selected',
      accountId: row.conversation.accountId,
      recipients: [recipients![0]!],
      groupName: null,
    });
    expect(started?.nativeConversationId).toBe(row.conversation.identity.id);
  });

  it('moves a priority conversation into Done and restores it with Undo', async () => {
    const { handlers, workspace } = harness();
    const row = workspace.conversations.find(
      (item) => item.conversation.source === 'slack' && item.representative.preview.toLowerCase().includes('tier'),
    );
    expect(row).toBeDefined();
    if (!row) return;
    const scope = { mode: 'prioritized' as const, bucket: 'attention' as const, limit: 25 };
    expect((await handlers.listInboxConversations?.(scope))?.rows.some((item) => item.key === row.key)).toBe(true);
    await handlers.setConversationDone?.({
      conversation: row.conversation,
      through: row.representative.timestamp ?? 0,
    });
    expect((await handlers.listInboxConversations?.(scope))?.rows.some((item) => item.key === row.key)).toBe(false);
    const done = await handlers.listPriorityDoneConversations?.({ groupId: 'sandbox-priority-pricing', limit: 25 });
    expect(done?.rows.some((item) => item.key === row.key)).toBe(true);
    await handlers.undoConversationDone?.(row.conversation);
    expect((await handlers.listInboxConversations?.(scope))?.rows.some((item) => item.key === row.key)).toBe(true);
  });

  it('supports the mail account switch and local conflict choices', async () => {
    const { handlers, runtime } = harness();
    const accounts = await handlers.composeAccounts?.();
    expect(accounts?.length).toBeGreaterThan(1);
    if (!accounts?.[0] || !accounts[1]) return;
    const opened = await handlers.composeOpen?.({ kind: 'new', accountId: accounts[0].accountId });
    if (!opened) return;
    const saved = await handlers.composeSave?.(opened.composeId, opened.revision, {
      to: 'anna@lumen.example',
      cc: '',
      bcc: '',
      subject: 'Switch',
      markdown: 'Keep this text.',
    });
    if (!saved) return;
    const cloned = await handlers.composeCloneFrom?.(saved.composeId, saved.revision, accounts[1].accountId);
    expect(cloned?.accountId).toBe(accounts[1].accountId);
    expect(cloned?.fields.markdown).toBe('Keep this text.');
    const conflict = { ...saved, status: { ...saved.status, state: 'conflict' as const } };
    runtime.write('mail-drafts', { [saved.composeId]: conflict });
    const separate = await handlers.composeResolveConflict?.(saved.composeId, 'keep-separate', saved.revision);
    expect(separate?.composeId).not.toBe(saved.composeId);
    runtime.write('mail-drafts', {
      [saved.composeId]: {
        ...saved,
        status: { ...saved.status, state: 'unsupported' as const, reasons: ['formatting'], importBlocked: true },
      },
    });
    const converted = await handlers.composeResolveImport?.(saved.composeId, 'convert', saved.revision);
    expect(converted?.status.state).toBe('saved');
    expect(converted?.status.importBlocked).toBeUndefined();
    await handlers.composeQuitAnswer?.('closed');
    expect(runtime.read('compose-quit-answer', '')).toBe('closed');
  });

  it('offers account-scoped Slack mentions and local custom emoji', async () => {
    const { handlers, workspace } = harness();
    const account = workspace.accounts.find((item) => item.source === 'slack' && item.kind === 'work');
    expect(account).toBeDefined();
    if (!account) return;
    const mentions = await handlers.slackMentionSuggestions?.({ accountId: account.id, query: 'ann' });
    expect(mentions?.some((item) => item.label.toLowerCase().includes('anna'))).toBe(true);
    const emoji = await handlers.slackEmojiCatalog?.({ accountId: account.id });
    expect(emoji?.some((item) => item.name === 'shipit')).toBe(true);
  });
});
