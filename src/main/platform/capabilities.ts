import { platformCapabilities, type PlatformCapabilities } from '../../shared/web/platformCapabilities';
import type { SourceKind } from '../../shared/web/sourceDescriptors';
import type { RequestName } from '../../shared/web/ipc/contract';
import type { SourceModule } from '../sources/module';

export type SourceOperation = 'connect' | 'reimport' | 'native-open' | 'permission' | 'send';
const unsupported: PlatformCapabilities = Object.freeze({ sources: Object.freeze([]), nativeApple: false });

export function sourceCapabilities(platform: string = process.platform): PlatformCapabilities {
  return platform === 'darwin' || platform === 'win32' ? platformCapabilities(platform) : unsupported;
}

export function requireSourceOperation(platform: string, source: string, _operation: SourceOperation): void {
  if (!sourceCapabilities(platform).sources.includes(source as SourceKind))
    throw new Error('source-platform-unsupported');
}

/** Do not even resolve Mac store paths, native bindings or permission facts on another host. */
export function nativeAppleBoot<T>(platform: string, work: () => T): T | undefined {
  return sourceCapabilities(platform).nativeApple ? work() : undefined;
}

const appleRequests = {
  probeFda: ['apple-notes', 'permission'],
  getAppBundlePath: ['apple-notes', 'permission'],
  requestFdaRestart: ['apple-notes', 'permission'],
  startFdaWatcher: ['apple-notes', 'permission'],
  imessageStartDraft: ['imessage', 'send'],
  imessageSendAction: ['imessage', 'send'],
  openImessageInMessages: ['imessage', 'native-open'],
} as const satisfies Partial<Record<RequestName, readonly [SourceKind, SourceOperation]>>;

/** Requests only macOS provides, for a source Windows also has (slack-sign-in-macos-sheet: macOS's sign-in sheet). */
const macOnlyRequests: ReadonlySet<RequestName> = new Set<RequestName>(['slackSignInWithBrowser']);

/** Called only after the existing trusted-sender and strict tuple checks. No renderer platform is accepted. */
export function requireSourceRequest(platform: string, name: RequestName, args: readonly unknown[]): void {
  if (macOnlyRequests.has(name) && platform !== 'darwin') throw new Error('source-platform-unsupported');
  if (name === 'connectConnector') requireSourceOperation(platform, String(args[0]), 'connect');
  const operation = (appleRequests as Partial<Record<RequestName, readonly [SourceKind, SourceOperation]>>)[name];
  if (operation) requireSourceOperation(platform, ...operation);
  if (name === 'openExternal') requireSourceExternalUrl(platform, args[0]);
}

/** Normalize schemes once for both IPC and renderer window-open entry points. */
export function requireSourceExternalUrl(platform: string, url: unknown): void {
  if (typeof url !== 'string') return;
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (protocol === 'x-apple.systempreferences:') requireSourceOperation(platform, 'apple-notes', 'permission');
  if (protocol === 'message:') requireSourceOperation(platform, 'apple-mail', 'native-open');
  if (protocol === 'applenotes:') requireSourceOperation(platform, 'apple-notes', 'native-open');
}

/** Keep local display/retention owners; unsupported acquisition never enters their native implementation. */
export function restrictSourceModule(module: SourceModule, platform: string): SourceModule {
  if (sourceCapabilities(platform).sources.includes(module.kind)) return module;
  return {
    ...module,
    connect: async (options) => {
      requireSourceOperation(platform, module.kind, 'connect');
      return module.connect(options);
    },
    ...(module.runScheduled
      ? {
          runScheduled: async (...args) => {
            requireSourceOperation(platform, module.kind, 'reimport');
            return module.runScheduled!(...args);
          },
        }
      : {}),
    ...(module.resume ? { resume: async () => {} } : {}),
    ...(module.afterReplay ? { afterReplay: async () => {} } : {}),
    retention: { ...module.retention, afterDisconnect: () => {} },
  };
}
