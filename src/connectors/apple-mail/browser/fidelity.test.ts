/** The stored-MIME fidelity check of iCloud Mail (add-browser-session-sources task 10.4). */
import { describe, expect, it } from 'vitest';
import { storedFidelity } from './fidelity';

const HTML =
  '<p>Hello <strong>Dee</strong>, see <a href="https://example.com/a?x=1&amp;y=2">the plan</a>.</p>' +
  '<ul><li>One</li><li><em>Two</em></li></ul><blockquote><p>Earlier</p><blockquote><p>Older</p></blockquote></blockquote>';
const FILE = { name: 'plan.pdf', size: 3, sha256: 'abc' };

describe('stored-MIME fidelity', () => {
  it('passes when iCloud Mail wraps the same body in a document', () => {
    const stored = `<html><head><style>p{margin:0}</style></head><body><div>${HTML.replace(/<strong>/g, '<b>').replace(/<\/strong>/g, '</b>')}</div></body></html>`;
    expect(storedFidelity({ html: HTML, files: [FILE] }, { html: stored, files: [FILE] })).toEqual({
      ok: true,
      failed: [],
    });
  });

  it('names each changed feature: text, link, formatting, quotation and files', () => {
    const changed = HTML.replace('Hello', 'Hi')
      .replace('x=1&amp;y=2', 'x=1')
      .replace('<em>Two</em>', 'Two')
      .replace('<blockquote><p>Older</p></blockquote>', '<p>Older</p>');
    expect(
      storedFidelity({ html: HTML, files: [FILE] }, { html: changed, files: [{ ...FILE, sha256: 'abd' }] }).failed,
    ).toEqual(['text', 'links', 'formatting', 'quotes', 'files']);
  });

  it('fails when a file is lost', () => {
    expect(storedFidelity({ html: HTML, files: [FILE] }, { html: HTML, files: [] })).toEqual({
      ok: false,
      failed: ['files'],
    });
  });
});
