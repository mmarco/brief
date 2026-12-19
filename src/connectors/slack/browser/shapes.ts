/**
 * The forms of the Slack web API answers that the browser source and writer read (add-browser-session-sources D7).
 * An answer without these forms throws `BrowserNeedsUpdateError` through `parseShape`: nothing from it is stored, and
 * a short or malformed read never counts as evidence of deletion. Unknown fields pass through and are not read.
 *
 * The spike recorded the web API methods and the `ok` and `error` fields. The other fields are the fixture design of
 * this change, from Slack's public web API documentation; tasks 15.x confirm them on a real workspace.
 */
import { z } from 'zod';
import { parseItems } from '../../../shared/node/browser-session/shape';

const ts = z.string().regex(/^\d{1,12}\.\d{1,6}$/);
const id = z.string().regex(/^[A-Z0-9]{2,40}$/);
const ok = z.literal(true);

export const slackAuthTestShape = z.object({ ok, team_id: id, user_id: id }).passthrough();

const conversation = z
  .object({
    id,
    name: z.string().optional(),
    is_channel: z.boolean().optional(),
    is_group: z.boolean().optional(),
    is_im: z.boolean().optional(),
    is_mpim: z.boolean().optional(),
    is_private: z.boolean().optional(),
    is_archived: z.boolean().optional(),
    is_member: z.boolean().optional(),
    user: z.string().optional(),
    members: z.array(z.string()).optional(),
    num_members: z.number().int().nonnegative().optional(),
  })
  .passthrough();
export type SlackConversationJson = z.infer<typeof conversation>;

export const slackUserBootShape = z
  .object({
    ok,
    self: z.object({ id, name: z.string() }).passthrough(),
    team: z
      .object({
        id,
        name: z.string(),
        domain: z.string().optional(),
        url: z.string().optional(),
        enterprise_id: z.string().optional(),
      })
      .passthrough(),
    channels: z.array(conversation),
    ims: z.array(conversation).default([]),
    starred: z.array(z.string()).default([]),
    prefs: z
      .object({ vip_users: z.string().optional(), muted_channels: z.string().optional() })
      .passthrough()
      .default({}),
  })
  .passthrough();

export const slackSectionsShape = z
  .object({
    ok,
    channel_sections: z.array(
      z
        .object({
          channel_section_id: z.string().min(1),
          name: z.string().optional(),
          channel_ids_page: z
            .object({ channel_ids: z.array(z.string()) })
            .passthrough()
            .optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const count = z
  .object({
    id,
    last_read: z.string(),
    latest: z.string().optional(),
    mention_count: z.number().int().nonnegative().default(0),
    has_unreads: z.boolean().default(false),
  })
  .passthrough();
export const slackCountsShape = z
  .object({
    ok,
    channels: z.array(count),
    mpims: z.array(count).default([]),
    ims: z.array(count).default([]),
    threads: z
      .object({
        has_unreads: z.boolean(),
        mention_count: z.number().int().nonnegative(),
        unread_count_by_channel: z.record(z.string(), z.number().int().nonnegative()).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const slackSearchShape = z
  .object({
    ok,
    messages: z
      .object({
        matches: z.array(
          z
            .object({
              channel: z.object({ id }).passthrough(),
              ts,
              user: z.string().optional(),
              thread_ts: ts.optional(),
            })
            .passthrough(),
        ),
        paging: z.object({ page: z.number(), pages: z.number() }).passthrough().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const file = z
  .object({
    id,
    name: z.string().default(''),
    title: z.string().default(''),
    mimetype: z.string().optional(),
    mode: z.string().optional(),
    size: z.number().int().nonnegative().default(0),
    url_private: z.string().optional(),
    url_private_download: z.string().optional(),
    external_url: z.string().optional(),
  })
  .passthrough();
export type SlackFileJson = z.infer<typeof file>;

export const slackMessageShape = z
  .object({
    ts,
    user: z.string().optional(),
    bot_id: z.string().optional(),
    subtype: z.string().optional(),
    thread_ts: ts.optional(),
    text: z.string().optional(),
    blocks: z.unknown().optional(),
    attachments: z.unknown().optional(),
    client_msg_id: z.string().optional(),
    reply_count: z.number().int().nonnegative().optional(),
    latest_reply: ts.optional(),
    last_read: ts.optional(),
    subscribed: z.boolean().optional(),
    edited: z.object({ ts }).passthrough().optional(),
    reactions: z
      .array(
        z.object({ name: z.string(), users: z.array(z.string()).default([]), count: z.number().int() }).passthrough(),
      )
      .optional(),
    files: z.array(file).optional(),
  })
  .passthrough();
export type SlackMessageJson = z.infer<typeof slackMessageShape>;

export const slackHistoryShape = z
  .object({
    ok,
    messages: z.array(slackMessageShape),
    // No default: an answer without it has more pages when its `next_cursor` is not empty (`hasNextPage`).
    has_more: z.boolean().optional(),
    response_metadata: z
      .object({ next_cursor: z.string().default('') })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * The frame of a history or replies answer (make-source-imports-resilient D2): the list and the paging fields. Each
 * message is checked on its own (`parseSlackMessages`).
 */
const slackHistoryFrameShape = slackHistoryShape.extend({ messages: z.array(z.unknown()) });

/**
 * A history or replies answer checked in 2 steps. A frame of another form throws `BrowserNeedsUpdateError`. A message
 * of another form is returned in `bad` with its timestamp when it has one, and the others are kept.
 */
export function parseSlackMessages(value: unknown, where: string) {
  return parseItems(
    {
      frame: slackHistoryFrameShape,
      items: (frame) => frame.messages,
      item: slackMessageShape,
      key: (raw) => {
        const ts = (raw as { ts?: unknown } | null)?.ts;
        return typeof ts === 'string' && /^\d{1,12}\.\d{1,6}$/.test(ts) ? ts : null;
      },
    },
    value,
    where,
  );
}

export const slackThreadViewShape = z
  .object({
    ok,
    threads: z.array(z.object({ root_msg: slackMessageShape.and(z.object({ channel: id })) }).passthrough()),
    has_more: z.boolean().default(false),
  })
  .passthrough();

export const slackUserInfoShape = z
  .object({
    ok,
    user: z
      .object({
        id,
        name: z.string(),
        real_name: z.string().optional(),
        deleted: z.boolean().optional(),
        is_bot: z.boolean().optional(),
        is_app_user: z.boolean().optional(),
        team_id: z.string().optional(),
        profile: z
          .object({
            display_name: z.string().optional(),
            real_name: z.string().optional(),
            title: z.string().optional(),
            email: z.string().optional(),
            phone: z.string().optional(),
          })
          .passthrough()
          .default({}),
      })
      .passthrough(),
  })
  .passthrough();

export const slackEmojiListShape = z.object({ ok, emoji: z.record(z.string(), z.string()) }).passthrough();

export const slackFileInfoShape = z.object({ ok, file }).passthrough();

export const slackPostShape = z.object({ ok, channel: id, ts, message: slackMessageShape }).passthrough();

export const slackReactionsGetShape = z.object({ ok, message: slackMessageShape }).passthrough();

export const slackConversationInfoShape = z
  .object({
    ok,
    channel: z
      .object({
        id,
        is_archived: z.boolean().optional(),
        is_member: z.boolean().optional(),
        is_read_only: z.boolean().optional(),
        // The real workspace (2026-12-06): an IM has `is_im` and `user`, and no `is_member` or `is_read_only`.
        is_im: z.boolean().optional(),
        user: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();
