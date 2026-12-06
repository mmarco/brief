/**
 * Where an Apple native binding loads from, in main and in the backfill
 * worker alike (self-contained-mac-install D8).
 *
 * The bindings are private `file:` packages built in place by npm install, so
 * the checkout, the dev bundle and tests require them by package name. A
 * packaged Brief.app has no checkout: electron-builder.yml copies each built
 * `.node` into Contents/Resources, and that copy is what it loads. The rule
 * keys on the copy existing rather than on `app.isPackaged`, because the
 * utility-process worker has no `app` and Brief-Dev.app reads as packaged
 * (docs/BUILD.md, dev/prod discriminator).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface NativeBinding {
  /** The private package npm builds in place. */
  readonly packageName: string;
  /** Path under Contents/Resources in a packaged build. */
  readonly resource: string;
  /** The build output electron-builder copies there. */
  readonly buildOutput: string;
}

export const APPLE_NATIVE_BINDINGS = {
  contacts: {
    packageName: 'brief-apple-contacts-native',
    resource: 'apple-contacts/contacts.node',
    buildOutput: 'src/connectors/apple-contacts/native/build/Release/contacts.node',
  },
  calendar: {
    packageName: 'brief-apple-calendar-native',
    resource: 'apple-calendar/calendar.node',
    buildOutput: 'src/connectors/apple-calendar/native/build/Release/calendar.node',
  },
  macWebAuth: {
    packageName: 'brief-mac-web-auth-native',
    resource: 'mac-web-auth/mac_web_auth.node',
    buildOutput: 'src/native/mac-web-auth/build/Release/mac_web_auth.node',
  },
} as const satisfies Record<string, NativeBinding>;

export interface NativeBindingHost {
  env: NodeJS.ProcessEnv;
  resourcesPath: string | undefined;
  exists: (path: string) => boolean;
}

/** What to `require` for `binding`: the Resources copy in a packaged build, else the package. */
export function nativeBindingModule(binding: NativeBinding, host: NativeBindingHost = processHost()): string {
  if (!host.env.BRIEF_DEV_PROJECT_DIR && host.resourcesPath) {
    const copy = join(host.resourcesPath, binding.resource);
    if (host.exists(copy)) return copy;
  }
  return binding.packageName;
}

function processHost(): NativeBindingHost {
  return { env: process.env, resourcesPath: process.resourcesPath, exists: existsSync };
}
