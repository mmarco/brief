/** The renderer's one https-only link rule (main's external-link rule checks every link again). */
import { expect, it } from 'vitest';
import { httpsLink } from './externalLink';

it('passes an https link through unchanged, in any letter case', () => {
  expect(httpsLink('https://contoso.sharepoint.com/plan')).toBe('https://contoso.sharepoint.com/plan');
  expect(httpsLink('HTTPS://example.com/a')).toBe('HTTPS://example.com/a');
});

it('refuses every other link, and no link', () => {
  for (const link of [
    'http://example.com',
    'mailto:a@example.com',
    'javascript:alert(1)',
    'file:///etc',
    'https:',
    ' https://x',
    '',
  ])
    expect(httpsLink(link), link).toBeNull();
  expect(httpsLink(null)).toBeNull();
  expect(httpsLink(undefined)).toBeNull();
});
