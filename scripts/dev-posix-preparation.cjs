'use strict';
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

// Preparation owns a new process group. Do not apply this to LaunchServices/dev-server lifetimes.
async function runPosixPreparation(plan, { signal } = {}, ports = {}) {
  if (signal?.aborted) return 130;
  const spawnProcess = ports.spawn || spawn;
  const kill = ports.kill || process.kill.bind(process);
  const sleep = ports.sleep || ((ms) => delay(ms));
  const child = spawnProcess(plan.file, plan.args, {
    cwd: plan.cwd,
    env: plan.env,
    shell: false,
    detached: true,
    stdio: 'inherit',
    windowsHide: true,
  });
  const group = child.pid && child.pid > 1 ? -child.pid : undefined;
  const alive = () => {
    if (group === undefined) return false;
    try {
      kill(group, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  };
  const send = (name) => {
    if (group === undefined) return;
    try {
      kill(group, name);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  let stopping;
  const stop = () => {
    stopping ??= (async () => {
      if (!alive()) return;
      send('SIGTERM');
      for (let i = 0; i < 40 && alive(); i++) await sleep(50);
      if (alive()) send('SIGKILL');
      // A parent close alone is not settlement: retain preparation ownership until its group is gone.
      while (alive()) await sleep(50);
    })();
    return stopping;
  };
  let stopError;
  const abort = () => {
    void stop().catch((error) => {
      stopError = error;
    });
  };
  return new Promise((resolve, reject) => {
    let failed = false;
    child.on('error', (error) => {
      failed = true;
      console.error('[dev] ' + error.message);
    });
    child.once('close', (code, childSignal) => {
      signal?.removeEventListener('abort', abort);
      void stop().then(() => {
        if (stopError) reject(stopError);
        else resolve(failed ? 1 : signal?.aborted || childSignal ? 130 : (code ?? 1));
      }, reject);
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

module.exports = { runPosixPreparation };
