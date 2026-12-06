/** Types for fixture-core.mjs, the one Slack fixture shared by the stub and the in-process fake. */
import type { Readable, Writable } from 'node:stream';
export const SCHEMA_SQL: string;
export const FIXTURE_TEAMS: Record<'default' | 'second', { team: string; name: string; domain: string; self: string }>;
export const FIXTURE_USERS: { ana: string; dev: string; priya: string; bot: string; old: string; ext: string };
export const FIXTURE_CONVERSATIONS: {
  dm: string;
  group: string;
  design: string;
  random: string;
  eng: string;
  announcements: string;
};
export const ENG_MESSAGES: number;
export const ENG_TOTAL: number;
export const FIXTURE_LATE_REPLIES: { followed: string; unfollowed: string };
export const FIXTURE_SWEEP_UNSUPPORTED: string;
export const FIXTURE_ARRIVED_DURING_WALK: string;
export const FIXTURE_WS03: {
  channel: string;
  name: string;
  unanswered: string;
  answered: string;
  answer: string;
  irrelevant: string;
  mentioned: string;
  lateMention: string;
};
/** The text of the `source-formatting` scenario's custom emoji DM (add-slack-custom-emoji-images 9.1). */
export const FIXTURE_EMOJI_TEXT: string;
/** The workspace's custom emoji: an image (address and bytes) or an alias of another name. */
export const FIXTURE_EMOJI: Record<'chef-kiss' | 'party-blob', { url: string; base64: string; alias?: undefined }> & {
  'shipit-now': { alias: string; url?: undefined; base64?: undefined };
};
/** The text of the `source-formatting` scenario's DM from Anna (preserve-source-formatting 6.1). */
export const FIXTURE_FORMATTED: string;
export function fixtureNow(env?: NodeJS.ProcessEnv): number;
export function runSlacrawlFixture(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  io: { stdout: Writable; stderr: Writable; stdin?: Readable },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- better-sqlite3's constructor, injected so the core loads under plain node
  Database: any,
  signal?: AbortSignal,
): Promise<number>;
