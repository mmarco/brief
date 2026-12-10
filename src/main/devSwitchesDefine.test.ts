import { describe, expect, it } from 'vitest';
import { devSwitchesDefine } from '../../electron.vite.config';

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
  });
});
