'use strict';
// Join the main-owned job before loading any real worker module or source driver.
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const entry = process.env.BRIEF_WINDOWS_WORKER_ENTRY;
const host = process.env.BRIEF_WINDOWS_PROCESS_HOST;
const job = process.env.BRIEF_WINDOWS_JOB_NAME;
const started = process.env.BRIEF_WINDOWS_STARTED_EVENT;
if (!entry || !host || !job || !started) throw new Error('owned-worker-bootstrap-missing');
execFileSync(host, ['--join', job, started, String(process.pid)], { shell: false, windowsHide: true, stdio: 'pipe' });
for (const name of [
  'BRIEF_WINDOWS_WORKER_ENTRY',
  'BRIEF_WINDOWS_PROCESS_HOST',
  'BRIEF_WINDOWS_JOB_NAME',
  'BRIEF_WINDOWS_STARTED_EVENT',
])
  delete process.env[name];
void import(pathToFileURL(entry).href).catch(() => {
  console.error('owned-worker-entry-failed');
  process.exit(127);
});
