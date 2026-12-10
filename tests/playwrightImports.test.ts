import { describe, expect, it } from 'vitest';
import { productionExternalImports } from './architecture/importGraph';

/** The production files that import `pkg` or one of its subpaths, from the repo's AST import graph. */
const importers = (pkg: string): string[] =>
  [
    ...new Set(
      productionExternalImports()
        .filter((i) => i.spec === pkg || i.spec.startsWith(`${pkg}/`))
        .map((i) => i.from),
    ),
  ].sort();

const BROWSER_SESSION_FOLDERS = ['src/shared/node/browser-session/', 'src/main/browser-session/'];

describe('playwright-core stays inside the browser session (add-browser-session-sources D16)', () => {
  it('only files under the two browser-session folders import playwright-core', () => {
    const found = importers('playwright-core');
    expect(found).toContain('src/shared/node/browser-session/attach.ts');
    expect(found.filter((file) => !BROWSER_SESSION_FOLDERS.some((folder) => file.startsWith(folder)))).toEqual([]);
  });

  it('no production file imports the development Playwright packages', () => {
    expect(importers('playwright')).toEqual([]);
    expect(importers('@playwright/test')).toEqual([]);
  });
});
