import { afterEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ devBuild: false }));
vi.mock('../../env.js', () => ({ isDevBuild: () => runtime.devBuild }));

import { compiledForDev, slackEnvSession } from './devSession';

afterEach(() => {
  vi.unstubAllEnvs();
  runtime.devBuild = false;
});

const TOKEN = 'xoxc-1111-2222-3333-abcdef0123456789';
const COOKIE = 'xoxd-abc%2Fdef%3D%3D';

describe('the dev .env Slack session', () => {
  it('is read only in a dev build, with both values present and well formed', () => {
    expect(slackEnvSession({ SLACK_USER_TOKEN: TOKEN, SLACK_USER_COOKIE: `d=${COOKIE}; d-s=1` }, true)).toEqual({
      token: TOKEN,
      cookie: COOKIE,
    });
    // A packaged build never reads them.
    expect(slackEnvSession({ SLACK_USER_TOKEN: TOKEN, SLACK_USER_COOKIE: COOKIE }, false)).toBeNull();
    expect(slackEnvSession({ SLACK_USER_TOKEN: TOKEN }, true)).toBeNull();
    expect(slackEnvSession({ SLACK_USER_COOKIE: COOKIE }, true)).toBeNull();
    expect(
      slackEnvSession({ SLACK_USER_TOKEN: 'xoxb-EXAMPLE-bot-token-123456', SLACK_USER_COOKIE: COOKIE }, true),
    ).toBeNull();
    expect(slackEnvSession({ SLACK_USER_TOKEN: TOKEN, SLACK_USER_COOKIE: 'd=;' }, true)).toBeNull();
  });

  it('a packaged build does not even look at the variables', () => {
    const env = new Proxy({} as NodeJS.ProcessEnv, {
      get: () => {
        throw new Error('read');
      },
    });
    expect(slackEnvSession(env, false)).toBeNull();
    expect(() => slackEnvSession(env, true)).toThrow('read');
  });
});

describe('the dev session gate', () => {
  const env = { SLACK_USER_TOKEN: TOKEN, SLACK_USER_COOKIE: COOKIE };
  it('needs a main bundle compiled for development AND a dev build at run time', () => {
    // A packaged bundle: Vite compiled `import.meta.env.DEV` to false, whatever the launch environment says.
    vi.stubEnv('DEV', false);
    runtime.devBuild = true;
    expect(compiledForDev()).toBe(false);
    expect(slackEnvSession(env)).toBeNull();
    // A dev bundle run without the dev launcher's facts.
    vi.stubEnv('DEV', true);
    runtime.devBuild = false;
    expect(compiledForDev()).toBe(true);
    expect(slackEnvSession(env)).toBeNull();
    // Both: the session is read.
    runtime.devBuild = true;
    expect(slackEnvSession(env)).toEqual({ token: TOKEN, cookie: COOKIE });
  });
});
