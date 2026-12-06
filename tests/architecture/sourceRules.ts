/** Static guards for production source. Each rule reports its first matching line. */
import ts from 'typescript';

export interface SourceFile {
  path: string;
  text: string;
}

export interface SourceRule {
  id: string;
  description: string;
  violates(file: SourceFile): string | null;
}

interface AllowlistedPath {
  path: string;
  reason: string;
}

const CODE_CACHE = new WeakMap<SourceFile, string>();

/** Keep line positions while removing comments, so explanatory prose is not treated as executable code. */
function withoutComments(file: SourceFile): string {
  const cached = CODE_CACHE.get(file);
  if (cached !== undefined) return cached;
  const { text } = file;
  const chars = text.split('');
  const source = ts.createSourceFile(
    file.path,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const mask = (range: ts.CommentRange): void => {
    for (let i = range.pos; i < range.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
  };
  const visit = (node: ts.Node): void => {
    for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) mask(range);
    for (const range of ts.getTrailingCommentRanges(text, node.getEnd()) ?? []) mask(range);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const code = chars.join('');
  CODE_CACHE.set(file, code);
  return code;
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function scannedRule(
  id: string,
  description: string,
  applies: (path: string) => boolean,
  pattern: RegExp,
  allowlist: readonly AllowlistedPath[] = [],
): SourceRule {
  return {
    id,
    description,
    violates(file) {
      if (!applies(file.path) || allowlist.some((entry) => entry.path === file.path)) return null;
      const code = withoutComments(file);
      const match = pattern.exec(code);
      return match ? `line ${lineAt(code, match.index)}: ${description}` : null;
    },
  };
}

const anywhere = (): boolean => true;
const renderer = (path: string): boolean => path.startsWith('src/renderer/');
const gmail = (path: string): boolean => path.startsWith('src/connectors/gmail/');
const slackSource = (path: string): boolean => path.startsWith('src/main/sources/slack/');

// The one conversion owner defines and documents the Core Data epoch.
const APPLE_TIME_OWNER = [{ path: 'src/shared/node/time.ts', reason: 'Owns Apple Core Data time conversion.' }];
// The environment module defines the shared dev/build check.
const DEV_BUILD_OWNER = [{ path: 'src/main/env.ts', reason: 'Owns isDevBuild for both dev launch shapes.' }];
// Resource-path choices, not dev detection (CLAUDE.md "Dev bundle, launch and TCC": the
// dev bundle embeds imsg and gog, so its packaged branch still works; a packaged Brief
// ignores the Slack dev switches whatever its environment).
const PACKAGED_RESOURCE_OWNERS = [
  { path: 'src/main/sources/google/group.ts', reason: 'Chooses the packaged gog resource path.' },
  { path: 'src/main/sources/imessage/module.ts', reason: 'Chooses the packaged imsg resource path.' },
  { path: 'src/main/sources/slack/binary.ts', reason: 'Refuses the Slack dev switches in a packaged Brief.' },
];
// The shared phone module owns libphonenumber-js parsing.
const PHONE_OWNER = [{ path: 'src/shared/node/phone.ts', reason: 'Owns toE164 and storedPhone.' }];
// The reader documents the forbidden session database while opening wacli.db only.
const WHATSAPP_STORE_READER = [
  { path: 'src/connectors/whatsapp/store-reader.ts', reason: 'Documents the excluded session.db beside wacli.db.' },
];
// The profile storage module owns reclaim facts and operations.
const PROFILE_STORAGE_OWNER = [
  { path: 'src/db/profileStorage.ts', reason: 'Owns profile size facts, compaction and incremental reclaim.' },
];
// open() sets the reclaim mode on a new profile before its first write (CLAUDE.md
// "Profile and migrations"); the mode is a property of the file, so it is set where
// the file is created.
const PROFILE_OPEN_OWNER = [
  { path: 'src/db/index.ts', reason: 'Sets auto_vacuum on a fresh profile before its first write.' },
];

export const SOURCE_RULES: readonly SourceRule[] = [
  scannedRule(
    'no-dangerous-html',
    'renderer must not use dangerouslySetInnerHTML',
    renderer,
    /\bdangerouslySetInnerHTML\b/,
  ),
  scannedRule(
    'apple-time-owner',
    'Apple Core Data epoch literal belongs to shared/node/time.ts',
    anywhere,
    /\b978307200000\b/,
    APPLE_TIME_OWNER,
  ),
  scannedRule(
    'no-node-readline',
    'helper framing must not import node:readline',
    anywhere,
    /\b(?:from\s*|import\s*\(|require\s*\(|import\s*)['"]node:readline(?:\/promises)?['"]/,
  ),
  scannedRule(
    'dev-check-owner',
    'app.isPackaged as a dev check belongs to main/env.ts (resource-path owners excepted)',
    anywhere,
    /\bapp\s*\.\s*isPackaged\b/,
    [...DEV_BUILD_OWNER, ...PACKAGED_RESOURCE_OWNERS],
  ),
  scannedRule(
    'phone-normalizer-owner',
    'libphonenumber-js import belongs to shared/node/phone.ts',
    anywhere,
    /\b(?:from\s*|import\s*\(|require\s*\(|import\s*)['"]libphonenumber-js(?:\/[^'"]*)?['"]/,
    PHONE_OWNER,
  ),
  scannedRule(
    'no-whatsapp-session-db',
    'production must not name the WhatsApp session database',
    anywhere,
    /\bsession\.db\b/,
    WHATSAPP_STORE_READER,
  ),
  scannedRule(
    'stored-markdown-no-link-trim',
    'stored markdown must not import linkTrim',
    (path) => path === 'src/shared/node/markdown.ts',
    /\b(?:from\s*|import\s*\(|require\s*\(|import\s*)['"][^'"]*linkTrim(?:\.[cm]?[jt]s)?['"]/,
  ),
  scannedRule(
    'gmail-no-gog-token-write',
    'Gmail must not ask gog to add auth or write its token store',
    gmail,
    /\b(?:gog\s+)?auth\s+(?:add|(?:token|tokens|credentials?)\s+(?:add|set|write|store|import))\b|['"]auth['"]\s*,\s*['"](?:add|token|tokens|credentials?)['"]|\bauth\.(?:add|(?:token|tokens|credentials?)\.(?:add|set|write|store|import))\b/i,
  ),
  scannedRule(
    'profile-reclaim-owner',
    'SQLite reclaim commands belong to db/profileStorage.ts',
    anywhere,
    /\b(?:VACUUM|auto_vacuum|incremental_vacuum|freelist_count)\b/i,
    [...PROFILE_STORAGE_OWNER, ...PROFILE_OPEN_OWNER],
  ),
  scannedRule(
    'no-incremental-google-scopes',
    'Google OAuth must not use include_granted_scopes',
    anywhere,
    /\binclude_granted_scopes\b/,
  ),
  scannedRule('slack-memory-session', 'Slack sign-in must not use a persist: partition', slackSource, /persist:/),
  {
    id: 'worker-unhandled-rejection',
    description: 'every main worker entry must install an unhandledRejection handler',
    violates(file) {
      if (!/^src\/main\/workers\/[^/]+-worker\.ts$/.test(file.path)) return null;
      if (/process\s*\.\s*on\s*\(\s*['"]unhandledRejection['"]/.test(withoutComments(file))) return null;
      return `line 1: every main worker entry must install an unhandledRejection handler`;
    },
  },
];
