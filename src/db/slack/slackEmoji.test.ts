import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { party, slackHarness, slackMessage, slackTs } from '../testing/slack';
import {
  SLACK_EMOJI_MAX_ATTEMPTS,
  SLACK_EMOJI_RETRY_MS,
  deleteSlackEmoji,
  markSlackEmojiFailed,
  markSlackEmojiHeld,
  pendingSlackEmoji,
  reconcileSlackEmoji,
  resolveSlackEmoji,
  slackEmojiFiles,
  slackEmojiImage,
  slackEmojiList,
  usedSlackEmojiNames,
} from './slackEmoji';

const NOW = Date.UTC(2026, 10, 18);
const img = (name: string, version = 1) => ({
  name,
  url: `https://emoji.slack-edge.com/T0FIXTURE/${name}/${version}.png`,
  alias_for: null,
});
const alias = (name: string, target: string) => ({ name, url: null, alias_for: target });
const file = (name: string, animated = false) => ({
  relativePath: `acct/${name}.png`,
  contentType: 'image/png',
  animated,
});
const row = (db: Db, account: string, name: string) =>
  db.prepare('SELECT * FROM slack_emoji WHERE account_id=? AND name=?').get(account, name) as
    Record<string, unknown> | undefined;

function setup() {
  const h = slackHarness();
  return { db: h.db, account: h.account, h };
}

describe('reconcileSlackEmoji', () => {
  it('adds a new image as pending and a new alias with no download', () => {
    const { db, account } = setup();
    expect(reconcileSlackEmoji(db, account, [img('a'), alias('b', 'a')], NOW)).toEqual({
      added: 2,
      changed: 0,
      unlisted: 0,
    });
    expect(row(db, account, 'a')).toMatchObject({ state: 'pending', listed: 1, attempts: 0, image_id: null });
    expect(row(db, account, 'b')).toMatchObject({ alias_for: 'a', url: null, listed: 1 });
    expect(pendingSlackEmoji(db, account, new Set(), NOW, 10)).toEqual(['a']);
  });

  it('a changed address is pending again with a fresh count, and keeps the old image until the new one is saved', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('logo')], NOW);
    markSlackEmojiFailed(db, account, 'logo', 'http-error', NOW);
    markSlackEmojiHeld(db, account, 'logo', file('logo'), NOW);
    const before = row(db, account, 'logo');
    expect(reconcileSlackEmoji(db, account, [img('logo', 2)], NOW + 1)).toEqual({ added: 0, changed: 1, unlisted: 0 });
    expect(row(db, account, 'logo')).toMatchObject({
      state: 'pending',
      attempts: 0,
      url: img('logo', 2).url,
      image_id: before?.image_id,
      relative_path: 'acct/logo.png',
      content_type: 'image/png',
    });
    const id = String(before?.image_id);
    expect(resolveSlackEmoji(db, account, ['logo'])).toEqual({ logo: { image: id, animated: false } });
    expect(slackEmojiImage(db, id)).toEqual(file('logo'));
  });

  it('a name Slack stops listing keeps its row and image, and comes back when listed again', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('old'), img('kept')], NOW);
    markSlackEmojiHeld(db, account, 'old', file('old'), NOW);
    expect(reconcileSlackEmoji(db, account, [img('kept')], NOW + 1)).toEqual({ added: 0, changed: 0, unlisted: 1 });
    expect(row(db, account, 'old')).toMatchObject({ listed: 0, state: 'held', relative_path: 'acct/old.png' });
    expect(Object.keys(resolveSlackEmoji(db, account, ['old']))).toEqual(['old']);
    reconcileSlackEmoji(db, account, [img('old'), img('kept')], NOW + 2);
    expect(row(db, account, 'old')).toMatchObject({ listed: 1, state: 'held' });
  });

  it('an unlisted name that has no image is not in the download queue', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('gone')], NOW);
    reconcileSlackEmoji(db, account, [], NOW + 1);
    expect(pendingSlackEmoji(db, account, new Set(), NOW + 2, 10)).toEqual([]);
  });

  it('takes the new kind when a name changes between image and alias', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('x'), alias('y', 'x')], NOW);
    markSlackEmojiHeld(db, account, 'x', file('x'), NOW);
    reconcileSlackEmoji(db, account, [alias('x', 'y2'), img('y')], NOW + 1);
    expect(row(db, account, 'x')).toMatchObject({
      alias_for: 'y2',
      url: null,
      relative_path: null,
      image_id: null,
      content_type: null,
    });
    expect(row(db, account, 'y')).toMatchObject({ alias_for: null, url: img('y').url, state: 'pending' });
  });

  it('keeps a name with a long-vowel mark or a combining vowel sign', () => {
    const { db, account } = setup();
    expect(reconcileSlackEmoji(db, account, [img('サンキュー'), img('ขอบคุณ')], NOW).added).toBe(2);
    markSlackEmojiHeld(db, account, 'サンキュー', file('thanks'), NOW);
    expect(Object.keys(resolveSlackEmoji(db, account, ['サンキュー']))).toEqual(['サンキュー']);
  });

  it('ignores a name that cannot be a code', () => {
    const { db, account } = setup();
    expect(reconcileSlackEmoji(db, account, [img('Has Space'), img('ok-name')], NOW).added).toBe(1);
  });

  // Review Focus 2: a large workspace, and the next day's identical list.
  it('reconciles 20,000 names in one transaction, and an identical list writes no row', () => {
    const { db, account } = setup();
    const listed = Array.from({ length: 20_000 }, (_, i) => (i % 50 === 0 ? alias(`n${i}`, 'n1') : img(`n${i}`)));
    expect(reconcileSlackEmoji(db, account, listed, NOW).added).toBe(20_000);
    const before = db.prepare('SELECT total_changes() n').get();
    expect(reconcileSlackEmoji(db, account, listed, NOW + 86_400_000)).toEqual({ added: 0, changed: 0, unlisted: 0 });
    expect(db.prepare('SELECT total_changes() n').get()).toEqual(before);
  });
});

