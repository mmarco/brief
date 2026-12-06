import { describe, expect, it } from 'vitest';
import { assertDevProfileName, DevProfileNameError } from './devProfileName.js';

describe('assertDevProfileName', () => {
  it('refuses the dev bundle when Electron named the app itself', () => {
    expect(() => assertDevProfileName({ devBundle: true, appName: 'Electron', explicitUserData: false })).toThrow(
      DevProfileNameError,
    );
  });

  it('allows the dev bundle named from package.json', () => {
    expect(() => assertDevProfileName({ devBundle: true, appName: 'brief', explicitUserData: false })).not.toThrow();
  });

  it('allows a launch that names its own profile', () => {
    expect(() => assertDevProfileName({ devBundle: true, appName: 'Electron', explicitUserData: true })).not.toThrow();
  });

  it('leaves stock Electron launches alone', () => {
    expect(() =>
      assertDevProfileName({ devBundle: false, appName: 'Electron', explicitUserData: false }),
    ).not.toThrow();
  });
});
