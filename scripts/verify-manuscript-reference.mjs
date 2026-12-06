#!/usr/bin/env node
/** Verify the user-supplied design ZIP before extracting or rendering it. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { posix, resolve } from 'node:path';

const manifestPath = resolve(
  'openspec/changes/archive/2026-09-24-apply-manuscript-design-system/reference-manifest.json',
);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const archive = resolve(process.argv[2] ?? manifest.archive);
const bytes = readFileSync(archive);
const sha256 = createHash('sha256').update(bytes).digest('hex');
if (bytes.length !== manifest.archiveBytes || sha256 !== manifest.archiveSha256) {
  throw new Error(
    `Archive mismatch: expected ${manifest.archiveBytes} bytes and ${manifest.archiveSha256}; got ${bytes.length} bytes and ${sha256}`,
  );
}

const listed = execFileSync('unzip', ['-Z', '-1', archive], { encoding: 'utf8' }).trimEnd().split('\n');
const expected = new Map(manifest.files.map((file) => [file.path, file]));
const roots = new Map([
  ['Brief - Inbox.html', 'ib2'],
  ['Brief - Today.html', 'today-v3'],
  ['Brief - People - List View.html', 'people-list'],
  ['Brief - People - Details.html', 'person-detail'],
  ['Brief - Search - Person + Topic.html', 'search-03'],
]);
if (!expected.has('Brief - Search - Person + Files.html')) throw new Error('Deferred Files page missing from manifest');
for (const page of roots.keys())
  if (!expected.has(page)) throw new Error(`In-scope page missing from manifest: ${page}`);
if (statSync(archive).size !== manifest.archiveBytes) throw new Error('Archive size changed during verification');
const seen = new Set();
for (const path of listed) {
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..') || seen.has(path)) {
    throw new Error(`Unsafe or duplicate ZIP entry: ${path}`);
  }
  seen.add(path);
  const entry = expected.get(path);
  if (!entry) continue; // The archive hash and CRC cover entries outside the design subset.
  const content = execFileSync('unzip', ['-p', archive, path], { maxBuffer: 64 * 1024 * 1024 });
  const digest = createHash('sha256').update(content).digest('hex');
  if (content.length !== entry.bytes || digest !== entry.sha256) {
    throw new Error(`Entry mismatch: ${path}`);
  }
  const root = roots.get(path);
  if (root) {
    const html = content.toString('utf8');
    if (!html.includes(`id="${root}"`)) throw new Error(`Missing root #${root}: ${path}`);
    for (const match of html.matchAll(/href="([^"]+\.css)"/g)) {
      const stylesheet = posix.normalize(posix.join(posix.dirname(path), match[1]));
      if (!expected.has(stylesheet)) throw new Error(`Unpinned local CSS: ${path} → ${stylesheet}`);
    }
  }
}
for (const path of expected.keys()) if (!seen.has(path)) throw new Error(`Missing ZIP entry: ${path}`);
execFileSync('unzip', ['-tqq', archive], { stdio: 'pipe' });
console.log(
  `Verified full ZIP CRC (${listed.length} entries), ${expected.size} pinned entry hashes, ${bytes.length} archive bytes, SHA-256 ${sha256}.`,
);