describe('the download queue', () => {
  it('returns used names first, then the rest by name, up to the limit', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('zeta'), img('alpha'), img('mid'), img('beta')], NOW);
    expect(pendingSlackEmoji(db, account, new Set(['zeta', 'mid']), NOW, 3)).toEqual(['mid', 'zeta', 'alpha']);
  });

  it('retries a failed image after an hour, at most 5 times for one address', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('a')], NOW);
    markSlackEmojiFailed(db, account, 'a', 'http-error', NOW);
    expect(row(db, account, 'a')).toMatchObject({ state: 'failed', failure: 'http-error', attempts: 1 });
    expect(pendingSlackEmoji(db, account, new Set(), NOW + SLACK_EMOJI_RETRY_MS - 1, 10)).toEqual([]);
    expect(pendingSlackEmoji(db, account, new Set(), NOW + SLACK_EMOJI_RETRY_MS, 10)).toEqual(['a']);
    for (let i = 1; i < SLACK_EMOJI_MAX_ATTEMPTS; i++) markSlackEmojiFailed(db, account, 'a', 'http-error', NOW);
    expect(row(db, account, 'a')).toMatchObject({ attempts: 5 });
    expect(pendingSlackEmoji(db, account, new Set(), NOW + 10 * SLACK_EMOJI_RETRY_MS, 10)).toEqual([]);
  });

  it('markSlackEmojiHeld creates a 32-hex image id one time and keeps it', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('a')], NOW);
    markSlackEmojiHeld(db, account, 'a', file('a', true), NOW);
    const first = row(db, account, 'a');
    expect(first).toMatchObject({ state: 'held', animated: 1, failure: null });
    expect(String(first?.image_id)).toMatch(/^[0-9a-f]{32}$/);
    markSlackEmojiHeld(db, account, 'a', { ...file('a'), relativePath: 'acct/a2.png' }, NOW + 1);
    expect(row(db, account, 'a')).toMatchObject({
      image_id: first?.image_id,
      relative_path: 'acct/a2.png',
      animated: 0,
    });
    expect(slackEmojiFiles(db)).toEqual(new Set(['acct/a2.png']));
  });

  it('usedSlackEmojiNames returns the custom codes of stored bodies and the reaction names', () => {
    const { db, account, h } = setup();
    const ana = party('U1ANA', 'Ana');
    const reacted = slackMessage({ conversation: 'C1', ts: slackTs(1_700_000_200), from: ana, body: 'plain' });
    if (reacted.type !== 'message') throw new Error('fixture');
    reacted.reactions = [
      { emoji: 'party-blob', count: 2, self: false, users: [] },
      { emoji: 'tada', count: 1, self: false, users: [] },
    ];
    h.send([
      slackMessage({
        conversation: 'C1',
        ts: slackTs(1_700_000_100),
        from: ana,
        body: 'Nice :chef-kiss: :+1: :ありがとう:',
      }),
      reacted,
    ]);
    expect([...usedSlackEmojiNames(db, account)].sort()).toEqual(['chef-kiss', 'party-blob', 'ありがとう']);
  });
});

