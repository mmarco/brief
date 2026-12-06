// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { rendererRevealLabel } from './platform';
import { setBriefForTests } from './brief';
afterEach(() => setBriefForTests(null));
it.each(['win32', 'darwin'] as const)('file actions use trusted preload platform %s', (platform) => {
  setBriefForTests({ platform });
  expect(rendererRevealLabel()).toBe(platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder');
});
