/**
 * Owned UAT profiles for profile compatibility and storage maintenance
 * (complete-uat-ws10-navigation-recovery task 3.3, design D8; rows F04-b to
 * F04-i). It writes a new profile into a directory the operator names, which
 * must be new or empty and never a default profile:
 *
 *   npx vite-node scripts/uat/owned-profile.ts -- --kind legacy-reclaimable --out <new dir> --mb 300
 *   npm run dev -- -- --user-data-dir=<new dir>
 *
 * Kinds:
 *   newer               schema_migrations 9999: "This profile needs a newer Brief" (F04-b).
 *   legacy-reclaimable  Brief's schema in an auto_vacuum-none file with at least --mb free (F04-c, F04-d).
 *   incremental-free    auto_vacuum incremental with --mb free, more than 32 MB (F04-i).
 *   recent-failure      legacy-reclaimable plus storage-maintenance.json remembering a failure from now (F04-e).
 *
 * --live-mb sets the rows that stay (default 1); a larger value makes the
 * launch rewrite last longer (F04-d). It prints sizes and modes only. Nothing
 * here ships in the app.
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { open } from '../../src/db/index';
import { MB, createLegacyFile, createNewerProfile, fill, inspect } from '../../e2e/helpers/profileBuilders';

export const KINDS = ['newer', 'legacy-reclaimable', 'incremental-free', 'recent-failure'] as const;
export type OwnedProfileKind = (typeof KINDS)[number];

export interface OwnedProfileOptions {
  kind: OwnedProfileKind;
  out: string;
  /** Free space to leave, in MB. */
  mb: number;
  /** Rows that stay, in MB (default 1). */
  liveMb?: number;
  /** The failure time `recent-failure` remembers (default now). */
  now?: number;
}

/** Above this much free space the routine reclaim runs (ROUTINE_MAX_FREE_BYTES, src/db/profileStorage.ts). */
const ROUTINE_FREE_MB = 32;

/** The real path of `path`, resolving through its nearest existing ancestor (so a symlinked parent is seen through). */
function physical(path: string): string {
  let probe = resolve(path);
  const rest: string[] = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    rest.unshift(probe.slice(parent.length).replace(/^[\\/]/, ''));
    probe = parent;
  }
  return join(existsSync(probe) ? realpathSync(probe) : probe, ...rest);
}

function within(root: string, candidate: string): boolean {
  const r = relative(root, candidate);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/** Refuse a default profile (or anything inside one) and a directory that already holds files. */
export function assertOwnedOut(out: string): string {
  const target = physical(out);
  const support = join(homedir(), 'Library', 'Application Support');
  for (const name of ['Brief-Dev', 'Brief']) {
    const root = physical(join(support, name));
    if (within(root, target)) throw new Error(`Refusing ${name}'s default profile path; name a new directory`);
  }
  if (existsSync(target) && readdirSync(target).length > 0) throw new Error('The --out directory must be new or empty');
  return target;
}

/** Build one owned profile and return its facts (sizes and modes only). */
export function buildOwnedProfile(options: OwnedProfileOptions): { kind: OwnedProfileKind; out: string } {
  const { kind, mb } = options;
  const liveMb = options.liveMb ?? 1;
  if (kind === 'incremental-free' && mb <= ROUTINE_FREE_MB)
    throw new Error(`incremental-free needs more than ${ROUTINE_FREE_MB} MB free (--mb)`);
  const out = assertOwnedOut(options.out);
  mkdirSync(out, { recursive: true });
  const path = join(out, 'brief.db');
  switch (kind) {
    case 'newer':
      createNewerProfile(out);
      break;
    case 'legacy-reclaimable':
    case 'recent-failure':
      // An older build's file: open() migrates it but cannot change its mode.
      createLegacyFile(out);
      open(path).close();
      fill(out, liveMb, mb);
      if (kind === 'recent-failure')
        writeFileSync(
          join(out, 'storage-maintenance.json'),
          JSON.stringify({ failedAt: options.now ?? Date.now(), outcome: 'failed' }),
        );
      break;
    case 'incremental-free':
      // A new profile starts incremental (open() on a missing file).
      open(path).close();
      fill(out, liveMb, mb);
      break;
  }
  return { kind, out };
}

export function parseOwnedProfileArgs(argv: string[]): Required<Omit<OwnedProfileOptions, 'now'>> {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const kind = value('--kind');
  if (!kind || !(KINDS as readonly string[]).includes(kind))
    throw new Error(`--kind must be one of ${KINDS.join(', ')}`);
  const out = value('--out');
  if (!out) throw new Error('--out <new directory> is required');
  const mb = Number(value('--mb') ?? '64');
  if (!Number.isInteger(mb) || mb < 1) throw new Error(`Invalid --mb ${value('--mb')}`);
  const liveMb = Number(value('--live-mb') ?? '1');
  if (!Number.isInteger(liveMb) || liveMb < 0) throw new Error(`Invalid --live-mb ${value('--live-mb')}`);
  return { kind: kind as OwnedProfileKind, out, mb, liveMb };
}

// vite-node leaves only its own path in argv; Vitest importing the module for tests never runs it.
const invokedDirectly =
  process.env['VITEST'] === undefined &&
  process.argv.some((arg) => arg.endsWith('vite-node') || arg.endsWith('scripts/uat/owned-profile.ts'));
if (invokedDirectly) {
  const args = parseOwnedProfileArgs(process.argv.slice(2));
  const { out } = buildOwnedProfile(args);
  if (args.kind === 'newer') console.log(`owned profile (newer) written to ${out}`);
  else {
    const facts = inspect(out);
    console.log(
      `owned profile (${args.kind}) written to ${out}: auto_vacuum=${facts.mode} ` +
        `file=${Math.round(facts.fileBytes / MB)}MB free=${Math.round(facts.freeBytes / MB)}MB integrity=${facts.integrity}`,
    );
  }
}
