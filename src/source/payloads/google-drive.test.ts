import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateGoogleDrivePayload } from './google-drive';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture as a file with a size, two owners and its folder. */
const full = variant(fixturePayload('f1', 'google-drive'), (d) => {
  d.size = 2048;
  d.ownerNames.push('Second Owner');
  d.ownerEmails.push('second@example.test');
  d.parentIds = ['folder-1'];
  d.parentNames = ['Projects'];
});
const check = (edit: Edit): string | null => refusal(() => validateGoogleDrivePayload(variant(full, edit)));

describe('validateGoogleDrivePayload', () => {
  it('accepts the acceptance fixture and a file with owners and a folder', () => {
    expect(refusal(() => validateGoogleDrivePayload(variant(fixturePayload('f1', 'google-drive'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it('accepts a file with no description, dates, size or link', () => {
    const bare: Edit = (d) =>
      Object.assign(d, { description: null, createdAt: null, modifiedAt: null, size: null, webViewLink: null });
    expect(check(bare)).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a file without an id', (d) => (d.fileId = ''), 'empty-key'],
    ['a native key of another file', (d) => (d.fileId = 'f2'), 'google-drive-native-key-mismatch'],
    ['a file without a mime type', (d) => (d.mimeType = null), 'invalid-text'],
    ['a description that is not text', (d) => (d.description = 1), 'invalid-text'],
    ['owner names that are not a list', (d) => (d.ownerNames = 'Fixture Owner'), 'invalid-list'],
    ['an owner email that is not text', (d) => (d.ownerEmails = [null]), 'invalid-text'],
    ['parent ids that are not a list', (d) => delete d.parentIds, 'invalid-list'],
    ['a parent name that is not text', (d) => (d.parentNames = [1]), 'invalid-text'],
    ['a creation date that is not an integer', (d) => (d.createdAt = '2026-09-01'), 'invalid-date'],
    ['a modification date that is not an integer', (d) => (d.modifiedAt = 1.5), 'invalid-date'],
    ['a negative size', (d) => (d.size = -1), 'invalid-google-drive-size'],
    ['a size given as text', (d) => (d.size = '2048'), 'invalid-google-drive-size'],
    ['a link that is not text', (d) => (d.webViewLink = {}), 'invalid-text'],
    ['a stored body', (d) => (d.body = 'file contents'), 'google-drive-body-forbidden'],
    ['a body marked downloaded', (d) => (d.bodyStatus = 'ok'), 'google-drive-body-forbidden'],
    ['an HTML body', (d) => (d.bodyFormat = 'html'), 'google-drive-body-forbidden'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});

// complete-uat-ws05-search-drive D6 (REV-17/18): read text is the only body, bound to the version it was read from.
describe('read text', () => {
  const read: Edit = (d) =>
    Object.assign(d, {
      providerRevision: '7',
      readProviderRevision: '7',
      readAt: 1_790_000_000_000,
      body: 'The budget review is on Friday.',
      bodyStatus: 'ok',
    });

  it('body accepted for matching read revision', () => {
    expect(check(read)).toBeNull();
    expect(check((d) => (read(d), (d.bodyStatus = 'partial')))).toBeNull();
  });

  it('body refused without matching read revision', () => {
    expect(check((d) => (read(d), delete d.readProviderRevision))).toBe('google-drive-body-forbidden');
    expect(check((d) => (read(d), (d.readProviderRevision = '6')))).toBe('google-drive-read-revision-mismatch');
    expect(check((d) => (read(d), (d.bodyStatus = 'not-downloaded')))).toBe('google-drive-read-status');
    expect(check((d) => (read(d), delete d.readAt))).toBe('invalid-date');
  });
});
