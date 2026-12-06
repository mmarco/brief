import { expect, it } from 'vitest';
import { gmailOperation, safeGmailDiagnostic } from './gmailDiagnostics';
const valid = { status: 429, exitCode: 7, operation: 'getProfile', reason: 'rate-limit', attempts: 6, retryAfterMs: 0 };
it('reconstructs closed transport facts without extra provider fields', () => {
  expect(safeGmailDiagnostic({ ...valid, body: 'private', token: 'secret' })).toEqual(valid);
  expect(gmailOperation('getMessage (private-id)')).toBe('getMessage');
  expect(gmailOperation('private-operation')).toBe('unknown');
});
it.each([
  { status: NaN },
  { status: 99 },
  { status: 600 },
  { status: 429.2 },
  { exitCode: '7' },
  { exitCode: Infinity },
  { operation: 'private' },
  { reason: 'private' },
  { attempts: -1 },
  { attempts: 65 },
  { attempts: 1.5 },
  { retryAfterMs: -1 },
  { retryAfterMs: Infinity },
  { retryAfterMs: 86400001 },
])('rejects malformed diagnostic %j', (invalid) => {
  expect(safeGmailDiagnostic({ ...valid, ...invalid })).toBeUndefined();
});

it('identifies source-read API commands without exposing arguments', () => {
  expect(
    gmailOperation('source-read', ['api', 'call', 'gmail', 'v1', 'users.messages.get', '--params', 'private']),
  ).toBe('messages.get');
  expect(gmailOperation('source-read', ['api', 'call', 'gmail', 'v1', 'users.history.list'])).toBe('listHistory');
});

it.each([
  [['gmail', 'raw', 'private-id'], 'messages.get'],
  [['gmail', 'attachment', 'private-id', 'private-part'], 'getAttachment'],
] as const)('identifies closed helper operations without message or file identifiers', (args, operation) => {
  expect(gmailOperation('source-read', args)).toBe(operation);
});
