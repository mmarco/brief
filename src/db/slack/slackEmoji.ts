/**
 * A Slack workspace's custom emoji (add-slack-custom-emoji-images, D3 to D5, D7): all SQL for `slack_emoji`.
 *
 * The helper's `brief_emoji` is the list as Slack last gave it. This table is Brief's lasting record: it outlives the
 * helper store (Disconnect deletes that store) and an emoji that Slack removed. One row per name of an account, with
 * either an image address or an alias target. A row names its saved image by `image_id` and `relative_path`; a row
 * keeps both through a changed address or a failed download, so the old image shows until a new one is saved.
 */
import { randomBytes } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import type { SlackEmojiListItem, SourceEmoji, SourceEmojiMap } from '../../shared/web/sourceEmoji';

export type { SlackEmojiListItem };
import { SLACK_CUSTOM_NAME, slackCustomCodes, slackEmoji } from '../../shared/web/sourceBody/slackEmoji';

/** A failed image is tried again at the earliest this long after its last failure. */
export const SLACK_EMOJI_RETRY_MS = 60 * 60_000;
/** Counted tries for one address. A try that could not reach the host is not counted (it never reaches this table). */
export const SLACK_EMOJI_MAX_ATTEMPTS = 5;
/** How far an alias is followed. */
const ALIAS_STEPS = 3;

/** One listed emoji as the helper's store holds it: exactly one of `url` and `alias_for` is set. */
export interface ListedSlackEmoji {
  name: string;
  url: string | null;
  alias_for: string | null;
}
export type SlackEmojiFailure =
  'too-large' | 'not-an-image' | 'unsafe-file' | 'http-error' | 'redirect-refused' | 'not-listed';
/** A saved image: its path under the emoji root, its verified type and whether it has more than one frame. */
export interface SlackEmojiFile {
  relativePath: string;
  contentType: string;
  animated: boolean;
}

interface Existing {
  name: string;
  url: string | null;
  alias_for: string | null;
  listed: number;
}

/**
 * Bring the account's rows in line with the list Slack gave, in one transaction. A new image is `pending`. A changed
 * address is `pending` again with a fresh count and keeps the old image. A name that changed between image and alias
 * takes the new kind (an alias keeps no image). A name absent from the list keeps its row and image with `listed = 0`.
 * An identical list writes nothing.
 */
export function reconcileSlackEmoji(
  db: Db,
  accountId: string,
  listed: readonly ListedSlackEmoji[],
  now: number,
): { added: number; changed: number; unlisted: number } {
  return db
    .transaction(() => {
      const existing = new Map<string, Existing>();
      for (const r of stmt(db, 'SELECT name,url,alias_for,listed FROM slack_emoji WHERE account_id=?').all(
        accountId,
      ) as Existing[])
        existing.set(r.name, r);
      const insert = stmt(
        db,
        'INSERT INTO slack_emoji(account_id,name,alias_for,url,state,updated_at) VALUES(?,?,?,?,?,?)',
      );
      const toImage = stmt(
        db,
        `UPDATE slack_emoji SET url=?,alias_for=NULL,state='pending',failure=NULL,attempts=0,listed=1,updated_at=?
         WHERE account_id=? AND name=?`,
      );
      const toAlias = stmt(
        db,
        `UPDATE slack_emoji SET alias_for=?,url=NULL,image_id=NULL,relative_path=NULL,content_type=NULL,animated=0,
         state='held',failure=NULL,attempts=0,listed=1,updated_at=? WHERE account_id=? AND name=?`,
      );
      const relist = stmt(db, 'UPDATE slack_emoji SET listed=1,updated_at=? WHERE account_id=? AND name=?');
      const unlist = stmt(db, 'UPDATE slack_emoji SET listed=0,updated_at=? WHERE account_id=? AND name=?');
      let added = 0,
        changed = 0,
        unlisted = 0;
      const seen = new Set<string>();
      for (const e of listed) {
        const isAlias = e.alias_for !== null && e.alias_for !== '';
        if (!SLACK_CUSTOM_NAME.test(e.name) || seen.has(e.name) || (!isAlias && !e.url)) continue;
        seen.add(e.name);
        const old = existing.get(e.name);
        if (!old) {
          insert.run(
            accountId,
            e.name,
            isAlias ? e.alias_for : null,
            isAlias ? null : e.url,
            isAlias ? 'held' : 'pending',
            now,
          );
          added++;
        } else if (isAlias ? old.alias_for !== e.alias_for : old.url !== e.url) {
          if (isAlias) toAlias.run(e.alias_for, now, accountId, e.name);
          else toImage.run(e.url, now, accountId, e.name);
          changed++;
        } else if (old.listed === 0) relist.run(now, accountId, e.name);
      }
      for (const old of existing.values())
        if (old.listed === 1 && !seen.has(old.name)) {
          unlist.run(now, accountId, old.name);
          unlisted++;
        }
      return { added, changed, unlisted };
    })
    .immediate();
}

