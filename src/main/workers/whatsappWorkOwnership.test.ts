import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { WacliClient } from '../../connectors/whatsapp/wacli-client';
import { disposeStore } from '../sources/whatsapp/pairing';
import { createWhatsappStoreOwnership, WhatsappOwnershipPendingError } from './whatsappWorkOwnership';

const roots: string[] = [];
const store = async () => {
  const root = await mkdtemp(join(tmpdir(), 'brief-whatsapp-owner-'));
  roots.push(root);
  return join(root, 'store');
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('durable WhatsApp helper ownership', () => {
  it('admits only the retirement cleanup lease after the store is fenced', async () => {
    const path = await store();
    await mkdir(path);
    const owner = createWhatsappStoreOwnership();
    await owner.retire(path);
    await expect(owner.acquire(path, 'exclusive', new AbortController().signal)).rejects.toThrow('store-retiring');
    const ordinary = new WacliClient({
      binaryPath: '/test/wacli',
      storeDir: path,
      ownership: owner,
      spawnFn: () => {
        throw new Error('retired-store-command-spawned');
      },
    });
    await expect(ordinary.status()).rejects.toThrow('store-retiring');
    await expect(ordinary.logout()).rejects.toThrow('store-retiring');
    const cleanup = await owner.acquireRetiringLogout(path, new AbortController().signal);
    await cleanup.recordLaunchIntent();
    await cleanup.bindChild(process.pid);
    await cleanup.settle();
    await owner.quiesce(path);
  });

  it('waits for a surviving retirement logout child after its worker dies', async () => {
    const path = await store();
    await mkdir(path);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    let workerAlive = true;
    const isAlive = (pid: number): boolean => {
      if (pid === 101) return workerAlive;
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const old = createWhatsappStoreOwnership({ ownerPid: 101, isAlive });
    try {
      await old.retire(path);
      const logout = await old.acquireRetiringLogout(path, new AbortController().signal);
      await logout.recordLaunchIntent();
      await logout.bindChild(child.pid);
      workerAlive = false;
      let quiet = false;
      const recovery = createWhatsappStoreOwnership({ isAlive })
        .retire(path)
        .then(() => {
          quiet = true;
        });
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(quiet).toBe(false);
      child.kill('SIGKILL');
      await closed;
      await recovery;
      expect(quiet).toBe(true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
  });

  it('keeps a replacement behind a retired worker until the known child actually dies', async () => {
    const path = await store();
    const alive = new Set([101, 202, 303]);
    const waits: Array<() => void> = [];
    const make = (pid: number) =>
      createWhatsappStoreOwnership({
        bootId: 'boot-a',
        ownerPid: pid,
        isAlive: (n) => alive.has(n),
        wait: () => new Promise<void>((r) => waits.push(r)),
      });
    const old = await make(101).acquire(path, 'exclusive', new AbortController().signal);
    await old.bindChild(202);
    alive.delete(101); // utility worker retired while its helper stays alive
    const replacement = make(303).acquire(path, 'exclusive', new AbortController().signal);
    for (let i = 0; i < 20 && !waits.length; i++) await new Promise<void>((resolve) => setTimeout(resolve, 5));
    expect(waits.length).toBeGreaterThan(0);
    alive.delete(202);
    waits.splice(0).forEach((r) => r());
    const next = await replacement;
    await next.settle();
  });

  it('holds replacement and store retirement while a real orphaned child process lives', async () => {
    const path = await store();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const childClosed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const alive = (pid: number): boolean => {
      if (pid === 101) return false; // the former utility worker has died
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    };
    const old = createWhatsappStoreOwnership({ bootId: 'boot-a', ownerPid: 101, isAlive: alive });
    const replacement = createWhatsappStoreOwnership({ bootId: 'boot-a', isAlive: alive });
    try {
      if (!child.pid) throw new Error('test child did not start');
      const lease = await old.acquire(path, 'exclusive', new AbortController().signal);
      await lease.recordLaunchIntent();
      await lease.bindChild(child.pid);
      let acquired = false;
      const next = replacement.acquire(path, 'exclusive', new AbortController().signal).then((value) => {
        acquired = true;
        return value;
      });
      let quiet = false;
      const retiring = replacement.quiesce(path).then(() => {
        quiet = true;
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      expect(acquired).toBe(false);
      expect(quiet).toBe(false);
      child.kill('SIGTERM');
      await childClosed;
      const nextLease = await next;
      await nextLease.settle();
      await retiring;
      expect(quiet).toBe(true);
    } finally {
      child.kill('SIGKILL');
      await childClosed;
    }
  });

  it('fails closed on an unconfirmed launch intent and recovers only across a boot boundary', async () => {
    const path = await store();
    const alive = new Set([101, 303]);
    const make = (bootId: string) =>
      createWhatsappStoreOwnership({
        bootId,
        ownerPid: 303,
        isAlive: (n) => alive.has(n),
        wait: async () => undefined,
      });
    const old = await createWhatsappStoreOwnership({
      bootId: 'boot-a',
      ownerPid: 101,
      isAlive: (n) => alive.has(n),
      wait: async () => undefined,
    }).acquire(path, 'exclusive', new AbortController().signal);
    await old.recordLaunchIntent();
    alive.delete(101);
    await expect(make('boot-a').acquire(path, 'exclusive', new AbortController().signal)).rejects.toBeInstanceOf(
      WhatsappOwnershipPendingError,
    );
    await expect(make('boot-a').quiesce(path)).rejects.toBeInstanceOf(WhatsappOwnershipPendingError);
    const recovered = await make('boot-b').acquire(path, 'exclusive', new AbortController().signal);
    await recovered.settle();
  });

  it('keeps an ambiguous abandoned stale-recovery gate visibly pending', async () => {
    const path = await store();
    await writeFile(`${path}.brief-recovery`, '{');
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a' });
    await expect(owner.acquire(path, 'exclusive', new AbortController().signal)).rejects.toMatchObject({
      reason: 'unconfirmed-owner',
    });
    await expect(owner.quiesce(path)).rejects.toMatchObject({ reason: 'unconfirmed-owner' });
  });

  it('does not grant two replacement leases during stale-owner cleanup', async () => {
    const path = await store();
    const old = createWhatsappStoreOwnership({ bootId: 'boot-a', ownerPid: 101, isAlive: () => true });
    const oldLease = await old.acquire(path, 'exclusive', new AbortController().signal);
    await oldLease.recordLaunchIntent();
    await oldLease.bindChild(202);
    const replacement = createWhatsappStoreOwnership({
      bootId: 'boot-a',
      ownerPid: 303,
      isAlive: (pid) => pid === 303,
    });
    const stops = [new AbortController(), new AbortController()];
    let active = 0;
    let acquired = 0;
    const requests = stops.map((stop) =>
      replacement.acquire(path, 'exclusive', stop.signal).then(async (lease) => {
        active++;
        acquired++;
        try {
          expect(active).toBe(1);
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
        } finally {
          active--;
          await lease.settle();
        }
      }),
    );
    await Promise.allSettled(requests);
    expect(acquired).toBeGreaterThanOrEqual(1);
    expect(active).toBe(0);
  });

  it('serializes two simultaneous first claims while the winner publishes its owner', async () => {
    const path = await store();
    let opened!: () => void;
    let publish!: () => void;
    const didOpen = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const mayPublish = new Promise<void>((resolve) => {
      publish = resolve;
    });
    const owner = createWhatsappStoreOwnership({
      bootId: 'boot-a',
      beforeClaimWrite: async () => {
        opened();
        await mayPublish;
      },
    } as Parameters<typeof createWhatsappStoreOwnership>[0]);
    const signal = new AbortController().signal;
    const first = owner.acquire(path, 'exclusive', signal);
    await Promise.race([
      didOpen,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('claim did not pause')), 100)),
    ]);
    let secondSettled = false;
    const next = owner.acquire(path, 'exclusive', signal).then(
      (value) => {
        secondSettled = true;
        return value;
      },
      (error: unknown) => {
        secondSettled = true;
        throw error;
      },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(secondSettled).toBe(false);
    publish();
    const firstLease = await first;
    await firstLease.settle();
    const second = await next;
    await second.settle();
  });

  it('retries a closed lease after a live recovery gate outlasts one settlement attempt', async () => {
    const path = await store();
    const owner = createWhatsappStoreOwnership({
      bootId: 'boot-a',
      ownerPid: process.pid,
      wait: async () => undefined,
    });
    const lease = await owner.acquire(path, 'exclusive', new AbortController().signal);
    const recovery = `${path}.brief-recovery`;
    await writeFile(
      recovery,
      JSON.stringify({ bootId: 'boot-a', ownerPid: process.pid, childPid: null, intent: false }),
    );

    await expect(lease.settle()).rejects.toMatchObject({ reason: 'unconfirmed-owner' });
    expect(await readFile(`${path}.brief-owner/owner.json`, 'utf8')).toContain('"ownerPid"');
    await rm(recovery);
    await Promise.all([lease.settle(), lease.settle()]);
    await lease.settle(); // completed cleanup is idempotent
    await expect(readFile(`${path}.brief-owner/owner.json`)).rejects.toMatchObject({ code: 'ENOENT' });
    const replacement = await owner.acquire(path, 'exclusive', new AbortController().signal);
    await replacement.settle();
  });

  it('recovers a WacliClient child after close even when its failed settlement loses the local lease', async () => {
    const path = await store();
    const { spawn } = await import('node:child_process');
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a', wait: async () => undefined });
    let child: ChildProcess | undefined;
    let childClosed: Promise<void> | undefined;
    let spawned!: () => void;
    const didSpawn = new Promise<void>((resolve) => {
      spawned = resolve;
    });
    const client = new WacliClient({
      binaryPath: '/test/wacli',
      storeDir: path,
      ownership: owner,
      spawnFn: () => {
        child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] });
        childClosed = new Promise<void>((resolve) => child!.once('close', () => resolve()));
        spawned();
        return child;
      },
    });
    const run = client.syncOnce();
    try {
      await didSpawn;
      const recovery = `${path}.brief-recovery`;
      await writeFile(
        recovery,
        JSON.stringify({ bootId: 'boot-a', ownerPid: process.pid, childPid: null, intent: false }),
      );
      child?.kill('SIGTERM');
      await expect(run).rejects.toMatchObject({ reason: 'unconfirmed-owner' });
      await rm(recovery);
      await owner.quiesce(path);
      const replacement = await owner.acquire(path, 'exclusive', new AbortController().signal);
      await replacement.settle();
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await childClosed;
    }
  });

  it('does not remove a replacement claim when an old closed lease retries settlement', async () => {
    const path = await store();
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a', wait: async () => undefined });
    const old = await owner.acquire(path, 'exclusive', new AbortController().signal);
    const recovery = `${path}.brief-recovery`;
    await writeFile(
      recovery,
      JSON.stringify({ bootId: 'boot-a', ownerPid: process.pid, childPid: null, intent: false }),
    );
    await expect(old.settle()).rejects.toMatchObject({ reason: 'unconfirmed-owner' });
    await rm(recovery);
    const replacement = await owner.acquire(path, 'exclusive', new AbortController().signal);
    const before = await readFile(`${path}.brief-owner/owner.json`, 'utf8');
    await old.settle();
    expect(await readFile(`${path}.brief-owner/owner.json`, 'utf8')).toBe(before);
    await replacement.settle();
  });

  it('waits for an admitted child binding before publishing closed-child proof', async () => {
    const path = await store();
    let entered!: () => void;
    let release!: () => void;
    const didEnter = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const mayWrite = new Promise<void>((resolve) => {
      release = resolve;
    });
    const owner = createWhatsappStoreOwnership({
      bootId: 'boot-a',
      beforeChildBindWrite: async () => {
        entered();
        await mayWrite;
      },
    } as Parameters<typeof createWhatsappStoreOwnership>[0]);
    const lease = await owner.acquire(path, 'exclusive', new AbortController().signal);
    await lease.recordLaunchIntent();
    const binding = lease.bindChild(process.pid);
    await Promise.race([
      didEnter,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('binding did not pause')), 100)),
    ]);
    let settled = false;
    const settlement = lease.settle().then(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    release();
    await Promise.all([binding, settlement]);
    await expect(readFile(`${path}.brief-owner/owner.json`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('counts lock-free downloads for release without serializing their bytes', async () => {
    const path = await store();
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a', ownerPid: process.pid, isAlive: () => true });
    const first = await owner.acquire(path, 'passive', new AbortController().signal);
    const second = await owner.acquire(path, 'passive', new AbortController().signal);
    await first.recordLaunchIntent();
    await second.recordLaunchIntent();
    let released = false;
    const quiet = owner.quiesce(path).then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    await first.settle();
    await second.settle();
    await quiet;
    expect(released).toBe(true);
  });

  it('keeps WacliClient ownership through the actual close event', async () => {
    const path = await store();
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a', ownerPid: process.pid, isAlive: () => true });
    let child: (ChildProcess & EventEmitter) | undefined;
    let spawned!: () => void;
    const didSpawn = new Promise<void>((resolve) => {
      spawned = resolve;
    });
    const client = new WacliClient({
      binaryPath: '/test/wacli',
      storeDir: path,
      ownership: owner,
      spawnFn: () => {
        child = new EventEmitter() as ChildProcess & EventEmitter;
        Object.assign(child, { pid: 202, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
        spawned();
        return child;
      },
    });
    const running = client.syncOnce();
    await didSpawn;
    expect(child).toBeDefined();
    let released = false;
    const quiet = owner.quiesce(path).then(() => {
      released = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(released).toBe(false);
    child!.emit('close', 0);
    await running;
    await quiet;
    expect(released).toBe(true);
  });

  it('keeps a returned PID-less child owned after error until its later close', async () => {
    const path = await store();
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a' });
    let child!: ChildProcess & EventEmitter;
    let spawned!: () => void;
    const didSpawn = new Promise<void>((resolve) => {
      spawned = resolve;
    });
    const client = new WacliClient({
      binaryPath: '/test/wacli',
      storeDir: path,
      ownership: owner,
      spawnFn: () => {
        child = new EventEmitter() as ChildProcess & EventEmitter;
        Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
        spawned();
        return child;
      },
    });
    let settled = false;
    const result = client.syncOnce().then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await didSpawn;
    child.emit('error', Object.assign(new Error('spawn failed'), { code: 'ENOENT' }));
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    let quiet = false;
    const quiescence = owner.quiesce(path).then(() => {
      quiet = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(quiet).toBe(false);
    child.emit('close', null);
    expect(await result).toMatchObject({ code: 'whatsapp-helper-missing' });
    await quiescence;
    expect(quiet).toBe(true);
  });

  it('does not settle a spawned child merely because stdin setup failed', async () => {
    const path = await store();
    const owner = createWhatsappStoreOwnership({ bootId: 'boot-a', ownerPid: process.pid, isAlive: () => true });
    let child!: ChildProcess & EventEmitter;
    let spawned!: () => void;
    const didSpawn = new Promise<void>((resolve) => {
      spawned = resolve;
    });
    const client = new WacliClient({
      binaryPath: '/test/wacli',
      storeDir: path,
      ownership: owner,
      spawnFn: () => {
        child = new EventEmitter() as ChildProcess & EventEmitter;
        Object.assign(child, {
          pid: 202,
          stdin: null,
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: () => true,
        });
        spawned();
        return child;
      },
    });
    const running = (client as unknown as { run(args: string[], options: object, body: string): Promise<unknown> }).run(
      ['--store', path, 'brief', 'execute'],
      {},
      '{}\n',
    );
    await didSpawn;
    let settled = false;
    void running
      .finally(() => {
        settled = true;
      })
      .catch(() => undefined);
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    child.emit('close', null);
    await expect(running).rejects.toThrow('whatsapp-helper-failed');
    await owner.quiesce(path);
  });

  it('leaves store deletion pending when child launch ownership is unconfirmed', async () => {
    const path = await store();
    await mkdir(path);
    await writeFile(join(path, 'keep'), 'source bytes');
    await mkdir(`${path}.brief-children`);
    await writeFile(`${path}.brief-children/unconfirmed.json`, '{');
    await expect(
      disposeStore({ binaryPath: '/test/wacli', storesRoot: join(path, '..') }, path, false),
    ).rejects.toBeInstanceOf(WhatsappOwnershipPendingError);
    expect(await readFile(join(path, 'keep'), 'utf8')).toBe('source bytes');
  });

  it('keeps a deleted store ID retired when an earlier waiter wakes after deletion', async () => {
    const path = await store();
    await mkdir(path);
    await writeFile(join(path, 'keep'), 'source bytes');
    const old = createWhatsappStoreOwnership();
    const lease = await old.acquire(path, 'exclusive', new AbortController().signal);
    let paused = true;
    const waits: Array<() => void> = [];
    const late = createWhatsappStoreOwnership({
      wait: () => (paused ? new Promise<void>((resolve) => waits.push(resolve)) : Promise.resolve()),
    });
    const waiting = late.acquire(path, 'exclusive', new AbortController().signal).then(
      (value) => ({ lease: value }),
      (error: unknown) => ({ error }),
    );
    for (let i = 0; i < 100 && !waits.length; i++) await new Promise<void>((resolve) => setTimeout(resolve, 5));
    expect(waits.length).toBeGreaterThan(0);
    const deletion = disposeStore({ binaryPath: '/test/wacli', storesRoot: join(path, '..') }, path, false);
    for (let i = 0; i < 100; i++) {
      if (
        await readFile(`${path}.brief-retiring`).then(
          () => true,
          () => false,
        )
      )
        break;
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    await lease.settle();
    await deletion;
    expect(
      await readFile(join(path, 'keep')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    paused = false;
    waits.splice(0).forEach((resolve) => resolve());
    const outcome = await waiting;
    if ('lease' in outcome) {
      await outcome.lease.settle();
      throw new Error('late helper acquired a deleted store');
    }
    expect(outcome.error).toMatchObject({ reason: 'store-retiring' });
  });
});
