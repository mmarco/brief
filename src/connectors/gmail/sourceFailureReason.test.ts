import { it, expect } from 'vitest';
import { sourceFailureReason } from './gog-client';
it('retains only closed diagnostic categories from provider failures', () => {
  expect(sourceFailureReason({ error: { message: 'Request had insufficient authentication scopes.' } })).toBe(
    'missing-scope',
  );
  expect(sourceFailureReason('googleapi: Error 403: User-rate limit exceeded. Retry after private-date')).toBe(
    'rate-limit',
  );
  expect(sourceFailureReason({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } })).toBe('rate-limit');
  expect(sourceFailureReason('private@example.test unknown provider text')).toBe('unclassified');
  expect(sourceFailureReason({ error: { message: 'API has not been used in project 12345' } })).toBe('api-disabled');
});