/**
 * The custom names that the account's imported messages use, in their bodies and as reactions: one pass over the
 * account's messages. The download queue takes these first.
 */
export function usedSlackEmojiNames(db: Db, accountId: string): Set<string> {
  const used = new Set<string>();
  const rows = stmt(
    db,
    "SELECT body,reactions_json reactions FROM slack_messages WHERE account_id=? AND (instr(body,':')>0 OR reactions_json<>'[]')",
  ).iterate(accountId) as IterableIterator<{ body: string; reactions: string }>;
  for (const r of rows) {
    for (const name of slackCustomCodes(r.body)) used.add(name);
    if (r.reactions === '[]') continue;
    try {
      for (const reaction of JSON.parse(r.reactions) as Array<{ emoji?: unknown }>) {
        const name = typeof reaction.emoji === 'string' ? reactionName(reaction.emoji) : '';
        if (name && slackEmoji(name) === null && SLACK_CUSTOM_NAME.test(name)) used.add(name);
      }
    } catch {
      /* a malformed reactions value names no emoji */
    }
  }
  return used;
}

/** A reaction's emoji name without a skin tone suffix (`+1::skin-tone-2` is `+1`). */
export function reactionName(emoji: string): string {
  const cut = emoji.indexOf('::');
  return cut < 0 ? emoji : emoji.slice(0, cut);
}

/**
 * Up to `limit` names to download now: listed images that are `pending`, and `failed` ones whose last failure is at
 * least SLACK_EMOJI_RETRY_MS old and that have counted tries left. Names in `used` come first, then the rest by name.
 */
export function pendingSlackEmoji(
  db: Db,
  accountId: string,
  used: ReadonlySet<string>,
  now: number,
  limit: number,
): string[] {
  const names = stmt(
    db,
    `SELECT name FROM slack_emoji WHERE account_id=? AND url IS NOT NULL AND listed=1
     AND (state='pending' OR (state='failed' AND attempts<? AND updated_at<=?)) ORDER BY name`,
  )
    .pluck()
    .all(accountId, SLACK_EMOJI_MAX_ATTEMPTS, now - SLACK_EMOJI_RETRY_MS) as string[];
  if (used.size === 0) return names.slice(0, limit);
  const first: string[] = [],
    rest: string[] = [];
  for (const name of names) (used.has(name) ? first : rest).push(name);
  return [...first, ...rest].slice(0, limit);
}

/** Whether the account still has an image to download, now or after a retry wait. */
export function slackEmojiOutstanding(db: Db, accountId: string): boolean {
  return (
    stmt(
      db,
      `SELECT 1 FROM slack_emoji WHERE account_id=? AND url IS NOT NULL AND listed=1
       AND (state='pending' OR (state='failed' AND attempts<?)) LIMIT 1`,
    ).get(accountId, SLACK_EMOJI_MAX_ATTEMPTS) !== undefined
  );
}

