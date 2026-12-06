import { describe, expect, it } from 'vitest';
import { minimalHelperEnv } from './helperEnv';

// Value: protects=gate-dev-switches-at-build-time decision 6 (review: imsg and osascript inherited Brief's whole
// environment, API keys from the shell included); fails_when=a secret or a BRIEF_* name reaches a helper, or a
// helper loses a name it needs to run (the locale for osascript text, SystemRoot on Windows).
describe('minimalHelperEnv', () => {
  it('keeps only the process basics on macOS', () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/Users/x',
      TMPDIR: '/tmp/x',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'pt_PT.UTF-8',
      LC_CTYPE: 'UTF-8',
      USER: 'x',
      LOGNAME: 'x',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      BRIEF_GMAIL_OAUTH_CLIENT_SECRET: 'secret',
      GOG_ACCESS_TOKEN: 'ya29.token',
      SystemRoot: 'C:\\Windows',
    };
    expect(minimalHelperEnv(env, { platform: 'darwin' })).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/x',
      TMPDIR: '/tmp/x',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'pt_PT.UTF-8',
      LC_CTYPE: 'UTF-8',
      USER: 'x',
      LOGNAME: 'x',
    });
  });

  it('keeps the text encoding that macOS gives an app started from Finder, which has no locale name', () => {
    const env = { PATH: '/usr/bin', __CF_USER_TEXT_ENCODING: '0x1F5:0x0:0x0', __CFBundleIdentifier: 'x' };
    expect(minimalHelperEnv(env, { platform: 'darwin' })).toEqual({
      PATH: '/usr/bin',
      __CF_USER_TEXT_ENCODING: '0x1F5:0x0:0x0',
    });
  });

  it('leaves out a name that is not set', () => {
    expect(minimalHelperEnv({ PATH: '/usr/bin' }, { platform: 'darwin' })).toEqual({ PATH: '/usr/bin' });
  });

  it('keeps what a Windows child process needs, whatever the case of the name', () => {
    const env = {
      Path: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      windir: 'C:\\Windows',
      PATHEXT: '.EXE',
      TEMP: 'C:\\Temp',
      USERPROFILE: 'C:\\Users\\x',
      LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
    };
    expect(minimalHelperEnv(env, { platform: 'win32' })).toEqual({
      Path: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      windir: 'C:\\Windows',
      PATHEXT: '.EXE',
      TEMP: 'C:\\Temp',
      USERPROFILE: 'C:\\Users\\x',
      LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
    });
  });

  it('passes the names that start with a given prefix, and nothing else new', () => {
    const env = { PATH: '/usr/bin', IMSG_STUB_SEND_STATE: '/tmp/state', WACLI_STUB_NOW: '1', SECRET: 's' };
    expect(minimalHelperEnv(env, { platform: 'darwin', passPrefixes: ['IMSG_STUB_'] })).toEqual({
      PATH: '/usr/bin',
      IMSG_STUB_SEND_STATE: '/tmp/state',
    });
  });
});
