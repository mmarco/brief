/** Read-only inventory. Counts describe source elements, not migration debt. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const TAGS = new Set([
  'button',
  'Button',
  'IconButton',
  'InlineAction',
  'FormField',
  'input',
  'textarea',
  'select',
  'label',
]);
const ATTRIBUTES = new Set(['className', 'aria-label', 'data-testid', 'type', 'htmlFor', 'name']);

export interface ControlSite {
  path: string;
  line: number;
  owner: string;
  tag: string;
  attributes: Record<string, string>;
  text: string;
}

export function parseControlSites(text: string, path: string): ControlSite[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const rows: ControlSite[] = [];
  function visit(node: ts.Node, owner = 'module'): void {
    if (ts.isFunctionDeclaration(node) && node.name) owner = node.name.text;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) owner = node.name.text;
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (TAGS.has(tag)) {
        const attributes: Record<string, string> = {};
        for (const attribute of node.attributes.properties) {
          if (ts.isJsxAttribute(attribute) && ATTRIBUTES.has(attribute.name.getText(source))) {
            attributes[attribute.name.getText(source)] = attribute.initializer?.getText(source) ?? 'true';
          }
        }
        const parent = node.parent;
        const label = ts.isJsxElement(parent)
          ? parent.children
              .filter(ts.isJsxText)
              .map((child) => child.text.trim())
              .filter(Boolean)
              .join(' ')
          : '';
        rows.push({
          path: path.replaceAll('\\', '/'),
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          owner,
          tag,
          attributes,
          text: label.slice(0, 100),
        });
      }
    }
    ts.forEachChild(node, (child) => visit(child, owner));
  }
  visit(source);
  return rows;
}

export function collectControlSites(root: string, projectRoot = process.cwd()): ControlSite[] {
  const rows: ControlSite[] = [];
  function walk(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== '__tests__') walk(path);
      else if (entry.isFile() && /\.tsx$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
        rows.push(...parseControlSites(readFileSync(path, 'utf8'), relative(projectRoot, path)));
      }
    }
  }
  walk(root);
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = collectControlSites(resolve('src/renderer/src'));
  const totals: Record<string, number> = {};
  for (const row of rows) totals[row.tag] = (totals[row.tag] ?? 0) + 1;
  process.stdout.write(
    JSON.stringify(process.argv.includes('--json') ? rows : { totals, count: rows.length }, null, 2) + '\n',
  );
}
