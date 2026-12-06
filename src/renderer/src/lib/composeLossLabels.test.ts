import { expect, it } from 'vitest';
import { lossLabels } from './composeLossLabels';

// Value: protects=the lossy-draft panel naming losses in plain words, never raw import codes; fails_when=a code shows
// as itself, an unknown code is dropped or unnamed, or a repeated label is listed twice;
// why_new=complete-uat-ws08-compose-sending 2.4 (D5, REV-08); seam=none
it('remote-image and unknown codes read as words', () => {
  expect(lossLabels(['remote-image'])).toEqual(['remote images']);
  expect(lossLabels(['remote-image', 'table', 'custom-style'])).toEqual(['remote images', 'tables', 'custom styling']);
  expect(lossLabels(['some-new-code'])).toEqual(["formatting Brief can't edit"]);
  // Two unknown codes read as one phrase, in the order the codes name them, and no label carries a hyphenated code.
  expect(lossLabels(['x-1', 'remote-image', 'x-2'])).toEqual(["formatting Brief can't edit", 'remote images']);
  for (const code of [
    'remote-image',
    'inline-image',
    'table',
    'custom-style',
    'active-content',
    'unsafe-link',
    'body-too-large',
    'document-too-complex',
    'invalid-html',
  ])
    expect(lossLabels([code])[0], code).not.toMatch(/-/);
  expect(lossLabels([])).toEqual([]);
});
