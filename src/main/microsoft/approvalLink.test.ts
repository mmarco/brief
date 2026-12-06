import { expect, it } from 'vitest';
import { approvalLink } from './approvalLink';

it('names only the tenant, the client, the source scope and localhost', () => {
  const url = new URL(approvalLink('11111111-1111-1111-1111-111111111111', 'outlook-mail', 'client-123'));
  expect(url.origin + url.pathname).toBe(
    'https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111/v2.0/adminconsent',
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: 'client-123',
    scope: 'https://graph.microsoft.com/Mail.Read',
    redirect_uri: 'http://localhost',
  });
});

it('for a blocked sign-in, names the generic organizations tenant and the sign-in scope too', () => {
  const url = new URL(approvalLink('organizations', 'outlook-mail', 'client-123', true));
  expect(url.pathname).toBe('/organizations/v2.0/adminconsent');
  expect(url.searchParams.get('scope')).toBe(
    'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read',
  );
});
