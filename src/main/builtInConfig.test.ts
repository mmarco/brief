import { describe, expect, it } from 'vitest';
import { builtInOAuth, resolveConfigValue, type BuiltInOAuth } from './builtInConfig';
import { builtInOAuthDefine, devSwitchesDefine } from '../../electron.vite.config';

const builtIn: BuiltInOAuth = {
  googleClientId: 'built-in-google-id',
  googleClientSecret: 'built-in-google-secret',
  microsoftClientId: 'built-in-microsoft-id',
};

describe('resolveConfigValue', () => {
  it("prefers Brief's environment over the built-in value", () => {
    expect(
      resolveConfigValue('BRIEF_GMAIL_OAUTH_CLIENT_ID', { env: { BRIEF_GMAIL_OAUTH_CLIENT_ID: 'env-id' }, builtIn }),
    ).toBe('env-id');
    expect(
      resolveConfigValue('BRIEF_MICROSOFT_CLIENT_ID', { env: { BRIEF_MICROSOFT_CLIENT_ID: '  env-ms \n' }, builtIn }),
    ).toBe('env-ms');
  });

  it('falls back to the built-in value when the environment is unset or blank', () => {
    expect(resolveConfigValue('BRIEF_GMAIL_OAUTH_CLIENT_SECRET', { env: {}, builtIn })).toBe('built-in-google-secret');
    expect(
      resolveConfigValue('BRIEF_MICROSOFT_CLIENT_ID', { env: { BRIEF_MICROSOFT_CLIENT_ID: '   ' }, builtIn }),
    ).toBe('built-in-microsoft-id');
  });

  it('returns null when neither has a value', () => {
    const none: BuiltInOAuth = { googleClientId: null, googleClientSecret: '  ', microsoftClientId: null };
    expect(resolveConfigValue('BRIEF_GMAIL_OAUTH_CLIENT_ID', { env: {}, builtIn: none })).toBeNull();
    expect(
      resolveConfigValue('BRIEF_GMAIL_OAUTH_CLIENT_SECRET', {
        env: { BRIEF_GMAIL_OAUTH_CLIENT_SECRET: '' },
        builtIn: none,
      }),
    ).toBeNull();
  });

  it('has no built-in clients outside a package build', () => {
    expect(builtInOAuth()).toEqual({ googleClientId: null, googleClientSecret: null, microsoftClientId: null });
  });
});

describe('the __BRIEF_BUILT_IN_OAUTH__ define', () => {
  const env = {
    BRIEF_GMAIL_OAUTH_CLIENT_ID: ' g-id ',
    BRIEF_GMAIL_OAUTH_CLIENT_SECRET: 'g-secret',
    ANTHROPIC_API_KEY: 'sk-ant-never-built-in',
  };

  it('is null unless the package script asks for the clients', () => {
    expect(builtInOAuthDefine(env)).toBe('null');
    expect(builtInOAuthDefine({ ...env, BRIEF_PACKAGE_OAUTH: 'true' })).toBe('null');
  });

  it('carries only the three client values in a package build', () => {
    const define = builtInOAuthDefine({ ...env, BRIEF_PACKAGE_OAUTH: '1' });
    expect(JSON.parse(define)).toEqual({
      googleClientId: 'g-id',
      googleClientSecret: 'g-secret',
      microsoftClientId: null,
    });
    expect(define).not.toContain('sk-ant');
  });
});

describe('the __BRIEF_DEV_SWITCHES__ define', () => {
  it('is on for the development server', () => {
    expect(devSwitchesDefine('serve', {})).toBe('true');
  });

  it('is on for a build that asks for the switches with the value 1', () => {
    expect(devSwitchesDefine('build', { BRIEF_BUILD_DEV_SWITCHES: '1' })).toBe('true');
  });

  it('is off for every other build, the package build included', () => {
    expect(devSwitchesDefine('build', {})).toBe('false');
    expect(devSwitchesDefine('build', { BRIEF_BUILD_DEV_SWITCHES: '0' })).toBe('false');
    expect(devSwitchesDefine('build', { BRIEF_BUILD_DEV_SWITCHES: 'true' })).toBe('false');
    expect(devSwitchesDefine('build', { BRIEF_PACKAGE_OAUTH: '1' })).toBe('false');
  });
});
