/**
 * correct-planning-documents: the facts OpenSpec injects into every plan
 * (openspec/config.yaml) and ARCHITECTURE.md's Preferences section must not
 * drift from the code again. The config lists the source kinds and the worker
 * entry files by their identifiers, and neither document states a schema or
 * preferences version as a number: each names the constant that holds it.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { SOURCE_KINDS } from '../src/source/contract';
import { platformCapabilities } from '../src/shared/web/platformCapabilities';

const root = join(import.meta.dirname, '..');
const config = parse(readFileSync(join(root, 'openspec', 'config.yaml'), 'utf8')) as { context?: unknown };
const context = typeof config.context === 'string' ? config.context : '';
const architecture = readFileSync(join(root, 'docs', 'ARCHITECTURE.md'), 'utf8');
const claude = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
const migrations = readFileSync(join(root, 'docs', 'migrations.md'), 'utf8');

/** The comma-separated items after `label`, up to the first semicolon. */
function listAfter(text: string, label: string): string[] {
  const start = text.indexOf(label);
  if (start < 0) return [];
  const rest = text.slice(start + label.length);
  const end = rest.indexOf(';');
  return (end < 0 ? '' : rest.slice(0, end))
    .split(',')
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** Current-version numbers stated in prose. A named migration ("migration 044") is history and allowed. */
function statedVersions(text: string): string[] {
  return [
    ...text.matchAll(
      /\bschema(?:\s+is\s+at)?\s+\d{3}\b|\bpreferences\s+v\d+\b|PREFS_VERSION\s*=\s*\d+|Preferences \(v\d+\)/gi,
    ),
  ].map((m) => m[0].replace(/\s+/g, ' '));
}

describe('planning documents', () => {
  it('keeps the shared instructions and Claude adapter within their index budget', () => {
    for (const instructions of [agents, claude]) {
      const lineCount = instructions.split(/\r?\n/).length - (instructions.endsWith('\n') ? 1 : 0);
      expect(lineCount).toBeLessThanOrEqual(700);
    }
  });

  it('keeps every docs Markdown path named in the instruction documents available', () => {
    const paths = [...`${agents}\n${claude}`.matchAll(/\bdocs\/[A-Za-z0-9_./*-]+\.md\b/g)]
      .map((match) => match[0])
      .filter((path) => !path.includes('*'));
    expect(paths.length).toBeGreaterThan(0);
    expect([...new Set(paths)].filter((path) => !existsSync(join(root, path)))).toEqual([]);
  });

  it('reads the config context', () => {
    expect(context.length).toBeGreaterThan(0);
  });

  it('lists exactly the source kinds the code has', () => {
    expect(listAfter(context, 'Source kinds:').sort()).toEqual([...SOURCE_KINDS].sort());
  });

  it('lists exactly the worker entry files under src/main/workers', () => {
    const workers = readdirSync(join(root, 'src', 'main', 'workers')).filter((f) => f.endsWith('-worker.ts'));
    expect(workers.length).toBeGreaterThan(0);
    expect(listAfter(context, 'Worker entries:').sort()).toEqual(workers.sort());
  });

  it('names the constants instead of stating a schema or preferences version', () => {
    expect(statedVersions(context)).toEqual([]);
    expect(statedVersions(architecture)).toEqual([]);
    expect(context).toContain('LATEST_SCHEMA_VERSION');
    expect(agents).toContain('LATEST_SCHEMA_VERSION');
    expect(migrations).toContain('LATEST_SCHEMA_VERSION');
    expect(context).toContain('PREFS_VERSION');
    expect(architecture).toContain('PREFS_VERSION');
  });

  it('tells a stated version from a named migration', () => {
    expect(statedVersions('Schema 039 (legacy tables dropped); preferences\n v16')).toEqual([
      'Schema 039',
      'preferences v16',
    ]);
    expect(statedVersions('The schema is at 053.')).toEqual(['schema is at 053']);
    expect(statedVersions('`PREFS_VERSION = 13`, under ## Preferences (v13)')).toEqual([
      'PREFS_VERSION = 13',
      'Preferences (v13)',
    ]);
    expect(statedVersions('migration 044 adds two indexes; a file older than v16 reads with no model saved')).toEqual(
      [],
    );
  });
});

describe('Windows support documentation', () => {
  it('names exactly the eight Windows acquisition sources and keeps validation explicit', () => {
    const support = readFileSync(join(root, 'docs/validation/windows-platform-support.md'), 'utf8');
    const documented = [...support.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]);
    expect(documented.sort()).toEqual([...platformCapabilities('win32').sources].sort());
    expect(support).toContain('Full parity remains incomplete');
    expect(support).toContain('windows-parity-acceptance.md');
  });
  it('retains the macOS shared bundle identity in both instruction documents', () => {
    for (const instructions of [claude, agents]) {
      expect(instructions).toContain('On macOS');
      expect(instructions).toContain('$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app');
    }
  });
});
