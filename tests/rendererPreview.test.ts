/**
 * The browser preview (src/renderer/preview.html, src/renderer/preview/) is a dev-server page with made-up data.
 * It must never reach the Electron app: the renderer build takes index.html alone, and index.html loads the app's
 * own entry. tests/architecture.test.ts (renderer-preview-isolated) keeps every other module from importing it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import configure from '../electron.vite.config';

const ROOT = join(__dirname, '..');

describe('browser preview stays out of the Electron build', () => {
  for (const command of ['build', 'serve'] as const) {
    it(`builds only index.html as the renderer (${command})`, async () => {
      const config = await (configure as unknown as (env: { command: string; mode: string }) => unknown)({
        command,
        mode: 'production',
      });
      const renderer = (config as { renderer?: { build?: { rollupOptions?: { input?: unknown } } } }).renderer;
      const input = renderer?.build?.rollupOptions?.input as Record<string, string>;
      expect(Object.values(input).map((path) => path.replaceAll('\\', '/'))).toEqual([
        join(ROOT, 'src/renderer/index.html').replaceAll('\\', '/'),
      ]);
    });
  }

  it("keeps index.html on the app's own entry", () => {
    const html = readFileSync(join(ROOT, 'src/renderer/index.html'), 'utf8');
    expect(html).toContain('src="./src/main.tsx"');
    expect(html).not.toMatch(/preview\/|preview\.html/);
  });
});
