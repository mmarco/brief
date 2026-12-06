/**
 * Brief's dependency-direction rules (openspec/changes/archive/2026-09-23-refactor-reliability-foundation,
 * design.md Decision 4). Lower layers never import higher ones:
 *
 *   renderer -> preload -> shared/web (ipc) <- main/ipc -> main -> ingestion (src/index)
 *     -> db / connectors -> source core (src/source) -> shared
 */
import type { ImportEdge } from './importGraph';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { ROOT, isTestFile } from './importGraph';

function isRendererPreview(path: string): boolean {
  return under(path, 'src/renderer/preview') || (under(path, 'src/renderer/src') && /\.stories\.tsx?$/.test(path));
}

/**
 * Production SQL against Brief's PROFILE belongs in noun modules under src/db
 * (refactoring-roadmap-2026-10 D15, task 10.2). Two kinds of file are allowed
 * outside it: connector readers of OTHER applications' SQLite stores (Mail's
 * Envelope Index and Accounts database, Notes' NoteStore, the wacli and
 * slacrawl helper stores), which are not the profile and may never import
 * src/db (see the layering rules below), and, TEMPORARILY, the MCP tools that
 * still query the profile in place (a follow-up moves them; TODOS.md).
 */
export const SQL_OUTSIDE_DB_ALLOWLIST: ReadonlyArray<readonly [file: string, reason: string]> = [
  [
    'src/connectors/apple-mail/accounts-db.ts',
    "Connector reader of another application's store (Apple Mail accounts database), not the profile.",
  ],
  [
    'src/connectors/apple-mail/envelope-index.ts',
    "Connector reader of another application's store (Apple Mail store), not the profile.",
  ],
  [
    'src/connectors/apple-mail/source-connector.ts',
    "Connector reader of another application's store (Apple Mail store), not the profile.",
  ],
  [
    'src/connectors/apple-mail/source-mime.ts',
    "Connector reader of another application's store (Apple Mail store), not the profile.",
  ],
  [
    'src/connectors/apple-mail/source-reader.ts',
    "Connector reader of another application's store (Apple Mail store), not the profile.",
  ],
  [
    'src/connectors/apple-notes/notestore.ts',
    "Connector reader of another application's store (Apple Notes store), not the profile.",
  ],
  [
    'src/connectors/apple-notes/source-reader.ts',
    "Connector reader of another application's store (Apple Notes store), not the profile.",
  ],
  [
    'src/connectors/slack/store-reader.ts',
    "Connector reader of another application's store (Slack helper store), not the profile.",
  ],
  [
    'src/connectors/whatsapp/store-reader.ts',
    "Connector reader of another application's store (WhatsApp helper store), not the profile.",
  ],
  ['src/mcp/tools/context.ts', 'TEMPORARY (S6 10.2): preexisting MCP profile query outside main scope.'],
  ['src/mcp/tools/getRecord.ts', 'TEMPORARY (S6 10.2): preexisting MCP profile query outside main scope.'],
  ['src/mcp/tools/people.ts', 'TEMPORARY (S6 10.2): preexisting MCP profile queries outside main scope.'],
  ['src/mcp/tools/scope.ts', 'TEMPORARY (S6 10.2): preexisting MCP profile query outside main scope.'],
  ['src/mcp/tools/search.ts', 'TEMPORARY (S6 10.2): preexisting MCP profile query outside main scope.'],
];

const QUERY_START =
  /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|DROP|ALTER|PRAGMA|REPLACE|BEGIN|COMMIT|ROLLBACK|VACUUM|EXPLAIN)\b/i;

