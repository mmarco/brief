import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import type { Db } from '../db/index';
import { getLoadablePath } from 'sqlite-vec';

/** Native extensions cannot be dlopen'd through Electron's virtual ASAR path. */
export function physicalSqliteVecPath(resolved: string): string {
  const unpacked = resolved.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return unpacked !== resolved && existsSync(unpacked) ? unpacked : resolved;
}

/** Upstream 0.1.9 has no Windows ARM64 artifact; keep its resolver on every other target. */
export function sqliteVecPath(platform: string = process.platform, arch: string = process.arch): string {
  return platform === 'win32' && arch === 'arm64'
    ? createRequire(import.meta.url).resolve('brief-sqlite-vec-win32-arm64/vec0.dll')
    : getLoadablePath();
}

export function loadSqliteVec(db: Db): void {
  db.loadExtension(physicalSqliteVecPath(sqliteVecPath()));
}
