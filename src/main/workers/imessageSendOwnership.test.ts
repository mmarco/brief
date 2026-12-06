import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createImessageSendOwnership, reapImessageProcessGroup } from './imessageSendOwnership';

let root: string | null = null;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

it('keeps a replacement behind a detached helper and its descendant', async () => {
  root = await mkdtemp(join(tmpdir(), 'brief-imessage-owner-'));
  const marker = join(root, 'child-pid');
  const script = `const {spawn}=require('node:child_process'); const {writeFileSync}=require('node:fs'); const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); writeFileSync(${JSON.stringify(marker)},String(child.pid)); setInterval(()=>{},1000);`;
  const processGroup = spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore' });
  const pid = processGroup.pid!;
  const owner = createImessageSendOwnership(root);
  const lease = await owner.acquire(new AbortController().signal);
  try {
    for (let i = 0; i < 40; i++) {
      try {
        await readFile(marker, 'utf8');
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    expect(Number(await readFile(marker, 'utf8'))).toBeGreaterThan(1);
    await lease.recordLaunchIntent();
    await lease.bindChild(-pid);
    let replacement = false;
    const waiting = createImessageSendOwnership(root)
      .acquire(new AbortController().signal)
      .then((next) => {
        replacement = true;
        return next;
      });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(replacement).toBe(false);
    await reapImessageProcessGroup(pid);
    await lease.settle();
    const next = await waiting;
    expect(replacement).toBe(true);
    await next.settle();
  } finally {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already reaped */
    }
    try {
      await lease.settle();
    } catch {
      /* already settled */
    }
  }
}, 10_000);

it('creates its private marker parent for a text-only first send', async () => {
  root = await mkdtemp(join(tmpdir(), 'brief-imessage-owner-'));
  const newDraftRoot = join(root, 'chat-draft-files');
  const lease = await createImessageSendOwnership(newDraftRoot).acquire(new AbortController().signal);
  await lease.settle();
  await expect(createImessageSendOwnership(newDraftRoot).quiesce()).resolves.toBeUndefined();
});
