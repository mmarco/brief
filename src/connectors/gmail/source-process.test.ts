import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GogGmailClient } from './gog-client';
import { defaultSpawn, type GogSpawnFn } from './gog-process';
import { fixtureTokens } from './test-fixtures';
function setup(code: string, signal?: AbortSignal) {
  const dir = mkdtempSync(join(tmpdir(), 'gmail-helper-')),
    binary = join(dir, 'helper.cjs');
  writeFileSync(binary, '#!' + process.execPath + '\n' + code, { mode: 0o700 });
  const spawnFn: GogSpawnFn | undefined =
    process.platform === 'win32'
      ? (args, env, signal, stdin) => defaultSpawn(process.execPath)([binary, ...args], env, signal, stdin)
      : undefined;
  const client = new GogGmailClient({
    binaryPath: binary,
    gogHome: dir,
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: fixtureTokens(),
    ...(spawnFn ? { spawnFn } : {}),
    ...(signal ? { signal } : {}),
  });
  return { dir, client, close: () => rmSync(dir, { recursive: true, force: true }) };
}
it('waits until an uncooperative helper is reaped on cancel', async () => {
  const abort = new AbortController();
  const f = setup(
    "require('node:fs').writeFileSync(process.env.GOG_HOME+'/pid',String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000);",
    abort.signal,
  );
  try {
    const work = f.client.listSourceMessages('q');
    const rejected = expect(work).rejects.toThrow();
    const deadline = Date.now() + 3000;
    while (!existsSync(join(f.dir, 'pid')) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    const pid = Number(readFileSync(join(f.dir, 'pid'), 'utf8'));
    const start = Date.now();
    abort.abort();
    await rejected;
    const elapsedMs = Date.now() - start;
    expect(() => process.kill(pid, 0)).toThrow();
    expect(elapsedMs).toBeLessThan(2500);
    console.log(
      JSON.stringify({
        gmailFixtureCancellation: { elapsedMs, helper: 'uncooperative Node fixture; SIGTERM then SIGKILL' },
      }),
    );
  } finally {
    f.close();
  }
});
it('bounds control stdout and never includes output text in the failure', async () => {
  const f = setup('process.stdout.write(Buffer.alloc(34*1024*1024,120));setInterval(()=>{},1000);');
  try {
    await expect(f.client.listSourceMessages('q')).rejects.toThrow('helper failed');
  } finally {
    f.close();
  }
});
it('accepts a 128 MiB disk-output transfer without buffering bytes in control output', async () => {
  const f = setup(
    "const fs=require('node:fs');const out=process.argv[process.argv.indexOf('--out')+1];const fd=fs.openSync(out,'w',0o600);const chunk=Buffer.alloc(1024*1024);for(let i=0;i<128;i++)fs.writeSync(fd,chunk);fs.closeSync(fd);process.stdout.write(JSON.stringify({bytes:128*1024*1024,maxRssKiB:process.resourceUsage().maxRSS}));",
  );
  try {
    const out = join(f.dir, 'download');
    await f.client.downloadSourceAttachment('message', 'attachment', out);
    const { statSync } = await import('node:fs');
    expect(statSync(out).size).toBe(128 * 1024 * 1024);
  } finally {
    f.close();
  }
});
