import TurndownService from 'turndown';
import { z } from 'zod';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import type { OutlookPrincipal } from './identity';

const id = z.string().min(1).max(2048);
const envelope = z.object({ tenantId: z.string().uuid(), messages: z.array(z.unknown()).max(500) });
const nativeMessage = z.object({
  id,
  conversationid: id,
  from: id,
  messagetype: z.enum(['Text', 'RichText/Html']),
  content: z.string().max(1_000_000),
  version: z
    .union([z.string().regex(/^\d+$/).transform(Number), z.number()])
    .pipe(z.number().int().nonnegative().safe()),
  composetime: z.string().datetime({ offset: true }),
  properties: z
    .object({
      deletetime: z
        .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/).transform(Number)])
        .nullish(),
    })
    .nullish(),
});

function converterForTeams() {
  const converter = new TurndownService();
  converter.addRule('ignoreActiveContent', {
    filter: ['img', 'script', 'style', 'iframe', 'object', 'embed', 'svg', 'video', 'audio'],
    replacement: () => '',
  });
  converter.addRule('labelsOnly', { filter: 'a', replacement: (content) => content });
  return converter;
}
const legacy = converterForTeams();
// Only a single Unicode emoji sequence is content. Never use a URL or arbitrary alt label.
const emoji =
  /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;
type ImageAttributes = { getAttribute(name: string): string | null };

/** Accept only the static Teams expression form. Never load the URL or copy arbitrary labels. */
function teamsExpression(node: ImageAttributes, alt: string): string | undefined {
  if (!/^https?:\/\/schema\.skype\.com\/Emoji$/i.test(node.getAttribute('itemtype') ?? '')) return;
  const src = node.getAttribute('src') ?? '';
  if (
    !src.startsWith('https://statics.teams.cdn.office.net/') ||
    !src.includes('/personal-expressions/') ||
    !src.includes('/emoticons/')
  )
    return;
  if (!alt && node.getAttribute('itemid') === 'smile' && src.split(/[?#]/, 1)[0]?.includes('/smile/')) return '🙂';
  if (!alt || alt.length > 64) return;
  const parts = Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(alt), (p) => p.segment);
  if (parts.length === 2 && parts.every((part) => emoji.test(part))) return alt;
}

export function teamsBody(kind: 'Text' | 'RichText/Html', content: string) {
  if (kind === 'Text') return { body: content };
  const legacyBody = legacy.turndown(content);
  if (!/<img\b/i.test(content)) return { body: legacyBody };
  let uncertain = false;
  const markdown = converterForTeams();
  markdown.addRule('emoji', {
    filter: 'img',
    replacement: (_, node) => {
      const image = node as unknown as ImageAttributes;
      const alt = image.getAttribute('alt') ?? '';
      if (alt.length <= 64 && emoji.test(alt)) return alt;
      const expression = teamsExpression(image, alt);
      if (expression) return expression;
      uncertain = true;
      return '';
    },
  });

  const body = markdown.turndown(content);
  return { body, ...(body !== legacyBody ? { legacyBody } : {}), ...(uncertain ? { uncertainBody: true } : {}) };
}
export function teamsMessageText(kind: 'Text' | 'RichText/Html', content: string) {
  return teamsBody(kind, content).body;
}

/** The metadata of a history answer (recorded 2026-12-15): `backwardLink` only when an older page exists. */
const historyMetadata = z.object({ backwardLink: z.string().min(1).max(8192).optional() });

/** The conversation and the root message id that a `conversationLink` (`…/conversations/<id>;messageid=<id>`) names. */
function linkTarget(link: string): { conversation: string; messageId?: string } | null {
  const tail = /\/conversations\/([^/?#]+)$/i.exec(link)?.[1];
  if (!tail) return null;
  const [segment, ...params] = tail.split(';');
  let conversation: string;
  try {
    conversation = decodeURIComponent(segment!);
  } catch {
    return null;
  }
  const messageId = params.find((p) => p.startsWith('messageid='))?.slice('messageid='.length);
  return messageId ? { conversation, messageId } : { conversation };
}

/**
 * Normalize the text subset. Never publish a checkpoint for an incomplete or unsolicited startup sample.
 *
 * With `expected.conversation` (a history read of that conversation), the answer must also hold no message of another
 * conversation, by `conversationid` or `conversationLink`, and its metadata must be the recorded form. The result then
 * gives the older-page link (`older`, from `_metadata.backwardLink`) and, for a channel reply, its root post (`root`,
 * from `rootMessageId` and `conversationLink`). Any failure throws `teams-page-unverified` and emits no message.
 */
export function parseTeamsPage(value: unknown, expectedTenant: string, expected?: { conversation: string }) {
  const result = envelope.safeParse(value);
  if (!result.success || result.data.tenantId.toLowerCase() !== expectedTenant.toLowerCase())
    throw new Error('teams-page-unverified');
  let older: string | undefined;
  if (expected) {
    const metadata = historyMetadata.safeParse((value as { _metadata?: unknown })._metadata);
    if (!metadata.success) throw new Error('teams-page-unverified');
    older = metadata.data.backwardLink;
  }
  const messages = result.data.messages.flatMap((raw) => {
    const record = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    let root: string | undefined;
    if (expected) {
      if (typeof record.conversationid === 'string' && record.conversationid !== expected.conversation)
        throw new Error('teams-page-unverified');
      const link = typeof record.conversationLink === 'string' ? linkTarget(record.conversationLink) : undefined;
      if (link === null || (link && link.conversation !== expected.conversation))
        throw new Error('teams-page-unverified');
      const named = typeof record.rootMessageId === 'string' ? record.rootMessageId : undefined;
      if (named && link?.messageId && named !== link.messageId) throw new Error('teams-page-unverified');
      const rootId = named ?? link?.messageId;
      if (rootId && rootId !== record.id) root = rootId;
    }
    const parsed = nativeMessage.safeParse(raw);
    if (!parsed.success) return [];
    const item = parsed.data;
    const deleted = Number(item.properties?.deletetime ?? 0) > 0;
    return [
      {
        id: item.id,
        conversation: item.conversationid,
        author: item.from,
        revision: item.version,
        sentAt: Date.parse(item.composetime),
        deleted,
        ...(deleted ? { body: '' } : teamsBody(item.messagetype, item.content)),
        ...(root ? { root } : {}),
      },
    ];
  });
  return { messages, unsupported: result.data.messages.length - messages.length, ...(older ? { older } : {}) };
}

export function historyConversation(url: string): string | null {
  try {
    const uri = new URL(url);
    if (uri.origin !== PROVIDER_ORIGINS.microsoft.app.teams) return null;
    const part = /^\/api\/chatsvc\/[a-z0-9-]+\/v1\/users\/me\/conversations\/([^/]+)\/messages$/i.exec(
      uri.pathname,
    )?.[1];
    return part ? decodeURIComponent(part) : null;
  } catch {
    return null;
  }
}

export const TEAMS_SELF_CHAT = '48:notes';
/** Additional checks for an explicitly selected You result. Never infer a self-chat from its authors alone. */
export function selfChatSample(url: string, raw: unknown, principal: OutlookPrincipal) {
  const conversation = historyConversation(url);
  if (conversation !== TEAMS_SELF_CHAT) return null;
  const { messages, unsupported } = parseTeamsPage(raw, principal.tenant);
  if (unsupported || !messages.length) return null;
  const actor = '8:orgid:' + principal.objectId;
  if (!messages.every((m) => m.conversation === conversation && m.author.toLowerCase().split('/').at(-1) === actor))
    return null;
  return { conversation, messages: messages.map((m) => ({ ...m, own: true as const })) };
}
