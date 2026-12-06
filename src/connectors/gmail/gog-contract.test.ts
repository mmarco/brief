/** Checks installed helper syntax without OAuth, Google requests or user gog state. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOG_ENABLED_COMMANDS } from './gog-client';
import { SENT_READ_FLAGS, WRITER_FLAGS } from './gog-writer';

interface Command {
  name: string;
  flags: Array<{ name: string; help?: string }>;
  subcommands?: Command[];
}
interface Schema {
  build: string;
  command: Command;
}
function command(root: Command, path: string[]): Command {
  let current = root;
  for (const name of path) {
    const next = current.subcommands?.find((c) => c.name === name);
    if (!next) throw new Error(`Missing gog command: ${path.join('.')}`);
    current = next;
  }
  return current;
}
describe('pinned gog command contract', () => {
  it('supports existing Gmail read and compose syntax without OAuth', () => {
    const home = mkdtempSync(join(tmpdir(), 'brief-gog-schema-'));
    try {
      const binary = resolve(process.platform === 'win32' ? 'resources/gog/gog.exe' : 'resources/gog/gog');
      const schema = JSON.parse(
        execFileSync(binary, ['schema', '--json'], {
          env: { PATH: process.env.PATH, HOME: home, GOG_HOME: home },
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        }),
      ) as Schema;
      const lock = JSON.parse(readFileSync('gog.lock.json', 'utf8')) as { version: string };
      expect(schema.build).toContain(lock.version);
      for (const [path, required] of [
        [
          ['gmail', 'messages', 'search'],
          ['page', 'full', 'body-format', 'max'],
        ],
        [['gmail', 'raw'], ['format']],
        [['gmail', 'attachment'], ['out']],
        [['api', 'call'], ['params']],
      ] as const) {
        const flags = command(schema.command, [...path]).flags.map((f) => f.name);
        for (const flag of [...required, 'readonly', 'gmail-no-send', 'no-input', 'enable-commands-exact'])
          expect(flags).toContain(flag);
        expect(flags).not.toContain('cursor');
      }
      for (const [operation, required] of [
        ['create', ['to', 'cc', 'bcc', 'subject', 'body-file', 'body-html-file', 'attach']],
        [
          'update',
          ['to', 'cc', 'bcc', 'subject', 'body-file', 'body-html-file', 'attach', 'clear-attachments', 'quote'],
        ],
        ['reply', ['to', 'cc', 'bcc', 'subject', 'body-file', 'body-html-file', 'attach', 'no-quote']],
        ['forward', ['to', 'cc', 'bcc', 'note-file', 'skip-attachments']],
        ['get', ['download']],
        ['list', ['max', 'page']],
        ['send', ['force']],
        ['delete', ['force']],
      ] as const) {
        const flags = command(schema.command, ['gmail', 'drafts', operation]).flags;
        for (const name of [...required, 'json', 'no-input', 'enable-commands-exact'])
          expect(
            flags.map((f) => f.name),
            operation,
          ).toContain(name);
        for (const name of ['body-file', 'body-html-file', 'note-file']) {
          const flag = flags.find((f) => f.name === name);
          if (flag) expect(flag.help, operation + ' ' + name).toMatch(/stdin/i);
        }
      }
      expect(() =>
        execFileSync(binary, ['gmail', 'messages', 'search', 'fixture', '--cursor', 'x'], {
          env: { PATH: process.env.PATH, HOME: home, GOG_HOME: home },
          stdio: 'pipe',
        }),
      ).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  // Value: protects=the compose send check's exact argv parses under the pinned helper; fails_when=a flag or format the real gog refuses reaches the writer (2026-12-04 fixture bug); why_new=the sent read is a new argv; seam=the real resources/gog binary, no account, so it stops before any Google request
  it('accepts the send check argv: gmail raw <id> --format metadata under the sent-read flags', () => {
    const home = mkdtempSync(join(tmpdir(), 'brief-gog-sent-read-'));
    try {
      const binary = resolve(process.platform === 'win32' ? 'resources/gog/gog.exe' : 'resources/gog/gog');
      const invoke = (format: string, flags: readonly string[]) =>
        spawnSync(binary, ['gmail', 'raw', 'brief-contract-missing', '--format', format, ...flags], {
          env: { PATH: process.env.PATH, HOME: home, GOG_HOME: home },
          encoding: 'utf8',
          timeout: 10_000,
        });
      // Parsing passed: the helper stops at the missing account, before any request.
      const accepted = invoke('metadata', SENT_READ_FLAGS);
      expect(accepted.status).toBe(2);
      expect(accepted.stderr).toMatch(/missing --account/);
      expect(invoke('bogus', SENT_READ_FLAGS).stderr).toMatch(/invalid --format/);
      expect(invoke('metadata', WRITER_FLAGS).stderr).toMatch(/command "gmail raw" is not enabled/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it('has only exact read commands; the Discovery bridge does not imply write permission', () => {
    expect([...GOG_ENABLED_COMMANDS]).toEqual([
      'gmail.messages.search',
      'gmail.raw',
      'api.call',
      'api.gmail.users.getprofile',
      'api.gmail.users.history.list',
      'api.gmail.users.messages.list',
      'api.gmail.users.threads.list',
      'gmail.attachment',
    ]);
  });
});
