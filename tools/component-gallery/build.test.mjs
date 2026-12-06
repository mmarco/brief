import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workspace = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const output = join(workspace, 'out', 'component-gallery');

test('the gallery builds as a standalone, offline artifact without Brief runtime calls', () => {
  const result = spawnSync(process.execPath, ['scripts/build-component-gallery.mjs'], {
    cwd: workspace,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.ok(existsSync(join(output, 'index.html')));

  const html = readFileSync(join(output, 'index.html'), 'utf8');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /\.\/assets\//);

  const assets = readdirSync(join(output, 'assets'));
  assert.ok(
    assets.some((name) => name.endsWith('.woff2')),
    'local fonts are emitted',
  );
  const bundle = assets
    .filter((name) => name.endsWith('.js'))
    .map((name) => readFileSync(join(output, 'assets', name), 'utf8'))
    .join('\n');
  assert.doesNotMatch(bundle, /window\.brief|ipcRenderer|electron\.ipcRenderer/);
});