export function sqlCallsInSource(sourceText: string): number[] {
  const source = ts.createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const first = node.arguments[0];
      const sqlLiteral =
        first &&
        (ts.isStringLiteralLike(first) ||
          ts.isNoSubstitutionTemplateLiteral(first) ||
          ts.isTemplateExpression(first)) &&
        QUERY_START.test(ts.isTemplateExpression(first) ? first.head.text : first.text);
      if (ts.isIdentifier(callee) && callee.text === 'stmt') {
        lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      } else if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const receiver = callee.expression.getText(source);
        if (
          (method === 'prepare' && (sqlLiteral || /^(db|open|own|source)$/.test(receiver))) ||
          ((method === 'exec' || method === 'pragma') && (sqlLiteral || /^(db|open|own)$/.test(receiver)))
        )
          lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

export function sqlOutsideDbViolations(): Map<string, number[]> {
  const violations = new Map<string, number[]>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(name) || name.endsWith('.d.ts')) continue;
      const file = relative(ROOT, full).replaceAll('\\', '/');
      if (
        file.startsWith('src/db/') ||
        isTestFile(file) ||
        file.endsWith('/source-fixtures.ts') ||
        file === 'src/main/devFixtures.ts' ||
        file === 'src/main/sources/slack/testing/moduleHarness.ts'
      )
        continue;
      const lines = sqlCallsInSource(readFileSync(full, 'utf8'));
      if (lines.length) violations.set(file, lines);
    }
  };
  walk(join(ROOT, 'src'));
  return violations;
}

/**
 * src/shared is split (task 10.3): src/shared/web holds the modules the
 * renderer may import (pure, no Node or Node-only packages), src/shared/node
 * the rest. A module is renderer-safe by living in shared/web on purpose.
 */

export interface Rule {
  id: string;
  description: string;
  violates(edge: ImportEdge): boolean;
}

const under = (path: string, dir: string): boolean => path.startsWith(`${dir}/`);
const isFixture = (path: string): boolean =>
  /(^|\/)(testing|__fixtures__)(\/|\.tsx?$)|test-fixtures|source-fixtures|fixture-core/.test(path);

export const RULES: Rule[] = [
  {
    id: 'source-core-pure',
    description: 'src/source (the source contract) imports only src/shared',
    violates: (e) => under(e.from, 'src/source') && !(under(e.to, 'src/source') || under(e.to, 'src/shared')),
  },
  {
    id: 'db-no-main',
    description: 'src/db must not import src/main',
    violates: (e) => under(e.from, 'src/db') && under(e.to, 'src/main'),
  },
  {
    id: 'db-no-ingestion',
    description: 'src/db must not import src/index (the ingestion layer above it)',
    violates: (e) => under(e.from, 'src/db') && under(e.to, 'src/index'),
  },
  {
    id: 'db-no-connector-runtime',
    description: 'src/db must not import connector runtime code',
    violates: (e) => under(e.from, 'src/db') && under(e.to, 'src/connectors') && !e.typeOnly,
  },
  {
    id: 'connectors-no-db',
    description: 'src/connectors must not import src/db',
    violates: (e) => under(e.from, 'src/connectors') && under(e.to, 'src/db'),
  },
  {
    id: 'connectors-no-main',
    description: 'src/connectors must not import src/main',
    violates: (e) => under(e.from, 'src/connectors') && under(e.to, 'src/main'),
  },
  {
    id: 'ingestion-no-main',
    description: 'src/index must not import src/main',
    violates: (e) => under(e.from, 'src/index') && under(e.to, 'src/main'),
  },
  {
    id: 'mcp-no-ask',
    description: 'src/mcp must not import src/ask (Ask uses the tools, not the reverse)',
    violates: (e) => under(e.from, 'src/mcp') && under(e.to, 'src/ask'),
  },
  {
    id: 'ask-no-db',
    description:
      'src/ask must not import src/db (the Ask run owner in main reads the profile and hands Ask its results)',
    violates: (e) => under(e.from, 'src/ask') && under(e.to, 'src/db'),
  },
  {
    id: 'renderer-boundary',
    description: 'the renderer imports only renderer, src/shared/web modules and preload types',
    violates: (e) =>
      under(e.from, 'src/renderer') &&
      !(under(e.to, 'src/renderer') || under(e.to, 'src/shared/web') || (under(e.to, 'src/preload') && e.typeOnly)),
  },
  {
    id: 'shared-node-pure',
    description: 'src/shared/node imports only src/shared',
    violates: (e) => under(e.from, 'src/shared/node') && !under(e.to, 'src/shared'),
  },
  {
    id: 'shared-web-pure',
    description: 'src/shared/web imports only src/shared/web',
    violates: (e) => under(e.from, 'src/shared/web') && !under(e.to, 'src/shared/web'),
  },
  // Dev fixtures (BRIEF_*_FIXTURE) are a sanctioned feature, wired in one place only.
  {
    id: 'no-fixtures-in-production',
    description: 'only src/main/devFixtures.ts may import test doubles or fixtures',
    violates: (e) => isFixture(e.to) && e.from !== 'src/main/devFixtures.ts',
  },
  // The browser preview (src/renderer/preview.html) is a dev-server page with made-up data: the app never reaches it.
  {
    id: 'renderer-preview-isolated',
    description: 'preview modules and colocated stories are development entry points',
    violates: (e) => isRendererPreview(e.to) && !isRendererPreview(e.from),
  },
];

