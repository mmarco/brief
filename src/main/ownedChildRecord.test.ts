import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOwnedChildRecord, type OwnedChildRecordDeps } from './ownedChildRecord';

const BINARY = '/Applications/Brief.app/Contents/Resources/ollama/ollama';

let userData: string;
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'brief-owned-record-'));
});
afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
});

const recordPath = (): string => join(userData, 'run', 'ollama.json');
function writeRecord(pid: number, binaryPath = BINARY): void {
  mkdirSync(join(userData, 'run'), { recursive: true });
  writeFileSync(recordPath(), JSON.stringify({ pid, binaryPath, startedAt: 1 }));
}

/** A fake process table: the test decides which pids live, what each runs, and how each answers a signal. */
function processes(table: Record<number, { command: string; diesOn?: NodeJS.Signals[] }>) {
  const alive = new Set(Object.keys(table).map(Number));
  const signals: [number, NodeJS.Signals][] = [];
  const deps: Pick<OwnedChildRecordDeps, 'isAlive' | 'commandOf' | 'kill' | 'graceMs' | 'pollMs'> = {
    isAlive: (pid) => alive.has(pid),
    commandOf: (pid) => (alive.has(pid) ? (table[pid]?.command ?? null) : null),
    kill: (pid, signal) => {
      signals.push([pid, signal]);
      if ((table[pid]?.diesOn ?? ['SIGTERM', 'SIGKILL']).includes(signal)) alive.delete(pid);
    },
    graceMs: 30,
    pollMs: 2,
  };
  return { deps, signals, alive };
}

// Value: protects=self-contained-mac-install "Brief never signals a process it did not start" while a crash or force
// quit leaves no runtime behind; fails_when=an orphan of an earlier run survives, or a reused pid running something
// else is signalled; seam=createOwnedChildRecord
describe('createOwnedChildRecord', () => {
  it('ends a live orphan Brief started (same binary) and removes its record', async () => {
    writeRecord(7001);
    const p = processes({ 7001: { command: BINARY } });
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(record.reap()).resolves.toBe('killed');
    expect(p.signals).toEqual([[7001, 'SIGTERM']]);
    expect(existsSync(recordPath())).toBe(false);
  });

  it('escalates to SIGKILL when the orphan ignores SIGTERM past the deadline', async () => {
    writeRecord(7002);
    const p = processes({ 7002: { command: BINARY, diesOn: ['SIGKILL'] } });
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(record.reap()).resolves.toBe('killed');
    expect(p.signals).toEqual([
      [7002, 'SIGTERM'],
      [7002, 'SIGKILL'],
    ]);
    expect(existsSync(recordPath())).toBe(false);
  });

  it('never signals a reused pid that runs a different command; the stale record is removed', async () => {
    writeRecord(7003);
    const p = processes({ 7003: { command: '/opt/homebrew/opt/ollama/bin/ollama' } });
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(record.reap()).resolves.toBe('cleared');
    expect(p.signals).toEqual([]);
    expect(p.alive.has(7003)).toBe(true);
    expect(existsSync(recordPath())).toBe(false);
  });

  it('a record whose binary differs from this build is not trusted either', async () => {
    writeRecord(7004, '/Old/Brief.app/Contents/Resources/ollama/ollama');
    const p = processes({ 7004: { command: '/Old/Brief.app/Contents/Resources/ollama/ollama' } });
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(record.reap()).resolves.toBe('cleared');
    expect(p.signals).toEqual([]);
  });

  it('a dead pid only clears its record', async () => {
    writeRecord(7005);
    const p = processes({});
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(record.reap()).resolves.toBe('cleared');
    expect(p.signals).toEqual([]);
    expect(existsSync(recordPath())).toBe(false);
  });

  it('with no record there is nothing to do; an unreadable record is removed without signalling', async () => {
    const p = processes({});
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(record.reap()).resolves.toBe('none');
    mkdirSync(join(userData, 'run'), { recursive: true });
    writeFileSync(recordPath(), '{not json');
    const again = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    await expect(again.reap()).resolves.toBe('cleared');
    expect(p.signals).toEqual([]);
  });

  it('records a spawned child and removes the record when it exits', () => {
    const p = processes({});
    const record = createOwnedChildRecord({
      userData,
      name: 'ollama',
      binaryPath: BINARY,
      ...p.deps,
      now: () => 1234,
    });
    const child = Object.assign(new EventEmitter(), { pid: 8001 });
    record.track(child);
    expect(JSON.parse(readFileSync(recordPath(), 'utf8'))).toEqual({ pid: 8001, binaryPath: BINARY, startedAt: 1234 });
    child.emit('exit', 0, null);
    expect(existsSync(recordPath())).toBe(false);
  });

  it('never reaps a child it tracked in this run', async () => {
    const p = processes({ 8002: { command: BINARY } });
    const record = createOwnedChildRecord({ userData, name: 'ollama', binaryPath: BINARY, ...p.deps });
    record.track(Object.assign(new EventEmitter(), { pid: 8002 }));
    await expect(record.reap()).resolves.toBe('none');
    expect(p.signals).toEqual([]);
    expect(existsSync(recordPath())).toBe(true);
  });
});
