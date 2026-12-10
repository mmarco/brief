/**
 * Task 15.1 split src/main/index.ts into modules that only make sense bundled
 * into the main entry (out/main/index.js): devBoot.ts must evaluate before any
 * other module of that bundle so --brief-env and .env reach process.env first,
 * and the modules that resolve paths from import.meta (preload, renderer, the
 * backfill worker, the .env root) break if a worker's import pulls them into a
 * shared chunk one directory deeper. Both rules are comments in the code; this
 * pins them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MAIN_ONLY = ['devBoot', 'window', 'sourceBackfill', 'sourceControl', 'ipc/compose'];

function sources(dir: string, into: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, into);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) into.push(path);
  }
  return into;
}

describe('the main entry', () => {
  it('imports devBoot.ts first', () => {
    const index = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8');
    const imports = [...index.matchAll(/^import\s[^;]*?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(imports[0]).toBe('./devBoot.js');
  });

  it('is the only importer of the modules bundled into it', () => {
    const importers = sources(join(ROOT, 'src')).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      const rel = relative(ROOT, file).replaceAll('\\', '/');
      return MAIN_ONLY.filter((mod) =>
        new RegExp(`from\\s+['"][^'"]*/${mod}(\\.js)?['"]|import\\s+['"][^'"]*/${mod}(\\.js)?['"]`).test(text),
      ).map((mod) => `${rel} -> ${mod}`);
    });
    const allowed = new Set([
      'src/main/index.ts -> devBoot',
      'src/main/index.ts -> window',
      'src/main/runtime.ts -> sourceBackfill',
      'src/main/runtime.ts -> sourceControl',
      'src/main/runtime.ts -> ipc/compose',
    ]);
    expect(importers.filter((edge) => !allowed.has(edge))).toEqual([]);
    expect(importers.length).toBeGreaterThanOrEqual(MAIN_ONLY.length);
  });

  it('keeps mutable state in the composed runtime and imports only the db open entry', () => {
    const source = ts.createSourceFile(
      'index.ts',
      readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const mutable = source.statements
      .filter(ts.isVariableStatement)
      .flatMap((statement) =>
        statement.declarationList.flags & ts.NodeFlags.Let || statement.declarationList.flags & ts.NodeFlags.Const
          ? []
          : statement.declarationList.declarations.map((declaration) => declaration.name.getText(source)),
      );
    expect(mutable).toEqual([]);
    const dbImports = source.statements
      .filter(ts.isImportDeclaration)
      .map((statement) => statement.moduleSpecifier)
      .filter(ts.isStringLiteral)
      .map((specifier) => specifier.text)
      .filter((specifier) => specifier.startsWith('../db/'));
    expect(dbImports).toEqual(['../db/index.js']);
  });

  it('documents every runtime service on the composed return value', () => {
    const source = ts.createSourceFile(
      'runtime.ts',
      readFileSync(join(ROOT, 'src/main/runtime.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const compose = source.statements.find(
      (statement): statement is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === 'composeMain',
    );
    const returned = compose?.body?.statements.find(ts.isReturnStatement)?.expression;
    expect(returned && ts.isObjectLiteralExpression(returned)).toBe(true);
    if (!returned || !ts.isObjectLiteralExpression(returned)) return;
    const members = returned.properties.map((property) => property.name?.getText(source));
    expect(members).toEqual(
      expect.arrayContaining([
        'db',
        'setDb',
        'profile',
        'reader',
        'retrieval',
        'sources',
        'scheduler',
        'backfill',
        'storage',
        'media',
        'embeddings',
        'projection',
        'priorities',
        'lifecycle',
        'setBootBanner',
        'registerIpc',
      ]),
    );
  });

  // Value: protects=a star write interrupted by quit or a crash shows Not synced before the window can read or retry it,
  // and boot sends nothing (message-stars "Quit mid-write"); fails_when=composeMain registers IPC before the repair or
  // the repair moves elsewhere; why_new=complete-uat-ws03-chat-threads-stars 3.4; seam=the registerIpc source text
  it('repairs interrupted star writes before registering IPC, and registers the Gmail and Outlook star writers only', () => {
    const runtime = readFileSync(join(ROOT, 'src/main/runtime.ts'), 'utf8');
    const body = runtime.slice(
      runtime.indexOf('function registerIpc('),
      runtime.indexOf('function createProfileState('),
    );
    const repair = body.indexOf('repairInterruptedStars(db');
    expect(repair).toBeGreaterThan(0);
    expect(repair).toBeLessThan(body.indexOf('register('));
    expect(runtime).toMatch(
      /new MessageStarSync\(\{\s*db: dbAccess,\s*writers: \{ gmail: gmailStarWriter\(gmailStars\), 'outlook-mail': outlookStarWriter\(outlookStars\) \},/,
    );
    expect(runtime).toMatch(
      /granted: \(accountId, source\) =>\s*\(source === 'gmail' && gmailStarSyncGranted\(gmailStars, accountId\)\) \|\|\s*\(source === 'outlook-mail' && outlookStarSyncGranted\(outlookStars, accountId\)\)/,
    );
  });

  // Value: protects=a star write in flight for an account whose Disconnect (Delete or Keep) starts is aborted, so its
  // provider request is cancelled and it ends Not synced with no success claimed (message-stars "Account removal");
  // fails_when=nothing in main calls MessageStarSync.abortAccount when an email account is quiesced, or the boot repair
  // can fail boot; why_new=WS-03 review findings 1 and 6; seam=the composeMain source text
  it("aborts an account's star writes when its Disconnect quiesces it, and never fails boot on the star repair", () => {
    const runtime = readFileSync(join(ROOT, 'src/main/runtime.ts'), 'utf8');
    expect(runtime).toMatch(
      /quiesceEmailAccount: \(accountId\) => \{\s*messageStarSync\.abortAccount\(accountId\);\s*return emailCompose\.quiesceAccount\(accountId\);/,
    );
    const body = runtime.slice(
      runtime.indexOf('function registerIpc('),
      runtime.indexOf('function createProfileState('),
    );
    const guarded = body.slice(body.indexOf('try {'), body.indexOf('register('));
    expect(guarded).toContain('repairInterruptedStars(db');
    expect(guarded).toMatch(/catch \{\s*console\.warn\('\[stars\] interrupted star repair failed'\);/);
  });

  it('compacts before starting other database clients in bootstrap', () => {
    const index = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8');
    const bootstrap = index.slice(
      index.indexOf('async function bootstrap()'),
      index.indexOf('async function startBackfillAfterWindow()'),
    );
    const steps = [
      'await compactAtBoot(',
      'runtime.reader.create()',
      'await runtime.embeddings.boot()',
      'runtime.retrieval.create()',
      'runtime.projection.start()',
    ];
    const positions = steps.map((step) => bootstrap.indexOf(step));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("stops the search model's runtime on quit and waits for it before the database closes (D4)", () => {
    const index = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8');
    const quit = index.slice(index.indexOf('function beginQuit()'));
    expect(quit).toContain('embeddingRuntimeStopped = runtime.embeddings.stop()');
    const dispose = quit.slice(quit.indexOf('dispose: ['), quit.indexOf('close: () =>'));
    expect(dispose).toContain('() => embeddingRuntimeStopped');
  });

  // Value: protects=the one priority matcher is started after the reader exists, hears every committed source change
  // and every LLM API key or switch change, and is stopped before the database closes (add-inbox-priorities D2, D3,
  // "Quit during a run"); fails_when=a hook point drops it; why_new=task 4.4; seam=the main sources' text
  it('starts, notifies and stops the priority matcher (add-inbox-priorities D3)', () => {
    const index = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8');
    const bootstrap = index.slice(
      index.indexOf('async function bootstrap()'),
      index.indexOf('async function startBackfillAfterWindow()'),
    );
    expect(bootstrap.indexOf('void runtime.priorities.start()')).toBeGreaterThan(
      bootstrap.indexOf('runtime.reader.create()'),
    );
    const quit = index.slice(index.indexOf('function beginQuit()'));
    expect(quit).toContain('prioritiesStopped = runtime.priorities.stop()');
    const dispose = quit.slice(quit.indexOf('dispose: ['), quit.indexOf('close: () =>'));
    expect(dispose).toContain('() => prioritiesStopped');

    const runtime = readFileSync(join(ROOT, 'src/main/runtime.ts'), 'utf8');
    const backfill = runtime.slice(runtime.indexOf('createSourceBackfill({'));
    expect(backfill.slice(0, backfill.indexOf('});'))).toContain('priorityMatching.matcher.notifyChange()');
    expect(runtime).toMatch(/priorities: priorityMatching,\s*announceInbox/);

    const compose = readFileSync(join(ROOT, 'src/main/ipc/compose.ts'), 'utf8');
    expect(compose).toMatch(
      /onPrioritySettingsChanged: \(\) => \{\s*void deps\.priorities\.settingsChanged\(\);\s*deps\.announceInbox\('priority-summary-route'\)/,
    );
  });
});
