/** Types for fixture-core.mjs, the one WhatsApp fixture shared by the stub and the in-process fake. */
import type { Writable } from 'node:stream';
export const SCHEMA_SQL: string;
export const FIXTURE_NUMBERS: { personal: string; work: string };
export const FIXTURE_NEW_RECIPIENT: string;
export const FIXTURE_JIDS: {
  ana: string;
  ben: string;
  carla: string;
  family: string;
  bookClub: string;
  channel: string;
};
export const MIB: number;
/** The direct chat "UAT media" of the media scenario (complete-uat-ws07 D2). */
export const MEDIA_CHAT_JID: string;
/** The shared benign media corpus and its declaration (`acquisition.json`). */
export const MEDIA_CORPUS_ROOT: string;
/** The text of the `source-formatting` scenario's message from Ben (preserve-source-formatting 6.1). */
export const FIXTURE_FORMATTED: string;
export function fixtureNow(env?: NodeJS.ProcessEnv): number;
export function initialMessages(
  nowMs: number,
  number: string,
): Array<{ chat: string; id: string; ts: number; text?: string }>;
export function runWacliFixture(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  io: { stdout: Writable; stderr: Writable },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- better-sqlite3's constructor, injected so the core loads under plain node
  Database: any,
  signal?: AbortSignal,
): Promise<number>;
