/**
 * Finds the installed Google Chrome (add-browser-session-sources D1, spec "The supported browser must be
 * installed"). Brief uses only the installed Google Chrome: there is no substitute browser and no bundled one.
 * The file system, the platform and the Windows program folders are injected so the lookup is testable.
 */
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

/** `missing`: no file. `file`: a file that cannot run. `executable`: a file that can run. */
export type ChromeFileState = 'missing' | 'file' | 'executable';

export interface ChromeDiscoveryEnv {
  platform: NodeJS.Platform;
  /** The user's home folder, for `~/Applications` on macOS. */
  home: string;
  /** The Windows program folders, from `PROGRAMFILES`, `PROGRAMFILES(X86)` and `LOCALAPPDATA`. */
  windowsProgramFolders: {
    programFiles?: string | undefined;
    programFilesX86?: string | undefined;
    localAppData?: string | undefined;
  };
  fileState(path: string): ChromeFileState;
}

export type ChromeDiscovery =
  { kind: 'found'; path: string } | { kind: 'unavailable'; reason: 'not-installed' | 'not-executable' };

const MAC_APP_EXECUTABLE = 'Google Chrome.app/Contents/MacOS/Google Chrome';
const WINDOWS_EXECUTABLE = win32.join('Google', 'Chrome', 'Application', 'chrome.exe');

/** The standard install paths for the platform, in the order Brief checks them. */
export function chromeCandidates(env: ChromeDiscoveryEnv): string[] {
  if (env.platform === 'darwin')
    return [posix.join('/Applications', MAC_APP_EXECUTABLE), posix.join(env.home, 'Applications', MAC_APP_EXECUTABLE)];
  if (env.platform === 'win32') {
    const { programFiles, programFilesX86, localAppData } = env.windowsProgramFolders;
    return [programFiles, programFilesX86, localAppData]
      .filter((folder): folder is string => typeof folder === 'string' && folder.length > 0)
      .map((folder) => win32.join(folder, WINDOWS_EXECUTABLE));
  }
  return [];
}

export function findChrome(env: ChromeDiscoveryEnv): ChromeDiscovery {
  let presentButNotExecutable = false;
  for (const path of chromeCandidates(env)) {
    const state = env.fileState(path);
    if (state === 'executable') return { kind: 'found', path };
    if (state === 'file') presentButNotExecutable = true;
  }
  return { kind: 'unavailable', reason: presentButNotExecutable ? 'not-executable' : 'not-installed' };
}

function systemFileState(path: string): ChromeFileState {
  try {
    if (!statSync(path).isFile()) return 'missing';
  } catch {
    return 'missing';
  }
  try {
    accessSync(path, constants.X_OK);
    return 'executable';
  } catch {
    return 'file';
  }
}

/** The discovery environment of this machine. */
export function systemChromeDiscoveryEnv(env: NodeJS.ProcessEnv = process.env): ChromeDiscoveryEnv {
  return {
    platform: process.platform,
    home: homedir(),
    windowsProgramFolders: {
      programFiles: env['PROGRAMFILES'],
      programFilesX86: env['PROGRAMFILES(X86)'],
      localAppData: env['LOCALAPPDATA'],
    },
    fileState: systemFileState,
  };
}
