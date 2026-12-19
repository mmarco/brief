import { teamsBody } from '../../../../connectors/teams/pages';
import type { TeamsActionCapability } from '../teamsCapability';
/** The isolated Electron scenario owns these native IDs. No network or profile discovery. */
export function teamsFixture(): TeamsActionCapability {
  const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
  const address = 'alex@example.org';
  const accountKey = tenant + ':' + address;
  const contacts = [
    { id: 'mina', name: 'Mina Torres' },
    { id: 'ada', name: 'Ada Chen' },
  ];
  const rows = new Map([
    ['post', { conversation: 'design', root: null }],
    ['reply', { conversation: 'design', root: 'post' }],
    ['note', { conversation: 'dm', root: null }],
  ]);
  return {
    recipients: (key) => (key === accountKey ? contacts : []),
    authorize: (key) => key === accountKey,
    permissions: (key, conversation, root) =>
      key === accountKey
        ? {
            send: true,
            read: conversation === 'dm',
            recipients: true,
            mentions: true,
            owned: [...rows]
              .filter(([, row]) => row.conversation === conversation && row.root === root)
              .map(([id]) => ({ id, revision: 1, edit: true, delete: true })),
          }
        : undefined,
    port: (key) =>
      key !== accountKey
        ? null
        : {
            accountKey,
            now: Date.now,
            current: () => true,
            identity: async () => ({ url: 'https://teams.cloud.microsoft/', tenant, address, guest: false }),
            inspect: async (action) => {
              const start = action.kind === 'start';
              const message = 'message' in action ? action.message : null;
              const row = message ? rows.get(message) : undefined;
              const conversation = start ? null : (row?.conversation ?? action.conversation);
              const channel = conversation === 'design';
              return {
                allowed: (!message || !!row) && (start || channel || conversation === 'dm'),
                kind: start ? 'group' : channel ? 'channel' : 'direct',
                conversation,
                ...(channel ? { teamId: 'work' } : {}),
                root: row ? row.root : 'root' in action ? action.root : null,
                message,
                revision: message ? 1 : null,
                own: !!row,
                recipients: start ? ['ada', 'mina'] : [],
                body: 'body' in action ? action.body : '',
                files: [],
                mentions: [],
              };
            },
            dispatch: async (action) => {
              if (action.kind === 'delete' && !rows.delete(action.message)) return 'refused';
              return 'confirmed';
            },
          },
  };
}

const workTenant = '11111111-1111-1111-1111-111111111111';
const workAddress = 'fixture-work@contoso.example';

export function teamsPageFixture(accounts: readonly { email: string; tenant?: string }[]) {
  const signedIn = accounts.some((a) => a.email === workAddress && a.tenant === workTenant);
  if (!signedIn) return { status: 403, body: 'No matching fixture session' };
  return {
    type: 'text/html',
    body:
      '<!doctype html><main data-work="' +
      workTenant +
      ':' +
      workAddress +
      '"><article data-stream="dm" id="note">Fixture agenda</article><article data-stream="design" id="post">Launch plan</article><article data-stream="design" data-parent="post" id="reply">Launch confirmed</article></main>',
  };
}

export async function teamsHistoryFixture(
  page: import('../../../../shared/node/browser-session/attach').Page,
  work: import('../../../workers/backfill-protocol').TeamsHistoryWork,
): Promise<import('../../../../connectors/teams/connector').TeamsReadPort> {
  const origin = work.browser.origins.app.teams;
  if (
    !origin ||
    !/^http:\/\/teams\.microsoft\.localhost:\d+$/.test(origin) ||
    work.accountKey !== workTenant + ':' + workAddress
  )
    throw Error('teams-fixture-unavailable');
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const current = () => !page.isClosed() && new URL(page.url()).origin === origin;
  return {
    current,
    checkpoint: () => null,
    identity: async () =>
      current() && (await page.locator('main').getAttribute('data-work')) === work.accountKey
        ? { url: 'https://teams.cloud.microsoft/', tenant: workTenant, address: workAddress, guest: false }
        : null,
    streams: async () => work.selected,
    page: async (stream, previous) => {
      const records = await Promise.all(
        (await page.locator('article').all()).map(async (n) => ({
          conversation: await n.getAttribute('data-stream'),
          id: (await n.getAttribute('id')) ?? '',
          body: (await n.textContent()) ?? '',
          parent: await n.getAttribute('data-parent'),
        })),
      );
      const messages = records
        .filter((r) => r.conversation === stream)
        .map((r, i) => ({
          ...r,
          ...(r.id === 'note' ? teamsBody('RichText/Html', r.body + ' <img alt="😀">') : {}),
          conversation: stream,
          author: 'mina',
          revision: 1,
          sentAt: Math.floor(Date.now() / 86400000) * 86400000 + i,
          deleted: false,
          mentions: [],
          files: [],
          reactions: [],
        }));
      return {
        batch: {
          accountKey: work.accountKey,
          stream,
          previous,
          next: String(Number(previous) + 1),
          messages,
          conversations: [],
        },
        more: false,
        unsupported: messages.length ? 0 : 1,
      };
    },
  };
}
