/**
 * Import graph of Brief's production TypeScript, for tests/architecture.test.ts.
 * Parses every non-test module under src/ with the TypeScript compiler API and
 * resolves relative specifiers to repo files. Package imports are ignored.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** An import of a package or Node built-in (not a repo file). */
export interface ExternalImport {
  from: string;
  spec: string;
  typeOnly: boolean;
}

export interface ImportEdge {
  from: string; // repo-relative, e.g. src/db/gmail/gmailAccounts.ts
  to: string;
  typeOnly: boolean;
}

/**
 * Test code, test-only helpers and the developer validation harness under
 * src/validation (not shipped; it may import fixtures), which may import anything.
 */
export function isTestFile(path: string): boolean {
  return (
    /\.test\.tsx?$/.test(path) ||
    /(^|\/)(testing|__fixtures__)(\/|\.tsx?$)/.test(path) ||
    /test-fixtures(\/|\.[cm]?[jt]sx?$)/.test(path) ||
    path.startsWith('src/validation/')
  );
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
}

/** The path aliases of tsconfig.node.json, tsconfig.web.json and electron.vite.config.ts (phase-0 review F2). */
const ALIASES: Record<string, string> = {
  '@shared/': 'src/shared/',
  '@db/': 'src/db/',
  '@connectors/': 'src/connectors/',
  '@source/': 'src/source/',
  '@index/': 'src/index/',
  '@renderer/': 'src/renderer/src/',
};

function resolveSpecifier(fromFile: string, spec: string): string | null {
  const alias = Object.keys(ALIASES).find((prefix) => spec.startsWith(prefix));
  if (!alias && !spec.startsWith('.')) return null;
  const clean = spec.replace(/\?.*$/, '');
  const bare = alias ? join(ROOT, ALIASES[alias]!, clean.slice(alias.length)) : resolve(dirname(fromFile), clean);
  const candidates = [
    bare,
    bare.replace(/\.[cm]?js$/, '.ts'),
    bare.replace(/\.[cm]?js$/, '.tsx'),
    `${bare}.ts`,
    `${bare}.tsx`,
    join(bare, 'index.ts'),
    join(bare, 'index.tsx'),
  ];
  for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return relative(ROOT, c).replaceAll('\\', '/');
  return null;
}

let cache: { edges: ImportEdge[]; externals: ExternalImport[] } | undefined;

export function productionImportEdges(): ImportEdge[] {
  return scan().edges;
}
export function productionExternalImports(): ExternalImport[] {
  return scan().externals;
}

function scan(): { edges: ImportEdge[]; externals: ExternalImport[] } {
  if (cache) return cache;
  const files: string[] = [];
  walk(join(ROOT, 'src'), files);
  const edges: ImportEdge[] = [];
  const externals: ExternalImport[] = [];
  for (const file of files) {
    const rel = relative(ROOT, file).replaceAll('\\', '/');
    if (isTestFile(rel)) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      false,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const add = (spec: string, typeOnly: boolean): void => {
      const to = resolveSpecifier(file, spec);
      if (to) edges.push({ from: rel, to, typeOnly });
      else if (!spec.startsWith('.')) externals.push({ from: rel, spec, typeOnly });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause;
        const named =
          clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
        const typeOnly =
          !!clause &&
          (clause.isTypeOnly || (!clause.name && !!named && named.length > 0 && named.every((e) => e.isTypeOnly)));
        add(node.moduleSpecifier.text, typeOnly);
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const named =
          node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
        add(
          node.moduleSpecifier.text,
          node.isTypeOnly || (!!named && named.length > 0 && named.every((e) => e.isTypeOnly)),
        );
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        add(node.arguments[0].text, false);
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      ) {
        add(node.argument.literal.text, true);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  cache = { edges, externals };
  return cache;
}

/** Uncached, for tests that write a temporary module. */
export function rescan(): void {
  cache = undefined;
}
