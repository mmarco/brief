import { describe, expect, it } from 'vitest';
import { createPeopleHandlers } from './people';
import { createRuntime } from './runtime';
import { createWorkspace } from './workspace';

describe('sandbox People', () => {
  it('shows a Contact timeline across channels and calendar', async () => {
    const workspace = createWorkspace();
    const handlers = createPeopleHandlers(
      workspace,
      createRuntime(null, '/people', () => {}),
    );
    const id = 'sandbox-contact-anna';
    const history = await handlers.listContactInteractions!(id, { limit: 50 });
    expect(history.items.map((item) => item.source)).toEqual(
      expect.arrayContaining(['gmail', 'slack', 'google-calendar']),
    );
    expect(history.items.every((item) => workspace.recordContacts[item.recordId]?.includes(id))).toBe(true);
  });

  it('persists a new group and its membership across handler reads', async () => {
    const runtime = createRuntime(null, '/people', () => {});
    const handlers = createPeopleHandlers(createWorkspace(), runtime);
    const group = await handlers.createContactGroup!('Renewal team', 'forward');
    await handlers.addContactToGroup!('sandbox-contact-leila', group.id);
    expect((await handlers.listContactGroups!()).groups.some((item) => item.id === group.id)).toBe(true);
    expect((await handlers.getContact!('sandbox-contact-leila'))?.groups?.some((item) => item.id === group.id)).toBe(
      true,
    );
  });

  it('creates, updates and merges Contacts while retaining their record history', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/people', () => {});
    const handlers = createPeopleHandlers(workspace, runtime);
    const created = await handlers.createContact!({ name: 'Casey Lin', relationship: 'Research partner' });
    expect((await handlers.getContact!(created.contactId))?.displayName).toBe('Casey Lin');
    await handlers.updateContactProfile!(created.contactId, { relationship: 'Discovery partner' });
    expect((await handlers.getContact!(created.contactId))?.relationship).toBe('Discovery partner');
    const preview = await handlers.previewContactMerge!('sandbox-contact-anna', 'sandbox-contact-mia');
    await handlers.mergeContacts!('sandbox-contact-anna', 'sandbox-contact-mia', preview.digest);
    const history = await handlers.listContactInteractions!('sandbox-contact-anna', { limit: 50 });
    expect(history.items.some((item) => item.recordId === 'sandbox-refund-slack')).toBe(true);
    expect((await handlers.listContacts!()).some((item) => item.id === 'sandbox-contact-mia')).toBe(false);
  });

  it('hides a purged card but retains the Contact and its other evidence', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/cards', () => {});
    const handlers = createPeopleHandlers(workspace, runtime);
    expect((await handlers.getContactComposition!('sandbox-contact-anna'))?.cards).toHaveLength(1);
    runtime.write('removedAccountIds', ['sandbox-google-contacts']);
    expect((await handlers.getContactComposition!('sandbox-contact-anna'))?.cards).toHaveLength(0);
    expect((await handlers.getContact!('sandbox-contact-anna'))?.contentCount).toBeGreaterThan(0);
  });

  it('moves an identity and restores a merged Contact by its decision', async () => {
    const handlers = createPeopleHandlers(
      createWorkspace(),
      createRuntime(null, '/identities', () => {}),
    );
    await handlers.setIdentityHolders!({ kind: 'email', value: 'mia@lumen.example' }, ['sandbox-contact-anna'], null);
    expect(
      (await handlers.getContactComposition!('sandbox-contact-anna'))?.identities.some(
        (item) => item.value === 'mia@lumen.example',
      ),
    ).toBe(true);
    const preview = await handlers.previewContactMerge!('sandbox-contact-anna', 'sandbox-contact-mia');
    await handlers.mergeContacts!('sandbox-contact-anna', 'sandbox-contact-mia', preview.digest);
    const decision = (await handlers.getContactComposition!('sandbox-contact-anna'))?.decisions[0];
    expect(decision?.decision).toBe('merge');
    await handlers.undoContactDecision!('sandbox-contact-anna', decision!);
    expect((await handlers.listContacts!()).some((person) => person.id === 'sandbox-contact-mia')).toBe(true);
  });

  it('reopens the selected reply channel and clears only its stale draft', async () => {
    const handlers = createPeopleHandlers(
      createWorkspace(),
      createRuntime(null, '/reply-choice', () => {}),
    );
    const id = 'sandbox-contact-anna';
    const channel = (await handlers.contactReplyChannels!(id))[0]!;
    await handlers.setContactReplyChannel!({
      contactId: id,
      source: channel.source,
      accountId: channel.accountId,
      address: channel.address,
      draftRef: 'sandbox-draft-1',
    });
    expect((await handlers.contactReplyChannels!(id))[0]?.draftRef).toBe('sandbox-draft-1');
    await handlers.clearContactReplyDraft!({
      contactId: id,
      source: channel.source,
      accountId: channel.accountId,
      draftRef: 'sandbox-draft-1',
    });
    expect((await handlers.contactReplyChannels!(id))[0]?.draftRef).toBeNull();
  });

  it('offers Anna a direct Slack reply instead of posting to a pricing channel', async () => {
    const handlers = createPeopleHandlers(
      createWorkspace(),
      createRuntime(null, '/direct', () => {}),
    );
    const slack = (await handlers.contactReplyChannels!('sandbox-contact-anna')).find(
      (channel) => channel.source === 'slack',
    );
    expect(slack?.conversation?.nativeConversationId).toBe('DANNALOPEZ');
  });

  it('uses Sam’s phone for iMessage and Jordan’s separate phone in Review', async () => {
    const handlers = createPeopleHandlers(
      createWorkspace(),
      createRuntime(null, '/phones', () => {}),
    );
    const sam = (await handlers.contactReplyChannels!('sandbox-contact-sam')).find(
      (channel) => channel.source === 'imessage',
    );
    const review = await handlers.listPeopleReview!({ section: 'new-senders', limit: 50 });
    expect(sam?.address).toBe('+14155550118');
    expect(review.items[0]?.kind).toBe('new-sender');
    if (review.items[0]?.kind === 'new-sender') expect(review.items[0].identity.value).toBe('+14155550142');
  });

  it('shows a sent message on every recipient’s timeline', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/sent-contacts', () => {});
    runtime.write('sent-records', [
      {
        ...workspace.records.find((record) => record.id === 'sandbox-pricing-anna-email')!,
        id: 'sandbox-sent-multi',
        direction: 'outgoing' as const,
      },
    ]);
    runtime.write('sent-record-contacts', { 'sandbox-sent-multi': ['sandbox-contact-anna', 'sandbox-contact-mia'] });
    const handlers = createPeopleHandlers(workspace, runtime);
    expect(
      (await handlers.listContactInteractions!('sandbox-contact-anna', { limit: 50 })).items.some(
        (item) => item.recordId === 'sandbox-sent-multi',
      ),
    ).toBe(true);
    expect(
      (await handlers.listContactInteractions!('sandbox-contact-mia', { limit: 50 })).items.some(
        (item) => item.recordId === 'sandbox-sent-multi',
      ),
    ).toBe(true);
    expect(await handlers.getContactInteractionText!('sandbox-contact-mia', 'sandbox-sent-multi')).toEqual({
      text: workspace.records.find((record) => record.id === 'sandbox-pricing-anna-email')!.preview,
      bodyStatus: 'ok',
    });
  });

  it('lists a manually attached identity under the Attached filter', async () => {
    const handlers = createPeopleHandlers(
      createWorkspace(),
      createRuntime(null, '/attached', () => {}),
    );
    await handlers.attachIdentity!('sandbox-contact-anna', 'email', 'anna.secondary@lumen.example', 'share');
    const page = await handlers.listIdentitiesPage!({ filter: 'attached', limit: 50 });
    expect(page.items.some((item) => item.value === 'anna.secondary@lumen.example')).toBe(true);
  });
});
