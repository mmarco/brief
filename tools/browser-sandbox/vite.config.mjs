import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import pkg from '../../package.json' with { type: 'json' };

const root = fileURLToPath(new URL('./', import.meta.url));
const repo = realpathSync(resolve(root, '../..'));
const output = join(repo, 'out', 'browser-sandbox');
for (const dir of [join(repo, 'out'), output]) {
  if (existsSync(dir) && (lstatSync(dir).isSymbolicLink() || realpathSync(dir) !== dir))
    throw Error('Refusing a linked sandbox output directory');
}
export default defineConfig({
  root,
  base: './',
  publicDir: false,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@shared': resolve(root, '../../src/shared'), '@renderer': resolve(root, '../../src/renderer/src') },
  },
  define: { __BRIEF_APP_VERSION__: JSON.stringify(pkg.version) },
  build: { outDir: output, assetsInlineLimit: 0, emptyOutDir: true, target: 'es2022', sourcemap: false },
});
