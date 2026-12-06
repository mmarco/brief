/**
 * The Microsoft page's text when this build has no Microsoft client (self-contained-mac-install D2): a packaged build
 * says it must be rebuilt with one, never `.env`; the dev text is unchanged. Both hide the sign-in action.
 */
import { describe, expect, it } from 'vitest';
import { MICROSOFT_UNAVAILABLE, isMicrosoftUnavailable, microsoftUnavailableText } from '../../../shared/web/microsoft';

describe('microsoftUnavailableText', () => {
  it('tells a packaged build to be rebuilt, without mentioning .env', () => {
    const text = microsoftUnavailableText(true);
    expect(text).toBe(
      'This build of Brief has no Microsoft sign-in configured. Rebuild it with a Microsoft client ID.',
    );
    expect(text).not.toContain('.env');
  });

  it('keeps the dev text', () => {
    expect(microsoftUnavailableText(false)).toBe(MICROSOFT_UNAVAILABLE);
    expect(MICROSOFT_UNAVAILABLE).toBe('Microsoft sign-in is unavailable in this build.');
  });

  it('is recognized by the page in either build, so neither offers sign-in', () => {
    expect(isMicrosoftUnavailable(microsoftUnavailableText(true))).toBe(true);
    expect(isMicrosoftUnavailable(microsoftUnavailableText(false))).toBe(true);
    expect(isMicrosoftUnavailable('A Microsoft sign-in is already in progress.')).toBe(false);
    expect(isMicrosoftUnavailable(undefined)).toBe(false);
  });
});
