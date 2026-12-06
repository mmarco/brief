import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { productionExternalImports, ROOT } from './architecture/importGraph';

/**
 * The production files that import `pkg` or one of its subpaths, from the repo's AST import graph:
 * import declarations, export-from, dynamic `import()` and `import()` types, side-effect imports included.
 */
const importers = (pkg: string): string[] =>
  [
    ...new Set(
      productionExternalImports()
        .filter((i) => i.spec === pkg || i.spec.startsWith(`${pkg}/`))
        .map((i) => i.from),
    ),
  ].sort();

describe('Microsoft packages stay contained (design D133)', () => {
  it('only msalAuth.ts imports MSAL', () => {
    expect(importers('@azure/msal-node')).toEqual(['src/main/microsoft/msalAuth.ts']);
  });
  it('only graph-transport.ts imports the Graph SDK', () => {
    expect(importers('@microsoft/microsoft-graph-client')).toEqual(['src/connectors/outlook-mail/graph-transport.ts']);
  });
  it('sees subpath imports (src/mcp reaches the MCP SDK only through subpaths)', () => {
    expect(importers('@modelcontextprotocol/sdk')).toEqual(expect.arrayContaining(['src/mcp/server.ts']));
  });
  it('both packages are pinned to an exact version', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    for (const name of ['@azure/msal-node', '@microsoft/microsoft-graph-client'])
      expect(pkg.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
