import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const galleryRoot = join(workspace, 'tools', 'component-gallery');
const outRoot = join(workspace, 'out');
const output = join(outRoot, 'component-gallery');

// Vite empties outDir. Check the exact target and each existing parent first.
const expected = join(realpathSync(workspace), 'out', 'component-gallery');
if (output !== expected) throw new Error(`Unexpected gallery output: ${output}`);
for (const path of [outRoot, output]) {
  if (existsSync(path)) {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`Refusing linked output: ${path}`);
    const real = realpathSync(path);
    const child = relative(realpathSync(workspace), real);
    if (child.startsWith('..') || isAbsolute(child)) throw new Error(`Output escaped workspace: ${real}`);
  }
}

await build({
  configFile: false,
  root: galleryRoot,
  publicDir: false,
  base: './',
  plugins: [react()],
  build: {
    outDir: output,
    emptyOutDir: true,
    rollupOptions: { input: join(galleryRoot, 'index.html') },
  },
});
