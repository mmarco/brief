import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

const roots: string[] = [];
const controls: ChildProcess[] = [];
const fixture = resolve('tests/fixtures/owned-process-tree.cjs');
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(test: () => boolean): Promise<void> {
  const end = Date.now() + 10000;
  while (!test()) {
    if (Date.now() > end) throw Error('owned-process-timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}
afterEach(async () => {
  for (const child of controls.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const done = new Promise((r) => child.once('close', r));
    child.kill();
    await done;
  }
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
});

it.skipIf(process.platform !== 'win32')(
  'terminates actual owned descendants, preserves literal argv and leaves a control process alive',
  async () => {
    const { startOwnedProcess } = await import('./ownedProcess');
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-tree-'));
    roots.push(root);
    const file = join(root, 'tree 文');
    const args = ['quotes " embedded', 'trailing\\', ' & echo never | %PATH% !value! ', '文'];
    const control = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', shell: false });
    controls.push(control);
    const owned = startOwnedProcess({ file: process.execPath, args: [fixture, 'tree', file, ...args] });
    let output = '';
    owned.child.stdout?.on('data', (chunk) => {
      output += chunk.toString();
    });
    await until(() => existsSync(file + '.leaf'));
    const leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8')) as { pid: number; argv: string[] };
    const parent = JSON.parse(readFileSync(file + '.root', 'utf8')) as { pid: number };
    expect(leaf.argv).toEqual(args);
    await owned.terminate();
    expect(alive(parent.pid)).toBe(false);
    expect(alive(leaf.pid)).toBe(false);
    expect(alive(control.pid!)).toBe(true);
    const held = output;
    await new Promise((r) => setTimeout(r, 100));
    expect(output).toBe(held);
    expect((await owned.result).code).not.toBe(0);
  },
);

it.skipIf(process.platform !== 'win32')(
  'does not report settlement when the root exits but a descendant retains inherited handles',
  async () => {
    const { startOwnedProcess } = await import('./ownedProcess');
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-orphan-'));
    roots.push(root);
    const file = join(root, 'tree');
    const owned = startOwnedProcess({ file: process.execPath, args: [fixture, 'orphan', file] });
    owned.child.stdout?.resume();
    owned.child.stderr?.resume();
    let settled = false;
    void owned.result.then(() => {
      settled = true;
    });
    await until(() => existsSync(file + '.leaf'));
    const leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8')) as { pid: number };
    const parent = JSON.parse(readFileSync(file + '.root', 'utf8')) as { pid: number };
    await until(() => !alive(parent.pid));
    expect(settled).toBe(false);
    expect(alive(leaf.pid)).toBe(true);
    await owned.terminate();
    expect(alive(leaf.pid)).toBe(false);
  },
);

it.skipIf(process.platform !== 'win32')(
  'an AbortSignal cancels and awaits a real tree, and subsequent work can start',
  async () => {
    const { startOwnedProcess } = await import('./ownedProcess');
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-abort-'));
    roots.push(root);
    const file = join(root, 'tree'),
      abort = new AbortController();
    const owned = startOwnedProcess({ file: process.execPath, args: [fixture, 'tree', file], signal: abort.signal });
    owned.child.stdout?.resume();
    owned.child.stderr?.resume();
    await until(() => existsSync(file + '.leaf'));
    const leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8')) as { pid: number };
    abort.abort();
    expect((await owned.result).code).not.toBe(0);
    expect(alive(leaf.pid)).toBe(false);
    const next = startOwnedProcess({ file: process.execPath, args: ['-e', 'process.exit(0)'] });
    expect((await next.result).code).toBe(0);
  },
);

function ownerScript(root: string): string {
  const module = join(root, 'owned-module.mjs');
  buildSync({
    entryPoints: [resolve('src/shared/node/ownedProcess.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: module,
    define: { 'import.meta.url': JSON.stringify(pathToFileURL(resolve('src/shared/node/ownedProcess.ts')).href) },
  });
  const script = join(root, 'controller.mjs');
  writeFileSync(
    script,
    'import {startOwnedProcess} from ' +
      JSON.stringify(pathToFileURL(module).href) +
      ';\n' +
      'import fs from "node:fs";\n' +
      'const child=startOwnedProcess({file:process.execPath,args:[' +
      JSON.stringify(fixture) +
      ',"tree",process.argv[2]]});\n' +
      'child.child.stdout.resume();child.child.stderr.resume();\n' +
      'fs.writeFileSync(process.argv[2]+".owner",JSON.stringify({host:child.child.pid}));setInterval(()=>{},1000);\n',
  );
  return script;
}
it.skipIf(process.platform !== 'win32')(
  'worker death closes its owned job, including helpers whose parent cannot run cleanup',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-crash-'));
    roots.push(root);
    const file = join(root, 'tree');
    const controller = spawn(process.execPath, [ownerScript(root), file], { stdio: 'ignore', shell: false });
    controls.push(controller);
    await until(() => existsSync(file + '.leaf') && existsSync(file + '.owner'));
    const leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8')) as { pid: number };
    const parent = JSON.parse(readFileSync(file + '.root', 'utf8')) as { pid: number };
    const host = JSON.parse(readFileSync(file + '.owner', 'utf8')) as { host: number };
    const ended = new Promise((r) => controller.once('close', r));
    controller.kill('SIGKILL');
    await ended;
    await until(() => !alive(leaf.pid) && !alive(parent.pid) && !alive(host.host));
  },
);
it.skipIf(process.platform !== 'win32')(
  'nested jobs keep all descendants contained when an outer owner quits',
  async () => {
    const { startOwnedProcess } = await import('./ownedProcess');
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-nested-'));
    roots.push(root);
    const file = join(root, 'tree');
    const outer = startOwnedProcess({ file: process.execPath, args: [ownerScript(root), file] });
    outer.child.stdout?.resume();
    outer.child.stderr?.resume();
    await until(() => existsSync(file + '.leaf') && existsSync(file + '.owner'));
    const leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8')) as { pid: number };
    const parent = JSON.parse(readFileSync(file + '.root', 'utf8')) as { pid: number };
    const host = JSON.parse(readFileSync(file + '.owner', 'utf8')) as { host: number };
    await outer.terminate();
    expect(alive(leaf.pid)).toBe(false);
    expect(alive(parent.pid)).toBe(false);
    expect(alive(host.host)).toBe(false);
  },
);

it.skipIf(process.platform !== 'win32')(
  'retains ENOENT spawn diagnostics when the owned helper executable is missing',
  async () => {
    const { startOwnedProcess } = await import('./ownedProcess');
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-missing-'));
    roots.push(root);
    const owned = startOwnedProcess({ file: join(root, 'missing.exe'), args: [] });
    owned.child.stderr?.resume();
    owned.child.stdout?.resume();
    const result = await owned.result;
    expect((result.error as NodeJS.ErrnoException | undefined)?.code).toBe('ENOENT');
    expect(result.code).not.toBe(0);
  },
);

it('Mac selection can execute without the optional Windows native package', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-owned-mac-selection-'));
  roots.push(root);
  const module = join(root, 'owned.mjs');
  buildSync({
    entryPoints: [resolve('src/shared/node/ownedProcess.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: module,
  });
  const script =
    'const m=await import(' +
    JSON.stringify(pathToFileURL(module).href) +
    ');' +
    'Object.defineProperty(process,"platform",{value:"darwin"});' +
    'const child=m.startOwnedProcess({file:process.execPath,args:["-e","process.exit(42)"]});' +
    'child.child.stdout.resume();child.child.stderr.resume();process.exit((await child.result).code===42?0:1);';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', shell: false });
  expect(result.status, result.stderr).toBe(0);
});

it.skipIf(process.platform !== 'win32')(
  'helper stderr cannot impersonate a native spawn failure after the helper has run',
  async () => {
    const { startOwnedProcess } = await import('./ownedProcess');
    const owned = startOwnedProcess({
      file: process.execPath,
      args: ['-e', "process.stderr.write('[owned-process] create-child win32=2\\n');process.exit(127)"],
    });
    owned.child.stdout?.resume();
    owned.child.stderr?.resume();
    const result = await owned.result;
    expect(result.code).toBe(127);
    expect(result.error).toBeUndefined();
  },
);
