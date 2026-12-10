import { describe, expect, it } from 'vitest';
import { findChrome, type ChromeDiscoveryEnv, type ChromeFileState } from './chromeDiscovery';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WIN_FOLDERS = {
  programFiles: 'C:\\Program Files',
  programFilesX86: 'C:\\Program Files (x86)',
  localAppData: 'C:\\Users\\a\\AppData\\Local',
};

/** A fake file system: every listed path has its state, every other path is missing. */
function env(platform: NodeJS.Platform, files: Record<string, ChromeFileState>, home = '/Users/a'): ChromeDiscoveryEnv {
  return {
    platform,
    home,
    windowsProgramFolders: WIN_FOLDERS,
    fileState: (path) => files[path] ?? 'missing',
  };
}

describe('findChrome', () => {
  it('finds Chrome at the standard macOS path', () => {
    expect(findChrome(env('darwin', { [MAC_CHROME]: 'executable' }))).toEqual({ kind: 'found', path: MAC_CHROME });
  });

  it("finds Chrome in the user's own Applications folder on macOS", () => {
    const path = `/Users/a${MAC_CHROME}`;
    expect(findChrome(env('darwin', { [path]: 'executable' }))).toEqual({ kind: 'found', path });
  });

  it.each([
    ['Program Files', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    ['Program Files (x86)', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'],
    ['the user AppData folder', 'C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'],
  ])('finds Chrome under %s on Windows', (_name, path) => {
    expect(findChrome(env('win32', { [path]: 'executable' }))).toEqual({ kind: 'found', path });
  });

  it('returns not-installed for an empty file system', () => {
    expect(findChrome(env('darwin', {}))).toEqual({ kind: 'unavailable', reason: 'not-installed' });
    expect(findChrome(env('win32', {}))).toEqual({ kind: 'unavailable', reason: 'not-installed' });
  });

  it('returns not-executable when Chrome is present but cannot run', () => {
    expect(findChrome(env('darwin', { [MAC_CHROME]: 'file' }))).toEqual({
      kind: 'unavailable',
      reason: 'not-executable',
    });
  });

  it('never looks at a Windows path on macOS or at a macOS path on Windows', () => {
    const win = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    expect(findChrome(env('darwin', { [win]: 'executable' }))).toEqual({
      kind: 'unavailable',
      reason: 'not-installed',
    });
    expect(findChrome(env('win32', { [MAC_CHROME]: 'executable' }))).toEqual({
      kind: 'unavailable',
      reason: 'not-installed',
    });
  });

  it('reports not-installed on a platform it does not support', () => {
    expect(findChrome(env('linux', { '/usr/bin/google-chrome': 'executable' }))).toEqual({
      kind: 'unavailable',
      reason: 'not-installed',
    });
  });
});
