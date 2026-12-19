/**
 * The one path rule of the personal test profiles (add-personal-test-profiles design D1 and D12). The live test send
 * guard of the app (src/main/liveTestGuard.ts) and the launch checks (e2e/helpers/personalProfiles.ts) use it, so the
 * launcher and the guard cannot disagree about which profile is inside the live directory.
 *
 * macOS and Windows file systems ignore letter case by default, so the comparison ignores case there. The lexical
 * functions read no file. The physical functions first resolve each path with `realpathSync.native`, which gives the
 * on-disk case and follows links, so `.../personal/LIVE` is inside `.../personal/live` on macOS.
 */
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Whether the default file system of `platform` ignores letter case. */
export function ignoresCase(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}

function comparable(path: string, platform: NodeJS.Platform): string {
  const absolute = resolve(path);
  return ignoresCase(platform) ? absolute.toLowerCase() : absolute;
}

/** Whether `child` is `parent` or inside it, by name only. Reads no file. */
export function pathInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  const r = relative(comparable(parent, platform), comparable(child, platform));
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

/** Whether `a` and `b` name the same path, by name only. Reads no file. */
export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return comparable(a, platform) === comparable(b, platform);
}

/**
 * The physical path: the native real path (on-disk case, no links) of the nearest directory that exists, plus the
 * part that does not exist yet.
 */
export function physicalPath(path: string): string {
  let existing = resolve(path);
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    rest.unshift(basename(existing));
    existing = parent;
  }
  try {
    return join(realpathSync.native(existing), ...rest);
  } catch {
    return join(existing, ...rest);
  }
}

/** Whether `child` is `parent` or inside it, by physical paths. */
export function physicallyInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  return pathInside(physicalPath(parent), physicalPath(child), platform);
}

/** Whether `a` and `b` are the same path, by physical paths. */
export function physicallySame(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return samePath(physicalPath(a), physicalPath(b), platform);
}
