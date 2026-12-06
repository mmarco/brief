import { expect, it } from 'vitest';
import { platformRevealLabel } from '../src/shared/web/platformPresentation';
it('names the native Windows file manager in Reveal actions', () =>
  expect(platformRevealLabel('win32')).toBe('Show in File Explorer'));
it('preserves the existing Mac Reveal action label', () =>
  expect(platformRevealLabel('darwin')).toBe('Reveal in Finder'));
