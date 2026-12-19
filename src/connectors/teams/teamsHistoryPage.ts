import type { Page, Response } from '../../shared/node/browser-session/attach';
import { createHash } from 'node:crypto';
import { microsoftAccountKey } from '../../source/accountKeys';
import type { OutlookPrincipal, TeamsIdentity } from './identity';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import type { TeamsReadPort } from './connector';
import { historyConversation, parseTeamsPage, selfChatSample, TEAMS_SELF_CHAT } from './pages';
import { visibleChats } from './visibleChats';

export interface TeamsHistoryCatalog {
  /** The visible tree is virtualized. It never proves complete discovery. */
  complete: false;
  candidates: { id: string; label: string }[];
  unsupportedRows: number;
  /** Observed history responses are samples, never import checkpoints. */
  observedHistoryIds: string[];
}

type Member = { identity(): Promise<TeamsIdentity | null> };

/** Install before openTeamsMemberPage, so its startup responses are not missed. */
export function createTeamsHistoryCapture(page: Page, signal: AbortSignal) {
  const origin = PROVIDER_ORIGINS.microsoft.app.teams;
  if (!origin) throw Error('teams-unavailable');
  const responses: Response[] = [];
  let closed = false;
  let seenBlank = false;
  let overflow = false;
  const navigated = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame !== page.mainFrame()) return;
    if (frame.url() === 'about:blank') {
      responses.length = 0;
      overflow = false;
      seenBlank = true;
    }
  };
  const observed = (response: Response) => {
    if (!seenBlank || closed || signal.aborted || !response.ok()) return;
    try {
      const request = response.request();
      if (request.method() !== 'GET' || request.frame() !== page.mainFrame()) return;
      if (!historyConversation(response.url())) return;
      if (responses.length === 100) {
        overflow = true;
        return;
      }
      responses.push(response);
    } catch {
      // A detached frame cannot authorize an observation.
    }
  };
  page.on('framenavigated', navigated);
  page.on('response', observed);
  const current = () => !closed && !signal.aborted && !page.isClosed() && new URL(page.url()).origin === origin;
  const close = () => {
    closed = true;
    responses.length = 0;
    page.off('framenavigated', navigated);
    page.off('response', observed);
  };
  return {
    close,
    async open(
      held: OutlookPrincipal,
      member: Member,
      selfSelected = false,
    ): Promise<{
      reader: TeamsReadPort;
      catalog(): Promise<TeamsHistoryCatalog>;
    }> {
      async function verified<T>(read: () => Promise<T>): Promise<T> {
        if (!current() || !seenBlank) throw Error('teams-stale-account');
        const before = await member.identity();
        if (!matches(before, held)) throw Error('teams-unverified-account');
        const value = await read();
        if (!current() || !matches(await member.identity(), held)) throw Error('teams-stale-account');
        return value;
      }
      await verified(async () => undefined);
      async function samples(): Promise<string[]> {
        const ids = new Set<string>();
        if (overflow) return [];
        for (const response of responses) {
          try {
            const id = historyConversation(response.url());
            if (!id) continue;
            const parsed = parseTeamsPage(await response.json(), held.tenant);
            if (
              parsed.unsupported ||
              !parsed.messages.length ||
              parsed.messages.some((item) => item.conversation !== id)
            )
              continue;
            ids.add(id);
          } catch {
            // Reject responses with missing or foreign tenant evidence.
          }
        }
        return [...ids];
      }
      async function selfSample() {
        for (const response of [...responses].reverse()) {
          if (historyConversation(response.url()) !== TEAMS_SELF_CHAT) continue;
          try {
            const raw: unknown = await response.json();
            const sample = selfChatSample(response.url(), raw, held);
            const rawMessages = asRecord(raw)?.messages;
            if (!sample || !Array.isArray(rawMessages)) continue;
            const messages = sample.messages.filter(
              (item, index) => item.deleted || safePlainSelfMessage(rawMessages[index]),
            );
            if (messages.length) return messages;
          } catch {
            // A response without verified tenant and actor evidence is unusable.
          }
        }
        return null;
      }
      async function selectSelf() {
        const search = page.getByRole('combobox', { name: /Search or ask Copilot/i });
        await search.click({ timeout: 8000 });
        await page.getByRole('combobox', { name: /Look for people/i }).fill(held.address, { timeout: 5000 });
        const self = page.getByRole('option', { name: /^Person .+ \(You\)( |$)/ });
        await self.waitFor({ timeout: 10000 });
        if ((await self.count()) !== 1 || !current()) throw Error('teams-unverified-account');
        const history = page
          .waitForResponse(
            (response) =>
              response.ok() &&
              response.request().method() === 'GET' &&
              response.request().frame() === page.mainFrame() &&
              historyConversation(response.url()) === TEAMS_SELF_CHAT,
            { timeout: 12000 },
          )
          .catch(() => null);
        await self.click({ timeout: 5000 });
        await page.getByRole('listitem', { name: /\(You\)/ }).waitFor({ timeout: 10000 });
        if (!(await history)) throw Error('teams-incomplete-page');
      }
      return {
        reader: {
          identity: () => member.identity(),
          current,
          checkpoint: () => null,
          streams: () => verified(async () => (selfSelected ? [TEAMS_SELF_CHAT] : [])),
          page: (stream, previous) =>
            verified(async () => {
              if (
                !selfSelected ||
                stream !== TEAMS_SELF_CHAT ||
                (previous !== null && !/^partial:[a-f0-9]{64}$/.test(previous))
              )
                throw Error('teams-incomplete-page');
              let sample = await selfSample();
              if (!sample) {
                await selectSelf();
                sample = await selfSample();
              }
              if (!sample) throw Error('teams-incomplete-page');
              const messages = sample.map((item) => ({
                ...item,
                parent: null,
                mentions: [],
                files: [],
                reactions: [],
              }));
              const digest = createHash('sha256')
                .update(
                  JSON.stringify(messages.map((item) => [item.id, item.revision, item.deleted, item.body]).sort()),
                )
                .digest('hex');
              const next = `partial:${digest}`;
              if (previous === next || !messages.length) throw Error('teams-incomplete-page');
              return {
                batch: {
                  accountKey: held.accountKey,
                  stream,
                  previous,
                  next,
                  conversations: [{ id: TEAMS_SELF_CHAT, kind: 'direct' as const, name: 'You' }],
                  messages,
                },
                more: true,
                unsupported: 0,
              };
            }),
        },
        catalog: () =>
          verified(async () => {
            const rows = await page.getByRole('treeitem').evaluateAll((elements) =>
              elements.map((element) => {
                const row = element as {
                  getAttribute(name: string): string | null;
                  textContent: string | null;
                };
                return {
                  type: row.getAttribute('data-item-type'),
                  value: row.getAttribute('data-fui-tree-item-value'),
                  label: row.textContent?.trim() ?? '',
                };
              }),
            );
            const found = visibleChats(rows);
            const candidates = found.ids.flatMap((id) => {
              const labels = rows.filter((row) => row.value?.endsWith(id)).map((row) => row.label);
              return labels.length === 1 && labels[0] ? [{ id, label: labels[0] }] : [];
            });
            return {
              complete: false,
              candidates,
              unsupportedRows: found.unsupported + (found.ids.length - candidates.length),
              observedHistoryIds: await samples(),
            };
          }),
      };
    },
  };
}

function matches(identity: TeamsIdentity | null, held: OutlookPrincipal): boolean {
  return (
    !!identity &&
    identity.guest === false &&
    identity.tenant.toLowerCase() === held.tenant.toLowerCase() &&
    identity.address.toLowerCase() === held.address.toLowerCase() &&
    microsoftAccountKey(identity.tenant, identity.address) === held.accountKey &&
    new URL(identity.url).origin === PROVIDER_ORIGINS.microsoft.app.teams
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safePlainSelfMessage(raw: unknown): boolean {
  const item = asRecord(raw);
  if (!item || item.messagetype !== 'Text') return false;
  if (['attachments', 'files', 'replyToId', 'parentMessageId', 'parent'].some((key) => item[key] != null)) return false;
  const properties = asRecord(item.properties);
  if (item.properties != null && !properties) return false;
  if (properties && Object.keys(properties).some((key) => key !== 'deletetime')) return false;
  const annotations = asRecord(item.annotationsSummary);
  if (item.annotationsSummary != null && !annotations) return false;
  return (
    !annotations ||
    Object.values(annotations).every((value) => {
      const detail = asRecord(value);
      return detail !== null && Object.keys(detail).length === 0;
    })
  );
}
