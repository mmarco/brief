import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mainCheckoutOf, resolveDotenvFile } from './dotenv.js';

let root: string;
let main: string;
let worktree: string;

/**
 * The layout `git worktree add` produces: the main checkout owns `.git/`,
 * the worktree's `.git` is a file pointing at `.git/worktrees/<name>`, and
 * that directory's `commondir` points back at the shared `.git`.
 */
function linkWorktree(gitdirLine: string): void {
  mkdirSync(join(main, '.git', 'worktrees', 'wt'), { recursive: true });
  writeFileSync(join(main, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, '.git'), `gitdir: ${gitdirLine}\n`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-dotenv-'));
  main = join(root, 'main');
  worktree = join(root, 'wt');
  linkWorktree(join(main, '.git', 'worktrees', 'wt'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveDotenvFile', () => {
  it("falls back to the main checkout's .env when the worktree has none", () => {
    writeFileSync(join(main, '.env'), 'BRIEF_GMAIL_OAUTH_CLIENT_ID=x\n');
    expect(resolveDotenvFile(worktree)).toEqual({ path: join(main, '.env'), from: 'main-checkout' });
  });

  it("uses the worktree's own .env and never the main checkout's alongside it", () => {
    // The no-merge rule: a worktree .env without ANTHROPIC_API_KEY must not
    // pick one up from the main checkout and leave Tier 0.
    writeFileSync(join(main, '.env'), 'ANTHROPIC_API_KEY=main\n');
    writeFileSync(join(worktree, '.env'), 'BRIEF_LLM_TIER=0\n');
    expect(resolveDotenvFile(worktree)).toEqual({ path: join(worktree, '.env'), from: 'checkout' });
  });

  it('follows a relative gitdir (git worktree add --relative-paths)', () => {
    writeFileSync(join(worktree, '.git'), 'gitdir: ../main/.git/worktrees/wt\n');
    writeFileSync(join(main, '.env'), 'X=1\n');
    expect(resolveDotenvFile(worktree)?.path).toBe(join(main, '.env'));
  });

  it('returns null when neither checkout has a .env', () => {
    expect(resolveDotenvFile(worktree)).toBeNull();
  });

  it('the main checkout itself has no fallback', () => {
    expect(mainCheckoutOf(main)).toBeNull();
    expect(resolveDotenvFile(main)).toBeNull();
    writeFileSync(join(main, '.env'), 'X=1\n');
    expect(resolveDotenvFile(main)).toEqual({ path: join(main, '.env'), from: 'checkout' });
  });

  it('a directory that is not a git checkout at all (a packaged app) has no fallback', () => {
    const plain = join(root, 'Resources');
    mkdirSync(plain);
    expect(resolveDotenvFile(plain)).toBeNull();
  });
});

describe('mainCheckoutOf', () => {
  it('resolves a linked worktree to the main checkout', () => {
    expect(mainCheckoutOf(worktree)).toBe(main);
  });

  it('ignores a submodule, whose gitdir has no commondir', () => {
    const sub = join(root, 'sub');
    mkdirSync(join(main, '.git', 'modules', 'sub'), { recursive: true });
    mkdirSync(sub);
    writeFileSync(join(sub, '.git'), `gitdir: ${join(main, '.git', 'modules', 'sub')}\n`);
    expect(mainCheckoutOf(sub)).toBeNull();
  });

  it('ignores a worktree of a bare repository', () => {
    const bare = join(root, 'repo.git');
    mkdirSync(join(bare, 'worktrees', 'b'), { recursive: true });
    writeFileSync(join(bare, 'worktrees', 'b', 'commondir'), '../..\n');
    const wt = join(root, 'bare-wt');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(bare, 'worktrees', 'b')}\n`);
    expect(mainCheckoutOf(wt)).toBeNull();
  });

  it('ignores a malformed .git file', () => {
    writeFileSync(join(worktree, '.git'), 'not a gitdir pointer\n');
    expect(mainCheckoutOf(worktree)).toBeNull();
  });
});