/** The image is saved. The row keeps its image id, or gets one (32 random hex characters) the first time. */
export function markSlackEmojiHeld(db: Db, accountId: string, name: string, file: SlackEmojiFile, now: number): void {
  stmt(
    db,
    `UPDATE slack_emoji SET state='held',failure=NULL,relative_path=?,content_type=?,animated=?,
     image_id=coalesce(image_id,?),updated_at=? WHERE account_id=? AND name=? AND url IS NOT NULL`,
  ).run(
    file.relativePath,
    file.contentType,
    file.animated ? 1 : 0,
    randomBytes(16).toString('hex'),
    now,
    accountId,
    name,
  );
}

/** One counted failure of the row's address. An image the row already holds stays and keeps showing. */
export function markSlackEmojiFailed(
  db: Db,
  accountId: string,
  name: string,
  failure: SlackEmojiFailure,
  now: number,
): void {
  stmt(
    db,
    `UPDATE slack_emoji SET state='failed',failure=?,attempts=attempts+1,updated_at=? WHERE account_id=? AND name=? AND url IS NOT NULL`,
  ).run(failure, now, accountId, name);
}

interface ResolveRow {
  name: string;
  alias_for: string | null;
  image_id: string | null;
  animated: number;
}
function rowsByName(db: Db, accountId: string, names: readonly string[]): Map<string, ResolveRow> {
  const found = new Map<string, ResolveRow>();
  for (let offset = 0; offset < names.length; offset += 400) {
    const chunk = names.slice(offset, offset + 400);
    for (const r of stmt(
      db,
      `SELECT name,alias_for,image_id,animated FROM slack_emoji WHERE account_id=? AND name IN (${chunk.map(() => '?').join(',')})`,
    ).all(accountId, ...chunk) as ResolveRow[])
      found.set(r.name, r);
  }
  return found;
}

/**
 * What each custom name shows in a record of this account. A name with a saved image gives the image. An alias is
 * followed for at most 3 steps: a standard target gives its character. Every other name is left out, so it stays as
 * typed. A name of another account never resolves.
 */
export function resolveSlackEmoji(db: Db, accountId: string, names: readonly string[]): SourceEmojiMap {
  const wanted = [...new Set(names)].filter((n) => SLACK_CUSTOM_NAME.test(n));
  if (wanted.length === 0) return {};
  const rows = rowsByName(db, accountId, wanted);
  let frontier = [...rows.values()];
  for (let step = 0; step < ALIAS_STEPS; step++) {
    const next = [
      ...new Set(
        frontier.flatMap((r) =>
          r.alias_for !== null && !rows.has(r.alias_for) && slackEmoji(r.alias_for) === null ? [r.alias_for] : [],
        ),
      ),
    ];
    if (next.length === 0) break;
    const more = rowsByName(db, accountId, next);
    for (const [name, r] of more) rows.set(name, r);
    frontier = [...more.values()];
  }
  const out: Record<string, SourceEmoji> = {};
  for (const name of wanted) {
    let row = rows.get(name);
    for (let step = 0; row; step++) {
      if (row.alias_for === null) {
        if (row.image_id !== null) out[name] = { image: row.image_id, animated: row.animated === 1 };
        break;
      }
      if (step === ALIAS_STEPS) break;
      const char = slackEmoji(row.alias_for);
      if (char !== null) {
        out[name] = { char };
        break;
      }
      row = rows.get(row.alias_for);
    }
  }
  return out;
}

/**
 * Every listed custom emoji of one account, by name. `image` is the 32-hex image id when saved. An alias follows the
 * same steps as resolveSlackEmoji. A name with no saved image is still listed, with `image: null`.
 */
