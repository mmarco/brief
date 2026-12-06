import { it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import { findMessagesDirs, buildEmlxIndex } from './emlx';
vi.mock('node:fs', async (original) => {
  const real = await original<typeof fs>();
  return { ...real, readdirSync: vi.fn(real.readdirSync) };
});
afterEach(() => vi.mocked(fs.readdirSync).mockReset());
for (const code of ['EPERM', 'EACCES'])
  it(`propagates ${code} during scoped Mail discovery`, () => {
    vi.mocked(fs.readdirSync).mockImplementation(() => {
      throw Object.assign(new Error(code), { code });
    });
    expect(() => findMessagesDirs('/fixture', true)).toThrow(code);
    expect(() =>
      buildEmlxIndex({ mailRoot: '/fixture', mailboxUrls: ['imap://A/Inbox'], strictPermissions: true }),
    ).toThrow(code);
  });
it('keeps absent resources distinct from permission denial', () => {
  vi.mocked(fs.readdirSync).mockImplementation(() => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  });
  expect(findMessagesDirs('/fixture', true)).toEqual([]);
});
