import { visibleChats } from '../../../src/connectors/teams/visibleChats';
import type { BrowserSession } from '../../../src/main/browser-session';
import { readSignedInIdentity } from '../../../src/main/browser-session/identity';
import type { Page } from '../../../src/shared/node/browser-session/attach';
import { openTeamsMemberPage } from '../../../src/connectors/teams/memberPage';
import type { OutlookPrincipal } from '../../../src/connectors/teams/identity';
import { historyConversation, selfChatSample, TEAMS_SELF_CHAT } from '../../../src/connectors/teams/pages';
import { PROVIDER_ORIGINS } from '../../../src/shared/node/browser-session/providerOrigins';
import { openSelfChat } from '../../../src/connectors/teams/selfChat';

/** The self-chat step has its production owner; the check runner and the diagnosis use it. */
export { openSelfChat };

async function selfRead(page: Page, principal: OutlookPrincipal) {
  let history: Promise<Awaited<ReturnType<Page['waitForResponse']>> | null> = Promise.resolve(null);
  const opened = await openSelfChat(page, principal, {
    beforeClick: () => {
      history = page
        .waitForResponse(
          (r) =>
            r.ok() &&
            r.request().method() === 'GET' &&
            r.request().frame() === page.mainFrame() &&
            historyConversation(r.url()) === TEAMS_SELF_CHAT,
          { timeout: 12000 },
        )
        .catch(() => null);
    },
  });
  if (!opened) return null;
  const response = await history;
  if (!response) return null;
  return selfChatSample(response.url(), await response.json(), principal);
}

export type VerifySample = (
  principal: OutlookPrincipal,
  sample: NonNullable<ReturnType<typeof selfChatSample>>,
  identity: Awaited<ReturnType<typeof openTeamsMemberPage>>['identity'],
  current: () => boolean,
) => Promise<void>;

/** The caller owns the session. Return aggregate checks only. */
export async function checkTeamsSession(
  session: BrowserSession,
  signal: AbortSignal,
  includeSelf: boolean,
  verify?: VerifySample,
  expectedAccount?: string,
) {
  signal.throwIfAborted();
  const origins = session.origins('microsoft');
  if (!origins.app.teams || origins.app.teams !== PROVIDER_ORIGINS.microsoft.app.teams)
    throw new Error('teams-unavailable');
  return session.withAccountPage<Record<string, boolean | number>>(
    { provider: 'microsoft', accountKey: expectedAccount ?? 'identity-check' },
    async (page) => {
      const outlook = await readSignedInIdentity(page, 'microsoft', origins, { compareMicrosoftObject: true });
      if (outlook.kind !== 'signed-in' || !outlook.identity.tenant || !outlook.identity.microsoftObjectId)
        return { outlook_principal: false };
      const { accountKey, label: address, tenant, microsoftObjectId: objectId } = outlook.identity;
      signal.throwIfAborted();
      if (expectedAccount !== undefined && accountKey !== expectedAccount) throw new Error('teams-wrong-account');
      return checkTeamsMember(page, { accountKey, address, tenant, objectId }, signal, includeSelf, verify);
    },
    signal,
  );
}

export async function checkTeamsMember(
  page: Page,
  principal: OutlookPrincipal,
  signal: AbortSignal,
  includeSelf: boolean,
  verify?: VerifySample,
) {
  const facts: Record<string, boolean | number> = { outlook_principal: true };
  let previous: Set<string> | undefined;
  const read = async () => {
    const member = await openTeamsMemberPage(page, principal, signal);
    try {
      const before = await member.identity();
      facts.verified_before = !!before;
      if (!before) return null;
      const sample = includeSelf ? await selfRead(page, principal) : null;
      const visible = sample
        ? visibleChats(
            await page.getByRole('treeitem').evaluateAll((els) =>
              els.map((e) => {
                const element = e as { getAttribute(name: string): string | null };
                return {
                  type: element.getAttribute('data-item-type'),
                  value: element.getAttribute('data-fui-tree-item-value'),
                };
              }),
            ),
          )
        : null;
      const after = await member.identity();
      if (after && visible) {
        facts.visible_chat_ids = visible.ids.length;
        facts.unsupported_chat_rows = visible.unsupported;
        if (previous) facts.repeated_chat_ids = visible.ids.filter((id) => previous?.has(id)).length;
        previous = new Set(visible.ids);
      }
      facts.verified_after = !!after;
      if (after && sample && verify) await verify(principal, sample, member.identity, () => !signal.aborted);
      return after ? sample : null;
    } finally {
      await member.close();
    }
  };
  const first = await read();
  if (!includeSelf) return facts;
  facts.self_sample = !!first;
  if (!first) return facts;
  facts.messages = first.messages.length;
  facts.tombstones = first.messages.filter((m) => m.deleted).length;
  const second = await read();
  facts.stable_conversation = !!second && first.conversation === second.conversation;
  facts.stable_messages =
    !!second &&
    first.messages.length === second.messages.length &&
    first.messages.every((m) =>
      second.messages.some((n) => n.id === m.id && n.revision === m.revision && n.deleted === m.deleted),
    );
  return facts;
}
