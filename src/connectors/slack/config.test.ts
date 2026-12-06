import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readSlackConfig, setSlackAccountWindow, slackConfigPath, slackWindowDays, writeSlackConfig } from './config';

const dirs: string[] = [];
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'slack-config-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('slack-config.json', () => {
  it('reads defaults when missing or malformed', () => {
    const d = dir();
    expect(readSlackConfig(d)).toEqual({ backfillDays: 365, accounts: {} });
    writeFileSync(slackConfigPath(d), '{not json');
    expect(readSlackConfig(d)).toEqual({ backfillDays: 365, accounts: {} });
    writeFileSync(
      slackConfigPath(d),
      JSON.stringify({ backfillDays: 17, accounts: { 'slack:T0:U0': 42, 'slack:T3:U3': 180 } }),
    );
    expect(readSlackConfig(d)).toEqual({ backfillDays: 365, accounts: { 'slack:T3:U3': 180 } });
  });

  it('keeps one window per account and refuses an unknown window', () => {
    const d = dir();
    setSlackAccountWindow(d, 'slack:T1:U1', 730);
    setSlackAccountWindow(d, 'slack:T2:U2', 90);
    const config = readSlackConfig(d);
    expect(slackWindowDays(config, 'slack:T1:U1')).toBe(730);
    expect(slackWindowDays(config, 'slack:T2:U2')).toBe(90);
    expect(slackWindowDays(config, 'slack:T9:U9')).toBe(90);
    expect(() => setSlackAccountWindow(d, 'slack:T0:U0', 42)).toThrow('invalid-slack-window');
    writeSlackConfig(d, { backfillDays: 180, accounts: { 'slack:T0:U0': 42 } });
    expect(readSlackConfig(d)).toEqual({ backfillDays: 180, accounts: {} });
  });
});
