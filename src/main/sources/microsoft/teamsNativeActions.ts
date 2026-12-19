import { submitNativeEffect } from './teamsNativeReceipt';
import { visibleChats } from '../../../connectors/teams/visibleChats';
import { TEAMS_SELF_CHAT } from '../../../connectors/teams/pages';
import type { Page } from '../../../shared/node/browser-session/attach';
import { openTeamsMemberPage } from '../../../connectors/teams/memberPage';
import type { OutlookPrincipal } from '../../../connectors/teams/identity';
import { PROVIDER_ORIGINS } from '../../../shared/node/browser-session/providerOrigins';
import type { TeamsAction, TeamsActionPort } from './teamsActions';

type ChatRow = { type: string | null; value: string | null };

/** A list row proves only that Teams exposed this ID. It does not grant a write. */
export function visibleNativeTeamsChats(rows: ChatRow[]): string[] {
  return visibleChats(rows).ids;
}

export function matchesHeldNativeMessage(
  action: { message: string },
  held: { body: string } | null,
  native: { id: string | null; body: string | null },
): boolean {
  return !!held && native.id === action.message && native.body === held.body;
}

export interface TeamsNativeRights {
  visible: boolean;
  start: false;
  send: boolean;
  edit: boolean;
  delete: boolean;
  reaction: false;
  read: false;
  post: false;
  reply: false;
  mention: false;
  file: false;
  reason: 'native-controls-unverified' | 'identity-unavailable' | 'conversation-unavailable' | 'plain-chat-send';
}

export interface TeamsNativeActionOptions {
  /** Main holds the account's page lease for the lifetime of this adapter. */
  page: Page;
  principal: OutlookPrincipal;
  signal: AbortSignal;
  accountKey: string;
  current: () => boolean;
  now: () => number;
  attempt: string;
  conversationName?: (id: string) => string | undefined;
  /** The held local catalog supplies the kind; the native history response supplies the destination ID. */
  chatKind: (conversation: string) => 'direct' | 'group' | 'meeting' | null;
  /** The store verifies this exact provider ID, revision and own author before the page acts. */
  heldMessage: (conversation: string, message: string, revision: number) => { body: string } | null;
}

/**
 * Scope native actions to the held Microsoft member page. A plain chat send uses the
 * observed native composer. The click remains uncertain until provider correlation exists.
 */
