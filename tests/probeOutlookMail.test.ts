/**
 * The Outlook Mail probe (scripts/probe-outlook-mail.ts, add-microsoft-outlook-mail task 4.4): it signs in to a
 * REAL Microsoft account, so `npm test` never runs it. These tests cover what it may write (shapes, never values)
 * and that it refuses to start without its gate flag and a client id, before any sign-in or network call.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  deltaPageSizeOf,
  labelOf,
  linkCheckOf,
  linkFacts,
  probeRefusal,
  redactShape,
  withDeltaPageSize,
} from '../scripts/probe-outlook-mail';

// Value: protects=the fixture file the probe writes carries keys and types only, never a subject, address or header
// value, and answers design.md's open question (duplicate headers); fails_when=a primitive or a header name leaks
// into the output, or duplicateNames is missing; why_new=task 4.4; seam=redactShape
describe('redactShape', () => {
  it('keeps keys and types, never values', () => {
    const out = JSON.stringify(
      redactShape({
        subject: 'Salary review',
        from: { emailAddress: { address: 'ana@contoso.com' } },
        internetMessageHeaders: [
          { name: 'Received', value: 'x' },
          { name: 'Received', value: 'y' },
        ],
        isRead: true,
        size: 12,
      }),
    );
    expect(out).not.toMatch(/Salary|ana@|Received"|x"|y"/);
    expect(JSON.parse(out)).toEqual({
      subject: 'string',
      from: { emailAddress: { address: 'string' } },
      internetMessageHeaders: { arrayOf: { name: 'string', value: 'string' }, length: 2, duplicateNames: true },
      isRead: 'boolean',
      size: 'number',
    });
  });

  it('reports headers without repeats, null, and an empty list', () => {
    expect(
      redactShape({
        internetMessageHeaders: [
          { name: 'Received', value: 'x' },
          { name: 'Subject', value: 'y' },
        ],
        mail: null,
        value: [],
      }),
    ).toEqual({
      internetMessageHeaders: { arrayOf: { name: 'string', value: 'string' }, length: 2, duplicateNames: false },
      mail: 'null',
      value: { arrayOf: null, length: 0 },
    });
  });

  it('folds an object with any value-shaped key into mapOf, keeping Graph property and annotation names', () => {
    const shape = redactShape({
      '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/x',
      '@removed': { reason: 'deleted' },
      parentFolderId: 'AAMk',
      byAddress: { 'ana@contoso.com': { count: 3 }, 'bo@contoso.com': { count: 1 } },
    });
    expect(JSON.stringify(shape)).not.toMatch(/ana@|bo@|contoso/);
    expect(shape).toEqual({
      '@odata.nextLink': 'string',
      '@removed': { reason: 'string' },
      parentFolderId: 'string',
      byAddress: { mapOf: { count: 'number' } },
    });
  });

  it('counts header names case-insensitively', () => {
    const shape = redactShape({
      internetMessageHeaders: [
        { name: 'Received', value: 'x' },
        { name: 'received', value: 'y' },
      ],
    }) as { internetMessageHeaders: { duplicateNames: boolean } };
    expect(shape.internetMessageHeaders.duplicateNames).toBe(true);
  });
});

// Value: protects=the file names operations, never URLs (which carry ids), and the probe reads one small delta page
// without losing immutable ids; fails_when=an id-bearing path is written as a label, or the Prefer rewrite drops
// IdType="ImmutableId" or changes anything but maxpagesize; why_new=task 4.4 review; seam=labelOf, withDeltaPageSize
describe('the recording fetch', () => {
  const root = 'https://graph.microsoft.com/v1.0';

  it('labels each operation with a fixed word, never its ids', () => {
    expect(labelOf(`${root}/me?$select=id`)).toBe('me');
    expect(labelOf(`${root}/me/mailFolders?$top=100`)).toBe('mailFolders');
    expect(labelOf(`${root}/me/mailFolders/inbox?$select=id`)).toBe('wellKnownFolder');
    expect(labelOf(`${root}/me/mailFolders/AAMkAD%3D/childFolders`)).toBe('childFolders');
    expect(labelOf(`${root}/me/mailFolders/AAMkAD%3D/messages/delta?$select=id`)).toBe('messageDelta');
    expect(labelOf(`${root}/me/messages/AAMkAGI2%3D?$select=id`)).toBe('message');
    expect(labelOf(`${root}/me/messages/AAMkAGI2%3D/attachments`)).toBe('attachments');
    expect(labelOf(`${root}/me/messages/AAMkAGI2%3D/attachments/AAMkAtt`)).toBe('attachment');
    expect(labelOf(`${root}/me/messages/AAMkAGI2%3D/attachments/AAMkAtt/$value`)).toBe('attachmentContent');
    expect(labelOf(`${root}/me/events/AAMkEv`)).toBe('other');
  });

  it("labels Microsoft's own link forms (OData key, lowercase names) the same way", () => {
    expect(labelOf(`${root}/me/mailfolders('AAMkAD%3D')/messages/delta?$skiptoken=s`)).toBe('messageDelta');
    expect(labelOf(`${root}/me/mailFolders('AAMkAD')/childFolders?$skip=100`)).toBe('childFolders');
    expect(labelOf(`${root}/me/mailfolders?$skip=100`)).toBe('mailFolders');
  });

  it('records whether each returned link passes the guard, as booleans only (R1-C1)', () => {
    const facts = linkFacts({
      value: [],
      '@odata.nextLink': `${root}/me/mailfolders('AAMkAD')/messages/delta?$skiptoken=secret-token`,
      '@odata.deltaLink': 'https://evil.example/v1.0/me/x?$deltatoken=secret-token',
    });
    expect(facts).toEqual({ nextLink: { allowed: true }, deltaLink: { allowed: false } });
    expect(JSON.stringify(facts)).not.toMatch(/secret|AAMk|evil|graph/);
    expect(linkFacts({ value: [] })).toEqual({});
    expect(linkFacts(null)).toEqual({});
    expect(linkFacts({ '@odata.nextLink': 42 })).toEqual({});
  });

  it('reports a link kind Microsoft never returned as not-seen, never as allowed', () => {
    expect(linkCheckOf([{ nextLink: { allowed: true } }, {}])).toEqual({ nextLink: 'allowed', deltaLink: 'not-seen' });
    expect(linkCheckOf([{ nextLink: { allowed: true }, deltaLink: { allowed: true } }])).toEqual({
      nextLink: 'allowed',
      deltaLink: 'allowed',
    });
    expect(linkCheckOf([{ nextLink: { allowed: true } }, { nextLink: { allowed: false } }]).nextLink).toBe('refused');
    expect(linkCheckOf([])).toEqual({ nextLink: 'not-seen', deltaLink: 'not-seen' });
  });

  it('lowers only the delta page size and keeps immutable ids', () => {
    expect(withDeltaPageSize('odata.maxpagesize=50, IdType="ImmutableId"', 5)).toBe(
      'odata.maxpagesize=5, IdType="ImmutableId"',
    );
    expect(withDeltaPageSize('IdType="ImmutableId"', 5)).toBe('IdType="ImmutableId"');
  });
});

// Value: protects=a quiet Inbox can still exercise Microsoft's real nextLink (a page smaller than its messages);
// fails_when=the option is ignored or accepts a size Graph would not page with; why_new=real-account check 14.2;
// seam=deltaPageSizeOf
describe('the delta page size', () => {
  it('defaults to 5 and takes --delta-page-size=1 to 50', () => {
    expect(deltaPageSizeOf(['--yes-real-account'])).toBe(5);
    expect(deltaPageSizeOf(['--yes-real-account', '--delta-page-size=1'])).toBe(1);
    expect(deltaPageSizeOf(['--delta-page-size=50'])).toBe(50);
    for (const bad of ['0', '51', '2.5', 'x', ''])
      expect(() => deltaPageSizeOf([`--delta-page-size=${bad}`])).toThrow();
  });
});

// Value: protects=the probe never signs in by accident (it opens a real Microsoft sign-in and reads real mail);
// fails_when=the gate flag or the client id check is dropped or moved after sign-in; why_new=task 4.4;
// seam=probeRefusal and the script run as the entry module
describe('the probe refuses to start', () => {
  it('without the gate flag, then without a client id', () => {
    expect(probeRefusal([], 'client')).toMatch(/--yes-real-account/);
    expect(probeRefusal(['--yes-real-account'], undefined)).toMatch(/BRIEF_MICROSOFT_CLIENT_ID/);
    expect(probeRefusal(['--yes-real-account'], '')).toMatch(/BRIEF_MICROSOFT_CLIENT_ID/);
    expect(probeRefusal(['--yes-real-account'], 'client')).toBeNull();
  });

  const viteNode = resolve('node_modules', 'vite-node', 'vite-node.mjs');
  const probe = resolve('scripts', 'probe-outlook-mail.ts');
  // A child outside Vitest whose client id is set EMPTY: process.loadEnvFile fills only missing keys, so a .env
  // holding a real client id cannot reach the child, and neither refusal can turn into a sign-in.
  const run = (args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-outlook-probe-'));
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')));
      return spawnSync(process.execPath, [viteNode, '--script', probe, ...args], {
        cwd: resolve('.'),
        env: {
          ...env,
          HOME: dir,
          USERPROFILE: dir,
          APPDATA: join(dir, 'AppData', 'Roaming'),
          LOCALAPPDATA: join(dir, 'AppData', 'Local'),
          BRIEF_MICROSOFT_CLIENT_ID: '',
        },
        encoding: 'utf8',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('as a script without --yes-real-account', () => {
    const child = run([]);
    expect(child.status).toBe(2);
    expect(child.stderr).toContain('--yes-real-account');
    expect(child.stdout).toBe('');
  }, 60_000);

  it('as a script without BRIEF_MICROSOFT_CLIENT_ID', () => {
    const child = run(['--yes-real-account']);
    expect(child.status).toBe(2);
    expect(child.stderr).toContain('BRIEF_MICROSOFT_CLIENT_ID');
    expect(child.stdout).toBe('');
  }, 60_000);
});
