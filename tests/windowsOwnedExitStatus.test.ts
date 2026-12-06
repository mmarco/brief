import { afterAll, beforeAll, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

const enabled = process.platform === 'win32' && process.arch === 'arm64';
const require = createRequire(import.meta.url);
let root: string | undefined, executable: string;
beforeAll(() => {
  if (!enabled) return;
  root = mkdtempSync(join(tmpdir(), 'brief-owned-exit-race-'));
  const source = join(root, 'exit-race.c');
  // This interposition exists only in the test binary. The production host has no test switch.
  const lines = [
    '#define WIN32_LEAN_AND_MEAN',
    '#define _WIN32_WINNT 0x0A00',
    '#include <windows.h>',
    '#include <stdio.h>',
    'static DWORD race_root_pid = 0;',
    'static DWORD WINAPI capture_root_thread(HANDLE thread) { race_root_pid = GetProcessIdOfThread(thread); return ResumeThread(thread); }',
    'static BOOL WINAPI query_after_root_exit(HANDLE job, JOBOBJECTINFOCLASS kind, LPVOID data, DWORD bytes, LPDWORD returned) {',
    '  if (kind == JobObjectBasicAccountingInformation) {',
    '    HANDLE child = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, race_root_pid);',
    '    if (!child) return FALSE;',
    '    wchar_t path[1024]; DWORD length = GetEnvironmentVariableW(L"BRIEF_EXIT_RACE_RELEASE", path, 1024);',
    '    if (!length || length >= 1024) { CloseHandle(child); return FALSE; }',
    '    HANDLE marker = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);',
    '    if (marker == INVALID_HANDLE_VALUE) { CloseHandle(child); return FALSE; }',
    '    CloseHandle(marker);',
    '    DWORD waited = WaitForSingleObject(child, 10000), code = 0;',
    '    BOOL exited = waited == WAIT_OBJECT_0 && GetExitCodeProcess(child, &code);',
    '    CloseHandle(child);',
    '    if (!exited) return FALSE;',
    '    fprintf(stderr, "race-root-exit=%lu\\n", code);',
    '    for (int attempt = 0; attempt < 10000; ++attempt) {',
    '      if (!QueryInformationJobObject(job, kind, data, bytes, returned)) return FALSE;',
    '      if (((JOBOBJECT_BASIC_ACCOUNTING_INFORMATION *)data)->ActiveProcesses == 0) return TRUE;',
    '      Sleep(1);',
    '    }',
    '    return FALSE;',
    '  }',
    '  return QueryInformationJobObject(job, kind, data, bytes, returned);',
    '}',
    '#define QueryInformationJobObject query_after_root_exit',
    '#define ResumeThread capture_root_thread',
    '#include "' + resolve('src/native/windows-process-host/host.c').replaceAll('\\', '/') + '"',
  ];
  writeFileSync(source, lines.join('\n'));
  const { compilerEnvironment } = require('../scripts/windows/sqlite-vec-compile.cjs');
  const pin = require('../resources/sqlite-vec.lock.json');
  const { compiler, env } = compilerEnvironment(pin);
  executable = join(root, 'exit-race.exe');
  const built = spawnSync(
    compiler,
    [
      '/O2',
      '/MT',
      '/W4',
      '/std:c11',
      '/D_CRT_SECURE_NO_WARNINGS',
      source,
      '/Fo' + join(root, 'exit-race.obj'),
      '/Fe' + executable,
      '/link',
      '/MACHINE:ARM64',
      '/Brepro',
      '/INCREMENTAL:NO',
    ],
    { cwd: root, env, shell: false, windowsHide: true, encoding: 'utf8' },
  );
  if (built.error || built.status !== 0) throw Error('test host build failed: ' + built.stdout + built.stderr);
  expect(require('../scripts/windows/native-artifact.cjs').requireArm64(executable).arch).toBe('arm64');
}, 30000);
afterAll(() => {
  if (!root) return;
  const inside = relative(realpathSync.native(tmpdir()), realpathSync.native(root));
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw Error('unsafe fixture cleanup');
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
});

it.skipIf(!enabled).each([0, 23, 127])(
  'returns the actual root exit %s when the job empties after the liveness probe',
  async (code) => {
    const sockets = new Set<Socket>();
    let status = '';
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('data', (bytes) => {
        status += bytes.toString('ascii');
        if (status.includes('\n')) socket.end('A');
      });
    });
    const pipe = '\\\\.\\pipe\\BriefOwned-' + randomUUID();
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen({ path: pipe, readableAll: false, writableAll: false }, ready);
    });
    const release = join(root!, 'release-' + code);
    const program =
      'const fs=require("node:fs");setInterval(()=>{if(fs.existsSync(process.argv[1]))process.exit(Number(process.argv[2]))},10);';
    const child = spawn(
      executable,
      [
        'Local\\BriefOwned-' + randomUUID(),
        String(process.pid),
        pipe,
        process.execPath,
        '-e',
        program,
        release,
        String(code),
      ],
      {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          SystemRoot: process.env.SystemRoot,
          WINDIR: process.env.WINDIR,
          PATH: join(process.env.SystemRoot!, 'System32'),
          BRIEF_EXIT_RACE_RELEASE: release,
        },
      },
    );
    child.stdout.resume();
    let diagnostic = '';
    child.stderr.on('data', (bytes: Buffer) => {
      diagnostic = (diagnostic + bytes.toString()).slice(-2048);
    });
    const ended = new Promise<number | null>((done, reject) => {
      child.once('error', reject);
      child.once('close', done);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    try {
      const exit = await ended;
      expect(diagnostic, 'exit=' + exit + '; status=' + status).toContain('race-root-exit=' + code);
      expect(status.trim()).toBe('EXIT ' + code);
      expect(exit).toBe(code);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await ended;
      }
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
  20000,
);