export async function createTeamsNativeActionPort(options: TeamsNativeActionOptions): Promise<{
  port: Omit<TeamsActionPort, 'journal'>;
  rights: (conversation: string) => Promise<TeamsNativeRights>;
  close: () => Promise<void>;
}> {
  if (options.accountKey !== options.principal.accountKey) throw new Error('teams-wrong-account');
  const member = await openTeamsMemberPage(options.page, options.principal, options.signal);
  let prepared: TeamsAction | null = null;
  let preparedConversation: string | null = null;
  let preparedEditor: Awaited<ReturnType<ReturnType<Page['locator']>['elementHandle']>> = null;
  let preparedRow: Awaited<ReturnType<ReturnType<Page['locator']>['elementHandle']>> = null;
  const editor = () => options.page.locator('[data-tid="ckeditor"][contenteditable="true"]');
  const send = () => options.page.getByRole('button', { name: 'Send', exact: true });
  const quote = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const sendTo = (conversation: string) =>
    options.page.locator(`[data-tid="newMessageCommands-send"][data-track-thread-id="${quote(conversation)}"]`);
  const sameNode = async (handle: NonNullable<typeof preparedEditor>, selector: string) =>
    handle
      .evaluate(
        (element, expected) =>
          (element as { isConnected?: boolean }).isConnected === true &&
          Array.from(
            (
              globalThis as unknown as { document: { querySelectorAll(selector: string): ArrayLike<unknown> } }
            ).document.querySelectorAll(expected),
          ).includes(element),
        selector,
      )
      .catch(() => false);
  const active = async () =>
    options.current() && !options.signal.aborted && (await member.identity().catch(() => null)) !== null;
  const chatRows = async () =>
    options.page.getByRole('treeitem').evaluateAll((elements) =>
      elements.map((element) => {
        const row = element as { getAttribute(name: string): string | null };
        return { type: row.getAttribute('data-item-type'), value: row.getAttribute('data-fui-tree-item-value') };
      }),
    );
  const controlsPresent = async () => (await editor().count()) === 1 && (await send().count()) === 1;
  const controlsReady = async () => (await controlsPresent()) && (await send().isEnabled());
  const rights = async (conversation: string): Promise<TeamsNativeRights> => {
    let reason: TeamsNativeRights['reason'] = 'identity-unavailable';
    let visible = false;
    let canSend = false;
    if (await active()) {
      const rows = await chatRows().catch(() => []);
      visible = visibleNativeTeamsChats(rows).includes(conversation);
      canSend = visible && options.chatKind(conversation) !== null && (await controlsPresent().catch(() => false));
      reason = canSend ? 'plain-chat-send' : visible ? 'native-controls-unverified' : 'conversation-unavailable';
    }
    return {
      visible,
      start: false,
      send: canSend,
      edit: false,
      delete: false,
      reaction: false,
      read: false,
      post: false,
      reply: false,
      mention: false,
      file: false,
      reason,
    };
  };
  const searchExact = async (conversation: string) => {
    const name = options.conversationName?.(conversation);
    if (!name || !name.trim() || !/^19:[a-zA-Z0-9_+=.-]+@[a-zA-Z0-9.]+$/.test(conversation)) return false;
    await options.page.getByRole('combobox', { name: /Search or ask Copilot/i }).click({ timeout: 10000 });
    await options.page.getByRole('combobox', { name: /Look for people/i }).fill(name, { timeout: 5000 });
    const match = options.page.locator(`[data-tid="AUTOSUGGEST_SUGGESTION_TOPHITS${quote(conversation)}"]`);
    await match.waitFor({ timeout: 8000 });
    if ((await match.count()) !== 1 || !options.current()) return false;
    await match.click({ timeout: 5000 });
    return true;
  };
  const selectChat = async (conversation: string) => {
    if (conversation === TEAMS_SELF_CHAT) {
      await options.page.getByRole('combobox', { name: /Search or ask Copilot/i }).click({ timeout: 8000 });
      await options.page
        .getByRole('combobox', { name: /Look for people/i })
        .fill(options.principal.address, { timeout: 5000 });
      const self = options.page.getByRole('option', { name: /^Person .+ \(You\)( |$)/ });
      await self.waitFor({ timeout: 10000 });
      if ((await self.count()) !== 1) return false;
      await self.click({ timeout: 5000 });
      await options.page.getByRole('listitem', { name: /\(You\)/ }).waitFor({ timeout: 10000 });
      await sendTo(conversation).waitFor({ state: 'attached', timeout: 8000 });
      return (
        (await options.page.getByRole('listitem', { name: /\(You\)/ }).count()) === 1 &&
        (await sendTo(conversation).count()) === 1 &&
        new URL(options.page.url()).origin === PROVIDER_ORIGINS.microsoft.app.teams
      );
    }
    const rows = await chatRows();
    if (!visibleNativeTeamsChats(rows).includes(conversation)) {
      if (!(await searchExact(conversation))) return false;
    } else {
      const row = options.page.locator(`[data-fui-tree-item-value$="${quote(conversation)}"]`);
      if ((await row.count()) !== 1) return false;
      await row.click({ timeout: 5000 });
    }
    await sendTo(conversation).waitFor({ timeout: 10000 });
    return (
      (await sendTo(conversation).count()) === 1 &&
      new URL(options.page.url()).origin === PROVIDER_ORIGINS.microsoft.app.teams
    );
  };
  const channelHeader = (id: string) =>
    options.page.locator('[data-tid="channel-meet-header-main-btn"][data-track-thread-id="' + quote(id) + '"]');
  const channelPost = (id: string) => '[data-tid="channel-pane-message"][data-mid="' + quote(id) + '"]';
  const channelTarget = async (id: string) =>
    options.current() &&
    !options.signal.aborted &&
    new URL(options.page.url()).origin === PROVIDER_ORIGINS.microsoft.app.teams &&
    (await channelHeader(id).count()) === 1;
  const selectChannel = async (id: string) => {
    if (!(await searchExact(id))) return false;
    await channelHeader(id).waitFor({ timeout: 10000 });
    return channelTarget(id);
  };
  const composeScope = (root: string | null) =>
    root === null ? '[data-tid="post-compose-layout"]' : channelPost(root);
  const channelEditor = (root: string | null) => composeScope(root) + ' [data-tid="ckeditor"][contenteditable="true"]';
  const channelSend = (id: string, root: string | null) =>
    options.page.locator(
      composeScope(root) +
        (root === null
          ? ' [data-tid="post"]'
          : ' [data-tid="newMessageCommands-send"][data-track-thread-id="' +
            quote(id) +
            '"][data-track-child-thread-id="' +
            quote(root) +
            '"]'),
    );
  const messageSelector = (a: Extract<TeamsAction, { kind: 'edit' | 'delete' }>) =>
    'teamId' in a
      ? a.root === null
        ? channelPost(a.message)
        : channelPost(a.root) + ' [data-mid="' + quote(a.message) + '"]:not([data-mid] [data-mid] [data-mid])'
      : '[data-tid="chat-pane-message"][data-mid="' + quote(a.message) + '"]';
  const inspect: TeamsActionPort['inspect'] = async (action) => {
    prepared = null;
    preparedConversation = null;
    preparedEditor = null;
    preparedRow = null;
    if (
      action.kind === 'send' &&
      'teamId' in action &&
      action.body.trim() &&
      !action.mentions.length &&
      !action.files.length &&
      (await active()) &&
      (await selectChannel(action.conversation))
    ) {
      const trigger = options.page.locator(
        action.root === null
          ? '[data-tid="compose-start-post"]'
          : channelPost(action.root) + ' [data-tid="quick-reply-placeholder-reply"]',
      );
      if ((await trigger.count()) === 1 && (await trigger.isEnabled())) {
        await trigger.click({ timeout: 5000 });
        const field = options.page.locator(channelEditor(action.root));
        await field.waitFor({ timeout: 8000 });
        if (
          (await channelTarget(action.conversation)) &&
          (await field.count()) === 1 &&
          !(await field.innerText()).trim() &&
          (await channelSend(action.conversation, action.root).count()) === 1
        ) {
          await field.fill(action.body, { timeout: 5000 });
          if (
            (await field.innerText()) === action.body &&
            (await channelSend(action.conversation, action.root).isEnabled())
          ) {
            preparedEditor = await field.elementHandle();
            if (preparedEditor) {
              prepared = action;
              preparedConversation = action.conversation;
              return {
                kind: 'channel',
                allowed: true,
                teamId: action.teamId,
                conversation: action.conversation,
                root: action.root,
                message: null,
                revision: null,
                own: true,
                recipients: [],
                body: action.body,
                mentions: [],
                files: [],
              };
            }
          }
        }
      }
    }
    if (
      action.kind === 'send' &&
      !('teamId' in action) &&
      action.root === null &&
      action.body.trim() &&
      !action.mentions.length &&
      !action.files.length &&
      (await active())
    ) {
      const kind = options.chatKind(action.conversation);
      if (kind && (await selectChat(action.conversation).catch(() => false))) {
        const compose = editor();
        await compose.waitFor({ timeout: 20000 });
        if ((await compose.count()) === 1 && (await sendTo(action.conversation).count()) === 1) {
          // Never replace a draft that the native app already holds.
          if ((await compose.innerText()).trim())
            return {
              kind,
              allowed: false,
              conversation: null,
              root: null,
              message: null,
              revision: null,
              own: false,
              recipients: [],
              body: '',
              mentions: [],
              files: [],
            };
          if (await controlsPresent()) {
            preparedEditor = await compose.elementHandle();
            if (!preparedEditor)
              return {
                kind,
                allowed: false,
                conversation: null,
                root: null,
                message: null,
                revision: null,
                own: false,
                recipients: [],
                body: '',
                mentions: [],
                files: [],
              };
            prepared = action;
            preparedConversation = action.conversation;
            return {
              kind,
              allowed: true,
              conversation: action.conversation,
              root: null,
              message: null,
              revision: null,
              own: true,
              recipients: [],
              body: action.body,
              mentions: [],
              files: [],
            };
          }
        }
      }
    }
    if ((action.kind === 'edit' || action.kind === 'delete') && (await active())) {
      const kind = 'teamId' in action ? ('channel' as const) : options.chatKind(action.conversation);
      const held = options.heldMessage(action.conversation, action.message, action.revision);
      if (
        kind &&
        held &&
        (await ('teamId' in action ? selectChannel : selectChat)(action.conversation).catch(() => false))
      ) {
        const row = options.page.locator(messageSelector(action));
        await row.waitFor({ state: 'visible', timeout: 6500 });
        const native =
          (await row.count()) === 1
            ? {
                id: await row.getAttribute('data-mid'),
                body: (await row.getByText(held.body, { exact: true }).count()) === 1 ? held.body : null,
              }
            : { id: null, body: null };
        if (matchesHeldNativeMessage(action, held, native)) {
          await row.hover({ timeout: 5000 });
          await options.page.mouse?.move(1, 1);
          await row.hover({ timeout: 5000 });
          const hidden = row.locator('[data-tid="message-actions-menu-hidden-button"]');
          if ((await hidden.count()) === 1) {
            const edit = options.page.locator(
              action.kind === 'edit' ? '[data-tid="message-actions-edit"]' : '[data-tid="message-actions-more"]',
            );
            if (
              !(await edit.waitFor({ timeout: 900 }).then(
                () => true,
                () => false,
              ))
            ) {
              await hidden.evaluate((element) => {
                (element as { click(): void }).click();
              });
              await edit.waitFor({ timeout: 4000 });
            }
            if ((await edit.count()) === 1 && (await edit.isEnabled())) {
              if (action.kind === 'edit') {
                preparedRow = await row.elementHandle();
                if (preparedRow) {
                  prepared = action;
                  preparedConversation = action.conversation;
                  return {
                    kind,
                    allowed: true,
                    conversation: action.conversation,
                    ...('teamId' in action ? { root: action.root, teamId: action.teamId } : { root: null }),
                    message: action.message,
                    revision: action.revision,
                    own: true,
                    recipients: [],
                    body: held.body,
                    mentions: [],
                    files: [],
                  };
                }
              } else {
                const more = options.page.locator('[data-tid="message-actions-more"]');
                if ((await more.count()) === 1) {
                  await more.click({ timeout: 5000 });
                  const remove = options.page.locator('[data-tid="message-actions-delete"]');
                  await remove.waitFor({ timeout: 4000 });
                  if ((await remove.count()) === 1 && (await remove.isEnabled())) {
                    preparedRow = await row.elementHandle();
                    if (preparedRow) {
                      prepared = action;
                      preparedConversation = action.conversation;
                      return {
                        kind,
                        allowed: true,
                        conversation: action.conversation,
                        ...('teamId' in action ? { root: action.root, teamId: action.teamId } : { root: null }),
                        message: action.message,
                        revision: action.revision,
                        own: true,
                        recipients: [],
                        body: held.body,
                        mentions: [],
                        files: [],
                      };
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    return {
      kind: action.kind === 'start' && action.recipients.length > 1 ? 'group' : 'direct',
      allowed: false,
      conversation: null,
      root: null,
      message: null,
      revision: null,
      own: false,
      recipients: [],
      body: '',
      mentions: [],
      files: [],
    };
  };
  // Teams can replace the editor on focus. Check the settled value before any send.
  const enterText = async (field: ReturnType<Page['locator']>, body: string) => {
    await field.click({ timeout: 5000 });
    if ((await field.innerText()).trim()) return false;
    await options.page.keyboard.insertText(body);
    await options.page.waitForTimeout(350);
    return (await field.innerText()) === body;
  };
  const dispatch = async (action: TeamsAction): Promise<'refused' | 'uncertain' | 'confirmed'> => {
    if (
      prepared !== action ||
      !preparedConversation ||
      !(await active()) ||
      ('teamId' in action
        ? !(await channelTarget(preparedConversation))
        : (await sendTo(preparedConversation).count()) !== 1)
    )
      return 'refused';
    if (action.kind === 'send' && 'teamId' in action && preparedEditor) {
      const field = channelEditor(action.root),
        submit = channelSend(action.conversation, action.root);
      if (
        !(await sameNode(preparedEditor, field)) ||
        (await options.page.locator(field).innerText()) !== action.body ||
        (await submit.count()) !== 1 ||
        !(await submit.isEnabled()) ||
        !(await channelTarget(action.conversation))
      )
        return 'refused';
      prepared = null;
      return submitNativeEffect(options, action, () => submit.click({ timeout: 5000 }));
    }
    if (
      action.kind === 'send' &&
      !('teamId' in action) &&
      preparedEditor &&
      (await sameNode(preparedEditor, '[data-tid="ckeditor"][contenteditable="true"]')) &&
      (await editor().count()) === 1 &&
      !(await editor().innerText()).trim() &&
      (await send().count()) === 1
    ) {
      if (!(await enterText(editor(), action.body))) return 'refused';
      if (
        !options.current() ||
        options.signal.aborted ||
        !(await sameNode(preparedEditor, '[data-tid="ckeditor"][contenteditable="true"]')) ||
        (await editor().innerText()) !== action.body ||
        !(await controlsReady()) ||
        (await sendTo(preparedConversation).count()) !== 1
      )
        return 'refused';
      prepared = null;
      await preparedEditor.dispose().catch(() => undefined);
      preparedEditor = null;
      return submitNativeEffect(options, action, () => sendTo(action.conversation).click({ timeout: 5000 }));
    }
    if (
      (action.kind === 'edit' || action.kind === 'delete') &&
      preparedRow &&
      (await sameNode(preparedRow, messageSelector(action))) &&
      options.heldMessage(action.conversation, action.message, action.revision)
    ) {
      const held = options.heldMessage(action.conversation, action.message, action.revision)!;
      const row = options.page.locator(messageSelector(action));
      if ((await row.getByText(held.body, { exact: true }).count()) !== 1) return 'refused';
      await row.hover({ timeout: 5000 });
      await options.page.mouse?.move(1, 1);
      await row.hover({ timeout: 5000 });
      const hidden = row.locator('[data-tid="message-actions-menu-hidden-button"]');
      if ((await hidden.count()) !== 1) return 'refused';
      const edit = options.page.locator(
        action.kind === 'edit' ? '[data-tid="message-actions-edit"]' : '[data-tid="message-actions-more"]',
      );
      if (
        !(await edit.waitFor({ timeout: 900 }).then(
          () => true,
          () => false,
        ))
      ) {
        await hidden.evaluate((element) => {
          (element as { click(): void }).click();
        });
        await edit.waitFor({ timeout: 4000 });
      }
      if ((await edit.count()) !== 1 || !(await edit.isEnabled())) return 'refused';
      if (action.kind === 'edit') {
        await edit.click({ timeout: 5000 });
        const done = options.page.getByRole('button', { name: 'Done', exact: true });
        await done.waitFor({ timeout: 5000 });
        const candidates = await editor().all();
        const matches = [];
        for (const candidate of candidates)
          if ((await candidate.innerText()).trim() === held.body) matches.push(candidate);
        if (matches.length !== 1 || (await done.count()) !== 1) return 'refused';
        const compose = matches[0]!;
        await compose.fill(action.body, { timeout: 5000 });
        if (
          ('teamId' in action && !(await channelTarget(action.conversation))) ||
          (await compose.innerText()) !== action.body ||
          !(await done.isEnabled())
        )
          return 'refused';
        prepared = null;
        return submitNativeEffect(options, action, () => done.click({ timeout: 5000 }));
      }
      const more = options.page.locator('[data-tid="message-actions-more"]');
      if ((await more.count()) !== 1) return 'refused';
      await more.click({ timeout: 5000 });
      const remove = options.page.locator('[data-tid="message-actions-delete"]');
      await remove.waitFor({ timeout: 4000 });
      if (
        ('teamId' in action && !(await channelTarget(action.conversation))) ||
        (await remove.count()) !== 1 ||
        !(await remove.isEnabled())
      )
        return 'refused';
      prepared = null;
      return submitNativeEffect(options, action, () => remove.click({ timeout: 5000 }));
    }
    return 'refused';
  };
  return {
    port: {
      inspectsOriginal: true,
      accountKey: options.accountKey,
      current: options.current,
      identity: member.identity,
      now: options.now,
      inspect,
      dispatch,
    },
    rights,
    close: async () => {
      // A switched chat may hold identical text, so leave native drafts untouched.
      await preparedEditor?.dispose().catch(() => undefined);
      await preparedRow?.dispose().catch(() => undefined);
      preparedEditor = null;
      preparedRow = null;
      prepared = null;
      preparedConversation = null;
      await member.close();
    },
  };
}
