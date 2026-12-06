/**
 * Dependency-direction guard (refactor-reliability-foundation, design.md Decision 4).
 *
 * ALLOWED lists every import edge that breaks a rule today, with the task in
 * openspec/changes/archive/2026-09-23-refactor-reliability-foundation/tasks.md that removes it.
 * A new violation fails this test; so does an entry whose edge no longer
 * exists, so the task that removes an edge also deletes its line. The list is
 * empty when Phase 2 completes.
 */
import { describe, expect, it } from 'vitest';
import { productionExternalImports, productionImportEdges } from './architecture/importGraph';
import {
  describeCycle,
  edgeKey,
  IMPORT_CYCLE_ALLOWLIST,
  importCycles,
  RULES,
  SQL_OUTSIDE_DB_ALLOWLIST,
  sqlCallsInSource,
  sqlOutsideDbViolations,
} from './architecture/rules';

describe('no-sql-outside-db', () => {
  const violations = sqlOutsideDbViolations();
  const allowed = new Map(SQL_OUTSIDE_DB_ALLOWLIST);
  it('keeps production SQL in src/db noun modules or the exact temporary allowlist', () => {
    expect(
      [...violations].filter(([file]) => !allowed.has(file)).map(([file, lines]) => `${file}:${lines.join(',')}`),
    ).toEqual([]);
  });
  it('keeps no stale or unexplained allowlist entry', () => {
    // Two kinds of entry: a connector reading another application's store (a
    // documented exception, see the rule's comment) or a TEMPORARY one naming
    // its task. Either must still hold SQL, or it is stale.
    const explained = (reason: string): boolean =>
      reason.startsWith("Connector reader of another application's store") || reason.startsWith('TEMPORARY (S6 10.2):');
    expect([...allowed].filter(([file, reason]) => !violations.has(file) || !explained(reason))).toEqual([]);
  });
  it('allows no connector exception outside src/connectors', () => {
    expect(
      [...allowed].filter(
        ([file, reason]) => reason.startsWith('Connector reader') && !file.startsWith('src/connectors/'),
      ),
    ).toEqual([]);
  });
  it('finds SQL calls but ignores unrelated prepare and regex exec calls', () => {
    expect(
      sqlCallsInSource(
        "db.prepare('SELECT 1'); stmt(db, 'SELECT 2'); db.exec('CREATE TABLE x(a)'); db.pragma('foreign_keys=ON'); db.prepare<[string]>('SELECT 3');",
      ),
    ).toEqual([1, 1, 1, 1, 1]);
    expect(sqlCallsInSource('preview.prepare(owner); /a/.exec(value); pipeline.prepare(job);')).toEqual([]);
  });
});

const ALLOWED: ReadonlyArray<readonly [edge: string, task: string]> = [];

describe('architecture', () => {
  const edges = productionImportEdges();
  const violations = new Map<string, string[]>();
  for (const edge of edges)
    for (const rule of RULES)
      if (rule.violates(edge)) {
        violations.set(edgeKey(edge), [...(violations.get(edgeKey(edge)) ?? []), rule.id]);
      }
  const allowed = new Map(ALLOWED);

  it('adds no new layering violation', () => {
    const fresh = [...violations]
      .filter(([edge]) => !allowed.has(edge))
      .map(([edge, rules]) => `${rules.join(',')}: ${edge}`);
    expect(fresh).toEqual([]);
  });

  it('keeps no stale allowlist entry', () => {
    expect(ALLOWED.map(([edge]) => edge).filter((edge) => !violations.has(edge))).toEqual([]);
  });

  it('names a removing task for every allowlisted edge', () => {
    for (const [edge, task] of ALLOWED) expect(task, edge).toMatch(/^(6|7|8|10|11|12|13)\.\d+$/);
    expect(new Set(ALLOWED.map(([edge]) => edge)).size).toBe(ALLOWED.length);
  });

  it('src/shared/web modules pull in no Node built-in or Node-only package, transitively (phase-0 re-review F3)', () => {
    const nodeOnly =
      /^(node:|electron$|better-sqlite3$|turndown$|libphonenumber-js|(fs|path|os|crypto|child_process|url|util|stream|net|http|https|zlib|worker_threads)(\/|$))/;
    const web = [...new Set(edges.flatMap((e) => [e.from, e.to]).filter((f) => f.startsWith('src/shared/web/')))];
    const reachable = new Set<string>(web);
    const queue = [...web];
    while (queue.length) {
      const file = queue.shift()!;
      for (const edge of edges)
        if (edge.from === file && !edge.typeOnly && !reachable.has(edge.to)) {
          reachable.add(edge.to);
          queue.push(edge.to);
        }
    }
    const bad = productionExternalImports()
      .filter((i) => reachable.has(i.from) && !i.typeOnly && nodeOnly.test(i.spec))
      .map((i) => `${i.from} -> ${i.spec}`);
    expect(bad).toEqual([]);
  });

  it('finds imports at all (the graph is not silently empty)', () => {
    expect(edges.length).toBeGreaterThan(1000);
  });
});