describe('resolveSlackEmoji', () => {
  function held(db: Db, account: string, name: string, animated = false): string {
    markSlackEmojiHeld(db, account, name, file(name, animated), NOW);
    return String(row(db, account, name)?.image_id);
  }

  it('gives an image for a saved name and leaves out a name with no image', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('ok'), img('waiting'), img('broken'), img('ありがとう')], NOW);
    const ok = held(db, account, 'ok', true),
      jp = held(db, account, 'ありがとう');
    markSlackEmojiFailed(db, account, 'broken', 'not-an-image', NOW);
    expect(resolveSlackEmoji(db, account, ['ok', 'waiting', 'broken', 'unknown', 'ありがとう', 'ok'])).toEqual({
      ok: { image: ok, animated: true },
      ありがとう: { image: jp, animated: false },
    });
  });

  it('follows an alias for 3 steps and no further, and stops at a loop', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(
      db,
      account,
      [
        img('base'),
        alias('a1', 'base'),
        alias('a2', 'a1'),
        alias('a3', 'a2'),
        alias('a4', 'a3'),
        alias('l1', 'l2'),
        alias('l2', 'l1'),
      ],
      NOW,
    );
    const base = held(db, account, 'base');
    const image = { image: base, animated: false };
    expect(resolveSlackEmoji(db, account, ['a1', 'a2', 'a3', 'a4', 'l1'])).toEqual({ a1: image, a2: image, a3: image });
  });

  it('gives the character for an alias of a standard emoji', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [alias('shipit-now', 'rocket')], NOW);
    expect(resolveSlackEmoji(db, account, ['shipit-now'])).toEqual({ 'shipit-now': { char: '🚀' } });
  });

  it("never gives another account's emoji", () => {
    const db = open(':memory:');
    const one = slackHarness([], db),
      two = slackHarness([], db, { team: 'T0SECOND', self: 'U0ME2' });
    reconcileSlackEmoji(db, one.account, [img('ship')], NOW);
    reconcileSlackEmoji(db, two.account, [img('ship')], NOW);
    const first = held(db, one.account, 'ship');
    expect(resolveSlackEmoji(db, two.account, ['ship'])).toEqual({});
    const second = held(db, two.account, 'ship');
    expect(second).not.toBe(first);
    expect(resolveSlackEmoji(db, two.account, ['ship'])).toEqual({ ship: { image: second, animated: false } });
  });

  it('resolves 1,000 distinct names in one call', () => {
    const { db, account } = setup();
    const names = Array.from({ length: 1000 }, (_, i) => `n${i}`);
    reconcileSlackEmoji(
      db,
      account,
      names.map((n) => img(n)),
      NOW,
    );
    for (const n of names) markSlackEmojiHeld(db, account, n, file(n), NOW);
    expect(Object.keys(resolveSlackEmoji(db, account, names))).toHaveLength(1000);
  });

  it('deleteSlackEmoji removes the rows of one account and ends access to its images', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('a')], NOW);
    const id = held(db, account, 'a');
    deleteSlackEmoji(db, account);
    expect(slackEmojiImage(db, id)).toBeNull();
    expect(slackEmojiImage(db, 'not-an-id')).toBeNull();
    expect(resolveSlackEmoji(db, account, ['a'])).toEqual({});
  });
});

describe('slackEmojiList', () => {
  it('returns only the listed emoji of the account that is asked for, by name', () => {
    const db = open(':memory:');
    const one = slackHarness([], db),
      two = slackHarness([], db, { team: 'T0SECOND', self: 'U0ME2' });
    reconcileSlackEmoji(db, one.account, [img('shipit'), img('alpha')], NOW);
    reconcileSlackEmoji(db, two.account, [img('bravo')], NOW);
    reconcileSlackEmoji(db, one.account, [img('shipit')], NOW + 1);
    expect(slackEmojiList(db, one.account).map((e) => e.name)).toEqual(['shipit']);
    expect(slackEmojiList(db, two.account).map((e) => e.name)).toEqual(['bravo']);
  });

  it('gives the saved image id, and null for a row with no saved image', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('held'), img('waiting')], NOW);
    markSlackEmojiHeld(db, account, 'held', file('held', true), NOW);
    const imageId = row(db, account, 'held')?.image_id;
    expect(imageId).toMatch(/^[0-9a-f]{32}$/);
    expect(slackEmojiList(db, account)).toEqual([
      { name: 'held', image: imageId, animated: true, aliasChar: null },
      { name: 'waiting', image: null, animated: false, aliasChar: null },
    ]);
  });

  it('shows what an alias points to: the character of a standard emoji or the image of a custom one', () => {
    const { db, account } = setup();
    reconcileSlackEmoji(db, account, [img('logo'), alias('yay', 'tada'), alias('brand', 'logo')], NOW);
    markSlackEmojiHeld(db, account, 'logo', file('logo'), NOW);
    const imageId = row(db, account, 'logo')?.image_id;
    expect(slackEmojiList(db, account)).toEqual([
      { name: 'brand', image: imageId, animated: false, aliasChar: null },
      { name: 'logo', image: imageId, animated: false, aliasChar: null },
      { name: 'yay', image: null, animated: false, aliasChar: '🎉' },
    ]);
  });
});
