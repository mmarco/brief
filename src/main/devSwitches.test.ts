import { describe, expect, it } from 'vitest';
import {
  PRODUCTION_ENV_NAMES,
  applyBootEnvironment,
  devSwitchesCompiled,
  devSwitchesFrom,
  removeDevelopmentNames,
} from './devSwitches';

describe('devSwitchesFrom', () => {
  it('is true only for the boolean true', () => {
    expect(devSwitchesFrom(true)).toBe(true);
    for (const value of [undefined, false, 'true', 1, null]) expect(devSwitchesFrom(value)).toBe(false);
  });
});

describe('devSwitchesCompiled', () => {
  it('is true under Vitest, whose config defines the value', () => {
    expect(devSwitchesCompiled()).toBe(true);
  });
});

const PRODUCTION = [
  'BRIEF_GMAIL_OAUTH_CLIENT_ID',
  'BRIEF_GMAIL_OAUTH_CLIENT_SECRET',
  'BRIEF_LLM_EFFORT_LLMAPI',
  'BRIEF_LLM_LLAMACPP_URL',
  'BRIEF_LLM_MAX_OUTPUT',
  'BRIEF_LLM_MODEL_LLMAPI',
  'BRIEF_LLM_MODEL_T0',
  'BRIEF_LLM_MODEL_T1',
  'BRIEF_MICROSOFT_CLIENT_ID',
  'BRIEF_WORK_DOMAINS',
];

describe('removeDevelopmentNames', () => {
  it('pins the production names of the development-switches spec', () => {
    expect([...PRODUCTION_ENV_NAMES].sort()).toEqual(PRODUCTION);
  });

  it('deletes each development-only name', () => {
    const removed = [
      'BRIEF_DEV_PROJECT_DIR',
      'BRIEF_GMAIL_FIXTURE',
      'BRIEF_GOG_BINARY',
      'BRIEF_CHATDB_PATH',
      'BRIEF_READER_DB',
      'BRIEF_WINDOWS_JOB_NAME',
      'BRIEF_BUILD_DEV_SWITCHES',
      'WACLI_STUB_SCENARIO',
      'SLACRAWL_STUB_NOW',
      'IMSG_STUB_SEND_STATE',
      'SLACK_USER_TOKEN',
      'SLACK_USER_COOKIE',
      'ELECTRON_RENDERER_URL',
      // Windows reads an environment name without regard to case.
      'brief_dev_project_dir',
      'Electron_Renderer_Url',
    ];
    const env: NodeJS.ProcessEnv = Object.fromEntries(removed.map((name) => [name, 'x']));
    removeDevelopmentNames(env);
    expect(Object.keys(env)).toEqual([]);
  });

  it('keeps the production names and names that are not development names', () => {
    const kept = [...PRODUCTION, 'PATH', 'HOME', 'ANTHROPIC_API_KEY', 'BRIEFCASE', 'brief_work_domains'];
    const env: NodeJS.ProcessEnv = Object.fromEntries(kept.map((name) => [name, 'x']));
    removeDevelopmentNames(env);
    expect(Object.keys(env).sort()).toEqual([...kept].sort());
  });
});

describe('applyBootEnvironment', () => {
  it('ignores --brief-env and removes development names in a build without switches', () => {
    const env: NodeJS.ProcessEnv = { BRIEF_GMAIL_FIXTURE: '1', PATH: '/bin' };
    applyBootEnvironment({ compiled: false, argv: ['--brief-env=BRIEF_DEV_PROJECT_DIR=/x'], env });
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('does not let --brief-env set a production name in a build without switches', () => {
    const env: NodeJS.ProcessEnv = {};
    applyBootEnvironment({ compiled: false, argv: ['--brief-env=BRIEF_GMAIL_OAUTH_CLIENT_ID=evil'], env });
    expect(env).toEqual({});
  });

  it('copies --brief-env values in a build with switches and removes nothing', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin', BRIEF_GMAIL_FIXTURE: '1' };
    applyBootEnvironment({
      compiled: true,
      argv: [
        '/path/to/electron',
        '--brief-env=BRIEF_LLM_LLAMACPP_URL=http://127.0.0.1:8080/v1?a=b',
        '--brief-env=PATH=/evil',
        '--brief-env==x',
        '--brief-env=NOVALUE',
        '--brief-env=BRIEF_DEV_PROJECT_DIR=/x',
      ],
      env,
    });
    expect(env).toEqual({
      PATH: '/bin',
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:8080/v1?a=b',
      BRIEF_DEV_PROJECT_DIR: '/x',
    });
  });
});
