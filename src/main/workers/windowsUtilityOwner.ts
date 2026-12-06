import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { hostPath, workerBootstrapPath } from '../../shared/node/ownedProcess';
import type { ForkFn, ForkOptions, WorkerHandle } from './utility-process-types';

/** The guardian owns the whole utility tree; exit is emitted only after its job is empty. */
export function forkOwnedUtility(workerPath: string, options: ForkOptions, fork: ForkFn): WorkerHandle {
  const event = 'Local\\BriefOwned-' + randomUUID();
  const job = 'Local\\BriefJob-' + randomUUID();
  const started = 'Local\\BriefStarted-' + randomUUID();
  const host = hostPath();
  const owner = new EventEmitter();
  const stdout = new PassThrough(),
    stderr = new PassThrough();
  let raw: WorkerHandle | undefined;
  let rawCode: number | undefined;
  let guardCode: number | undefined;
  let stopping = false,
    settled = false,
    ready = false;
  const pending: unknown[] = [];
  const guardian = spawn(host, ['--guard', job, event, started, String(process.pid)], {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const settle = (): void => {
    if (settled || guardCode === undefined || (raw && rawCode === undefined)) return;
    settled = true;
    clearTimeout(startup);
    pending.length = 0;
    stdout.end();
    stderr.end();
    owner.emit('exit', rawCode ?? guardCode);
  };
  let cancellation: Promise<void> | undefined;
  const stop = (): void => {
    stopping = true;
    cancellation ??= new Promise<void>((resolve) => {
      if (guardCode !== undefined) {
        resolve();
        return;
      }
      const control = spawn(host, ['--cancel', event], { shell: false, windowsHide: true, stdio: 'ignore' });
      control.on('error', () => {
        guardian.kill('SIGKILL');
      });
      control.once('close', (code) => {
        if (code !== 0 && guardCode === undefined) guardian.kill('SIGKILL');
        resolve();
      });
    });
  };
  const startup = setTimeout(() => {
    stderr.write('owned-worker-startup-timeout\n');
    stop();
  }, 10000);
  startup.unref();
  let greeting = '';
  guardian.stdout.on('data', (chunk: Buffer) => {
    if (ready || settled) return;
    greeting += chunk.toString('ascii');
    if (greeting.length > 64) {
      stop();
      return;
    }
    if (!greeting.includes('\n')) return;
    if (greeting.replace(/\r\n/g, '\n') !== 'READY\n') {
      stop();
      return;
    }
    ready = true;
    clearTimeout(startup);
    if (stopping) return;
    try {
      raw = fork(workerBootstrapPath(), {
        ...options,
        env: {
          ...(options.env ?? process.env),
          BRIEF_WINDOWS_WORKER_ENTRY: workerPath,
          BRIEF_WINDOWS_PROCESS_HOST: host,
          BRIEF_WINDOWS_JOB_NAME: job,
          BRIEF_WINDOWS_STARTED_EVENT: started,
        },
      });
      raw.stdout?.on('data', (chunk) => {
        if (!settled) stdout.write(chunk);
      });
      raw.stderr?.on('data', (chunk) => {
        if (!settled) stderr.write(chunk);
      });
      raw.on('message', (message) => {
        if (!settled) owner.emit('message', message);
      });
      raw.on('exit', (code) => {
        rawCode = code;
        stop();
        settle();
      });
      for (const message of pending.splice(0)) raw.postMessage(message);
    } catch {
      rawCode = 127;
      stderr.write('owned-worker-fork-failed\n');
      stop();
    }
  });
  guardian.stderr.on('data', (chunk: Buffer) => {
    if (!settled) stderr.write(chunk);
  });
  guardian.on('error', () => {
    stderr.write('owned-worker-guardian-unavailable\n');
  });
  guardian.once('close', (code) => {
    guardCode = code ?? 127;
    settle();
  });
  return {
    stdout,
    stderr,
    postMessage: (message) => {
      if (settled || stopping) return;
      if (raw) raw.postMessage(message);
      else pending.push(message);
    },
    on: (event, callback) => {
      owner.on(event, callback);
    },
    kill: () => {
      stop();
      return true;
    },
  };
}