export const edgeKey = (e: ImportEdge): string => `${e.from} -> ${e.to}`;

/**
 * Strongly connected components of the import graph with more than one module,
 * plus any module that imports itself (Tarjan, iterative). Type-only and
 * dynamic imports count: a type-only cycle still ties the modules' layering
 * together. Each component is sorted; the list is sorted by its first module.
 */
export function importCycles(edges: readonly ImportEdge[]): string[][] {
  const adjacency = new Map<string, string[]>();
  for (const e of edges) adjacency.set(e.from, [...(adjacency.get(e.from) ?? []), e.to]);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let next = 0;
  const nodes = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();
  for (const root of nodes) {
    if (index.has(root)) continue;
    const frames: Array<{ node: string; child: number }> = [{ node: root, child: 0 }];
    index.set(root, next);
    low.set(root, next);
    next++;
    stack.push(root);
    onStack.add(root);
    while (frames.length) {
      const frame = frames[frames.length - 1]!;
      const targets = adjacency.get(frame.node) ?? [];
      if (frame.child < targets.length) {
        const to = targets[frame.child++]!;
        if (!index.has(to)) {
          index.set(to, next);
          low.set(to, next);
          next++;
          stack.push(to);
          onStack.add(to);
          frames.push({ node: to, child: 0 });
        } else if (onStack.has(to)) low.set(frame.node, Math.min(low.get(frame.node)!, index.get(to)!));
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      if (low.get(frame.node) !== index.get(frame.node)) continue;
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== frame.node);
      if (component.length > 1 || targets.includes(frame.node)) components.push(component.sort());
    }
  }
  return components.sort((a, b) => a[0]!.localeCompare(b[0]!));
}

/** One concrete cycle through a component, for the failure message: `a -> b -> a`. */
export function describeCycle(component: readonly string[], edges: readonly ImportEdge[]): string {
  const members = new Set(component);
  const start = component[0]!;
  const previous = new Map<string, string>();
  const queue = [start];
  const seen = new Set([start]);
  while (queue.length) {
    const node = queue.shift()!;
    for (const e of edges) {
      if (e.from !== node || !members.has(e.to)) continue;
      if (e.to === start) {
        const path = [start];
        for (let at: string | undefined = node; at && at !== start; at = previous.get(at)) path.splice(1, 0, at);
        return [...path, start].join(' -> ');
      }
      if (!seen.has(e.to)) {
        seen.add(e.to);
        previous.set(e.to, node);
        queue.push(e.to);
      }
    }
  }
  return component.join(' <-> ');
}

/**
 * no-import-cycles (refactoring-roadmap-2026-10, design.md D10): no module may
 * reach itself through its imports. Keep this allowlist empty; break a new
 * cycle at its shared dependency rather than exempting an edge.
 */
export const IMPORT_CYCLE_ALLOWLIST: ReadonlyArray<
  readonly [edge: string, cycle: 'shared-web-types' | 'backfill-protocol' | 'source-file-naming']
> = [];
