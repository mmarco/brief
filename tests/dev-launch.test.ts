import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LAUNCHER = fileURLToPath(new URL('../scripts/dev-launch.cjs', import.meta.url));

/**
 * Runs the real dev launcher in a child Node with `spawn` replaced by a probe, under `env` added to this process's
 * environment, and returns the program and argv it would start. The bundle is never opened.
 */
function launchWith(env: Record<string, string>): { program: string; args: string[] } {
  const probe = `
    const childProcess = require('node:child_process');
    const fs = require('node:fs');
    const { EventEmitter } = require('node:events');
    fs.existsSync = () => true;
    childProcess.spawn = (program, args) => {
      process.stdout.write(JSON.stringify({ program, args }));
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0, null));
      return child;
    };
    process.argv = [process.execPath, ${JSON.stringify(LAUNCHER)}, '.'];
    require(${JSON.stringify(LAUNCHER)});
  `;
  const result = spawnSync(process.execPath, ['-e', probe], {
    cwd: process.cwd(),
    env: { ...process.env, BRIEF_DEV_APP_DIR: '/private/tmp/brief-qa-launcher', ...env },
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as { program: string; args: string[] };
}

it('passes only the native Mail QA manifest path through the real dev launcher argv', () => {
  const manifest = '/private/tmp/brief-native-mail-compose-qa-owned/native-compose-qa.json';
  const invocation = launchWith({
    BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST: manifest,
    BRIEF_APPLE_MAIL_COMPOSE_QA_SCRIPT: '/private/tmp/unsafe.js',
  });
  expect(invocation.program).toBe('/usr/bin/open');
  expect(invocation.args).toContain(`--brief-env=BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST=${manifest}`);
  expect(invocation.args.some((arg) => arg.includes('BRIEF_APPLE_MAIL_COMPOSE_QA_SCRIPT'))).toBe(false);
});

// Value: protects=the WS-02 UAT controls reach a `npm run dev` app (env does not cross `open`; only FORWARD does);
// fails_when=IMSG_STUB_NOW or BRIEF_GMAIL_FIXTURE_CORPUS is missing from FORWARD; why_new=complete-uat-ws02 D9
it('IMSG_STUB_NOW and BRIEF_GMAIL_FIXTURE_CORPUS are forwarded', () => {
  const { args } = launchWith({
    IMSG_STUB_NOW: '1790000000000',
    IMSG_STUB_SCENARIO: 'later-arrival',
    BRIEF_GMAIL_FIXTURE_CORPUS: 'filing',
  });
  expect(args).toContain('--brief-env=IMSG_STUB_NOW=1790000000000');
  expect(args).toContain('--brief-env=IMSG_STUB_SCENARIO=later-arrival');
  expect(args).toContain('--brief-env=BRIEF_GMAIL_FIXTURE_CORPUS=filing');
});

// Value: protects=the WS-08 M02-a computer-UAT control reaches a `npm run dev` app: the sequence and the state file that
// keeps its position across the per-part helpers; fails_when=IMSG_STUB_SEND_SEQUENCE or IMSG_STUB_SEND_STATE is missing
// from FORWARD; why_new=complete-uat-ws08-compose-sending D8
it('IMSG_STUB_SEND_SEQUENCE and IMSG_STUB_SEND_STATE are forwarded', () => {
  const state = '/private/tmp/brief-uat-owned/imsg-send-state.json';
  const { args } = launchWith({ IMSG_STUB_SEND_SEQUENCE: 'accept,post-native-exit', IMSG_STUB_SEND_STATE: state });
  expect(args).toContain('--brief-env=IMSG_STUB_SEND_SEQUENCE=accept,post-native-exit');
  expect(args).toContain(`--brief-env=IMSG_STUB_SEND_STATE=${state}`);
});

// Value: protects=the WS-08 W03-a/b and L02 computer-UAT send controls reach a `npm run dev` app (env does not cross
// `open`; only FORWARD does); fails_when=any of the six stub knobs is missing from FORWARD;
// why_new=complete-uat-ws08-compose-sending D8
it('the wacli and slacrawl send knobs are forwarded', () => {
  const knobs = {
    WACLI_STUB_BARRIER: 'after-ack',
    WACLI_STUB_WAIT_UPLOAD: '1',
    WACLI_STUB_WAIT_ACK: '1',
    WACLI_STUB_LOG: '/private/tmp/brief-uat-owned/wacli-argv.log',
    SLACRAWL_STUB_SEND_STOP: 'after-acceptance',
    SLACRAWL_STUB_SEND_RESULT: 'uncertain',
  };
  const { args } = launchWith(knobs);
  for (const [key, value] of Object.entries(knobs)) expect(args).toContain(`--brief-env=${key}=${value}`);
});

// Value: protects=the WS-07 UAT launch table reaches a `npm run dev` app (R03-b's pending download needs the hang
// knob; L1/L2 need the media scenarios); fails_when=any of them is missing from FORWARD; why_new=complete-uat-ws07 D2/D5
it('the WS-07 media controls are forwarded', () => {
  const controls = {
    BRIEF_GMAIL_FIXTURE_CORPUS: 'media',
    IMSG_STUB_SCENARIO: 'media',
    WACLI_STUB_SCENARIO: 'media',
    WACLI_STUB_MEDIA_HANG: '1',
    // Brief copies only originals inside the stub's attachments root, so the iMessage media scenario points it at the
    // corpus folder.
    IMSG_STUB_ATTACHMENTS_ROOT: '/private/tmp/brief-checkout/src/connectors/testing/media',
  };
  const { args } = launchWith(controls);
  for (const [key, value] of Object.entries(controls)) expect(args).toContain(`--brief-env=${key}=${value}`);
});

// Value: protects=the priority match fixture gate reaches the Brief-Dev.app that the macOS launch helpers start, so
// e2e/priorities.spec.ts runs the matcher on scripted answers and never on llmapi.ai; fails_when=
// BRIEF_PRIORITY_MATCH_FIXTURE is missing from FORWARD, or a provider key is forwarded in argv;
// why_new=add-inbox-priorities D13, task 5.7
it('forwards BRIEF_PRIORITY_MATCH_FIXTURE and no provider key', () => {
  const fixture = '/private/tmp/brief-e2e-owned-priorities/profile/priority-match-fixture.json';
  const { args } = launchWith({
    BRIEF_PRIORITY_MATCH_FIXTURE: fixture,
    LLMAPI_API_KEY: 'not-a-real-key',
    ANTHROPIC_API_KEY: 'not-a-real-key',
  });
  expect(args).toContain(`--brief-env=BRIEF_PRIORITY_MATCH_FIXTURE=${fixture}`);
  expect(args.some((arg) => arg.includes('not-a-real-key'))).toBe(false);
});
