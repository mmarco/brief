import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readWhatsappConfig,
  setWhatsappAccountWindow,
  whatsappConfigPath,
  whatsappWindowDays,
  writeWhatsappConfig,
} from './config';

const dirs: string[] = [];
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'wa-config-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('whatsapp-config.json', () => {
  it('reads defaults when missing or malformed', () => {
    const d = dir();
    expect(readWhatsappConfig(d)).toEqual({ backfillDays: 365, accounts: {} });
    writeFileSync(whatsappConfigPath(d), '{not json');
    expect(readWhatsappConfig(d)).toEqual({ backfillDays: 365, accounts: {} });
    writeFileSync(
      whatsappConfigPath(d),
      JSON.stringify({ backfillDays: 17, accounts: { 'whatsapp:+1': 42, 'whatsapp:+2': 180 } }),
    );
    expect(readWhatsappConfig(d)).toEqual({ backfillDays: 365, accounts: { 'whatsapp:+2': 180 } });
  });

  it('keeps one window per account and refuses an unknown window', () => {
    const d = dir();
    setWhatsappAccountWindow(d, 'whatsapp:+14155552671', 730);
    setWhatsappAccountWindow(d, 'whatsapp:+14155552672', 90);
    const config = readWhatsappConfig(d);
    expect(whatsappWindowDays(config, 'whatsapp:+14155552671')).toBe(730);
    expect(whatsappWindowDays(config, 'whatsapp:+14155552672')).toBe(90);
    expect(whatsappWindowDays(config, 'whatsapp:+1999')).toBe(90);
    expect(() => setWhatsappAccountWindow(d, 'whatsapp:+1', 42)).toThrow('invalid-whatsapp-window');
    writeWhatsappConfig(d, { backfillDays: 180, accounts: { 'whatsapp:+1': 42 } });
    expect(readWhatsappConfig(d)).toEqual({ backfillDays: 180, accounts: {} });
  });
});
