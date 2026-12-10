import { describe, expect, it } from 'vitest';
import { isAllowedExternalUrl as hostExternalUrl } from './externalUrls.js';

const isAllowedExternalUrl = (url: unknown) => hostExternalUrl(url, 'darwin');

describe('isAllowedExternalUrl', () => {
  it('allows https and System Settings deep-links', () => {
    expect(isAllowedExternalUrl('https://myaccount.google.com/permissions')).toBe(true);
    expect(isAllowedExternalUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1')).toBe(true);
    expect(isAllowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')).toBe(true);
  });

  it('refuses every other scheme', () => {
    for (const u of [
      'http://example.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'vscode://evil',
      'mailto:a@b.c',
      'brief://x',
      'HTTPS://upper.example',
    ]) {
      expect(isAllowedExternalUrl(u), u).toBe(u === 'HTTPS://upper.example');
    }
  });

  it('refuses non-strings, empty, and unparseable input', () => {
    expect(isAllowedExternalUrl(undefined)).toBe(false);
    expect(isAllowedExternalUrl(42)).toBe(false);
    expect(isAllowedExternalUrl('')).toBe(false);
    expect(isAllowedExternalUrl('not a url')).toBe(false);
    expect(isAllowedExternalUrl('https://')).toBe(false);
  });
});

/**
 * Regression from the pre-landing review (2026-09-12): the Content detail
 * screen's "Open in <source>" button stopped being a placeholder, which
 * required the schemes Brief's own connectors emit.
 */
describe('isAllowedExternalUrl — connector deep links', () => {
  it('allows the deep-link schemes Brief generates', () => {
    expect(isAllowedExternalUrl('https://mail.google.com/mail/#all/1a07da6b')).toBe(true);
    expect(isAllowedExternalUrl('https://www.icloud.com/notes/')).toBe(true);
    expect(isAllowedExternalUrl('https://www.icloud.com/notes/note/UHJpdmF0ZTo6Tm90ZXM6OmN1cnJlbnRVc2VyOjpB')).toBe(
      true,
    );
  });

  it('still refuses everything else, including near-misses', () => {
    for (const url of [
      // The removed local Apple Mail reader's "Open in Mail" link.
      'message:%3Cabc%40me.com%3E',
      // The removed local Apple Notes reader's "Open in Notes" link.
      'applenotes://showNote?identifier=92DD6560',
      'message://?id=any%3B-%3B%2B15083176060',
      'messages://open',
      'x-message:abc',
      'applenote://showNote',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'mailto:a@b.com',
      'http://insecure.example',
    ]) {
      expect(isAllowedExternalUrl(url)).toBe(false);
    }
  });
});
