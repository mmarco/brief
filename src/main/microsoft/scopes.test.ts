/** Microsoft scope lists (D134; complete-uat-ws03-chat-threads-stars D7): star sync is Mail.ReadWrite alone. */
import { describe, expect, it } from 'vitest';
import {
  MICROSOFT_STAR_WRITE_SCOPES,
  hasMailWriteScopes,
  hasStarWriteScopes,
  mailWriteScopes,
  scopesFor,
  starWriteScopes,
} from './scopes';

describe('star write scopes', () => {
  it('asks for Mail.ReadWrite and the sign-in basics only', () => {
    expect(MICROSOFT_STAR_WRITE_SCOPES).toEqual(['Mail.ReadWrite']);
    expect(starWriteScopes()).toEqual([
      'openid',
      'profile',
      'offline_access',
      'https://graph.microsoft.com/User.Read',
      'https://graph.microsoft.com/Mail.ReadWrite',
    ]);
  });

  it('an existing compose grant satisfies star sync', () => {
    expect(hasStarWriteScopes(mailWriteScopes())).toBe(true);
    expect(hasStarWriteScopes(['Mail.ReadWrite', 'Mail.Send'])).toBe(true);
  });

  it('reading or sending alone does not, and star sync alone is no compose grant', () => {
    expect(hasStarWriteScopes(scopesFor('outlook-mail'))).toBe(false);
    expect(hasStarWriteScopes(['https://graph.microsoft.com/Mail.Send'])).toBe(false);
    expect(hasStarWriteScopes(['https://graph.microsoft.com/mail.readwrite'])).toBe(true);
    expect(hasMailWriteScopes(starWriteScopes())).toBe(false);
  });
});