describe('no-import-cycles (refactoring-roadmap-2026-10 D10; S6 empties the allowlist)', () => {
  const edges = productionImportEdges();
  const allowed = new Set(IMPORT_CYCLE_ALLOWLIST.map(([edge]) => edge));

  it('lets no module reach itself through its imports', () => {
    const rest = edges.filter((e) => !allowed.has(edgeKey(e)));
    expect(importCycles(rest).map((component) => `no-import-cycles: ${describeCycle(component, rest)}`)).toEqual([]);
  });

  it('keeps no allowlisted edge that no longer closes a cycle', () => {
    const inCycle = new Map<string, number>();
    importCycles(edges).forEach((component, n) => {
      for (const file of component) inCycle.set(file, n);
    });
    const closes = new Set(
      edges.filter((e) => inCycle.has(e.from) && inCycle.get(e.from) === inCycle.get(e.to)).map(edgeKey),
    );
    expect([...allowed].filter((edge) => !closes.has(edge))).toEqual([]);
    expect(allowed.size).toBe(IMPORT_CYCLE_ALLOWLIST.length);
  });

  it('finds and names a cycle, type-only edges included', () => {
    const edge = (from: string, to: string, typeOnly = false) => ({ from, to, typeOnly });
    const graph = [
      edge('a.ts', 'b.ts'),
      edge('b.ts', 'c.ts', true),
      edge('c.ts', 'a.ts'),
      edge('c.ts', 'd.ts'),
      edge('e.ts', 'e.ts'),
    ];
    const cycles = importCycles(graph);
    expect(cycles).toEqual([['a.ts', 'b.ts', 'c.ts'], ['e.ts']]);
    expect(describeCycle(cycles[0]!, graph)).toBe('a.ts -> b.ts -> c.ts -> a.ts');
    expect(describeCycle(cycles[1]!, graph)).toBe('e.ts -> e.ts');
    expect(importCycles([edge('a.ts', 'b.ts'), edge('b.ts', 'c.ts')])).toEqual([]);
  });
});

describe('rules', () => {
  const violated = (from: string, to: string, typeOnly = false): string[] =>
    RULES.filter((r) => r.violates({ from, to, typeOnly })).map((r) => r.id);

  it('rejects a new db -> main import, even type-only', () => {
    expect(violated('src/db/x.ts', 'src/main/y.ts', true)).toEqual(['db-no-main']);
  });
  it('keeps the source core free of every layer but shared', () => {
    expect(violated('src/source/contract.ts', 'src/connectors/types.ts', true)).toEqual(['source-core-pure']);
    expect(violated('src/source/checkpoints.ts', 'src/source/contract.ts')).toEqual([]);
    expect(violated('src/source/contract.ts', 'src/shared/web/types.ts', true)).toEqual([]);
    expect(violated('src/db/x.ts', 'src/source/contract.ts')).toEqual([]);
    expect(violated('src/connectors/gmail/x.ts', 'src/source/fingerprint.ts')).toEqual([]);
  });
  it('allows db to import connector types but not connector runtime', () => {
    expect(violated('src/db/x.ts', 'src/connectors/gmail/y.ts', true)).toEqual([]);
    expect(violated('src/db/x.ts', 'src/connectors/gmail/y.ts')).toEqual(['db-no-connector-runtime']);
  });
  it('keeps Node-only and unlisted shared modules out of the renderer', () => {
    expect(violated('src/renderer/src/a.tsx', 'src/shared/node/markdown.ts')).toEqual(['renderer-boundary']);
    expect(violated('src/renderer/src/a.tsx', 'src/shared/somethingNew.ts')).toEqual(['renderer-boundary']);
    expect(violated('src/renderer/src/a.tsx', 'src/shared/web/citations.ts')).toEqual([]);
    expect(violated('src/shared/web/types.ts', 'src/shared/node/time.ts', true)).toEqual(['shared-web-pure']);
    expect(violated('src/shared/node/markdown.ts', 'src/db/index.ts', true)).toEqual(['shared-node-pure']);
    expect(violated('src/shared/node/markdown.ts', 'src/shared/web/types.ts', true)).toEqual([]);
    expect(violated('src/renderer/src/a.tsx', 'src/main/index.ts')).toEqual(['renderer-boundary']);
  });
  it('lets only the dev-fixture module import fixtures', () => {
    expect(violated('src/main/index.ts', 'src/connectors/gmail/test-fixtures.ts')).toEqual([
      'no-fixtures-in-production',
    ]);
    expect(violated('src/main/devFixtures.ts', 'src/connectors/gmail/test-fixtures.ts')).toEqual([]);
  });
  it('keeps the browser preview out of everything but itself', () => {
    expect(violated('src/renderer/src/App.tsx', 'src/renderer/preview/bridge.ts')).toEqual([
      'renderer-preview-isolated',
    ]);
    expect(violated('src/main/index.ts', 'src/renderer/preview/handlers.ts', true)).toEqual([
      'renderer-preview-isolated',
    ]);
    expect(violated('src/renderer/preview/main.ts', 'src/renderer/preview/bridge.ts')).toEqual([]);
    expect(violated('src/renderer/preview/main.ts', 'src/renderer/src/main.tsx')).toEqual([]);
    const story = 'src/renderer/src/components/Avatar.stories.tsx';
    expect(violated(story, 'src/renderer/preview/bridge.ts')).toEqual([]);
    expect(violated('src/renderer/src/App.tsx', story)).toContain('renderer-preview-isolated');
  });
});

describe('import graph', () => {
  it('resolves path aliases and classifies type-only re-exports (phase-0 review F2, F8)', async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { ROOT, productionImportEdges, rescan } = await import('./architecture/importGraph');
    const dir = mkdtempSync(join(ROOT, 'src', 'db', '.archtest-'));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'aliased.ts'),
        "import { x } from '@source/contract';\nexport { type SourceKind } from '../../source/contract';\nexport const y = x;\n",
      );
      rescan();
      const edges = productionImportEdges().filter((e) => e.from.includes('.archtest-'));
      expect(edges).toEqual(
        expect.arrayContaining([
          { from: expect.stringContaining('aliased.ts'), to: 'src/source/contract.ts', typeOnly: false },
          { from: expect.stringContaining('aliased.ts'), to: 'src/source/contract.ts', typeOnly: true },
        ]),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rescan();
    }
  });
});