export function slackEmojiList(db: Db, accountId: string): SlackEmojiListItem[] {
  const names = stmt(db, 'SELECT name FROM slack_emoji WHERE account_id=? AND listed=1 ORDER BY name')
    .pluck()
    .all(accountId) as string[];
  const resolved = resolveSlackEmoji(db, accountId, names);
  return names.map((name) => {
    const shown = Object.hasOwn(resolved, name) ? resolved[name] : undefined;
    return {
      name,
      image: shown && 'image' in shown ? shown.image : null,
      animated: shown && 'image' in shown ? shown.animated : false,
      aliasChar: shown && 'char' in shown ? shown.char : null,
    };
  });
}

/** The custom names one record can show: the codes of its body, and its reaction names (without a skin tone). */
export function slackRecordEmojiNames(body: string, reactions: ReadonlyArray<{ emoji: string }>): string[] {
  const names = new Set(slackCustomCodes(body));
  for (const r of reactions) {
    const name = reactionName(r.emoji);
    if (slackEmoji(name) === null && SLACK_CUSTOM_NAME.test(name)) names.add(name);
  }
  return [...names];
}

/** The record's own part of a resolved map, or undefined when none of its names resolves. */
export function pickSlackEmoji(resolved: SourceEmojiMap, names: readonly string[]): SourceEmojiMap | undefined {
  const own: Record<string, SourceEmoji> = {};
  for (const name of names) {
    const emoji = Object.hasOwn(resolved, name) ? resolved[name] : undefined;
    if (emoji) own[name] = emoji;
  }
  return Object.keys(own).length ? own : undefined;
}

/** One record's map in one step: for a read of a single record. Makes no query when the record has no custom name. */
export function slackRecordEmoji(
  db: Db,
  accountId: string,
  body: string,
  reactions: ReadonlyArray<{ emoji: string }> = [],
): SourceEmojiMap | undefined {
  const names = slackRecordEmojiNames(body, reactions);
  return names.length ? pickSlackEmoji(resolveSlackEmoji(db, accountId, names), names) : undefined;
}

/** The saved image an id names, or null. Access ends when the account's rows are deleted. */
export function slackEmojiImage(db: Db, imageId: string): SlackEmojiFile | null {
  const r = stmt(
    db,
    'SELECT relative_path relativePath,content_type contentType,animated FROM slack_emoji WHERE image_id=? AND relative_path IS NOT NULL AND content_type IS NOT NULL',
  ).get(imageId) as { relativePath: string; contentType: string; animated: number } | undefined;
  return r ? { relativePath: r.relativePath, contentType: r.contentType, animated: r.animated === 1 } : null;
}

/** Every saved file a row names, for boot's sweep of files that no row names. */
export function slackEmojiFiles(db: Db): Set<string> {
  return new Set(
    stmt(db, 'SELECT relative_path FROM slack_emoji WHERE relative_path IS NOT NULL').pluck().all() as string[],
  );
}

/** Delete the account's emoji rows (Disconnect that deletes its data, and account deletion). */
export function deleteSlackEmoji(db: Db, accountId: string): void {
  stmt(db, 'DELETE FROM slack_emoji WHERE account_id=?').run(accountId);
}

/** Whether the account lists this custom name now (a reaction may use it). Another account's names never count. */
export function slackEmojiListed(db: Db, accountId: string, name: string): boolean {
  return !!stmt(db, 'SELECT 1 FROM slack_emoji WHERE account_id=? AND name=? AND listed=1').get(accountId, name);
}

/** The reaction names stored on one Slack message, as Slack reported them (`+1::skin-tone-3`, `shipit`). */
export function slackStoredReactionNames(db: Db, recordId: string): string[] {
  const json = stmt(db, 'SELECT reactions_json FROM slack_messages WHERE record_id=?').pluck().get(recordId) as
    string | undefined;
  if (!json) return [];
  try {
    return (JSON.parse(json) as Array<{ emoji?: unknown }>).flatMap((r) =>
      typeof r.emoji === 'string' ? [r.emoji] : [],
    );
  } catch {
    return [];
  }
}
