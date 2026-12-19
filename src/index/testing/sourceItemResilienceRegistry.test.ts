/**
 * Every source runs the item resilience suite (make-source-imports-resilient D13, task 3.2).
 *
 * The naming rule: the suite file of a source kind is `src/connectors/<folder>/<kind>.resilience.test.ts`, where
 * `<folder>` is the connector folder of the kind (`FOLDERS`). The file imports `sourceItemResilienceSuite` from
 * `src/index/testing/sourceItemResilience` and calls it. Every source kind must have this file.
 *
 * The 2 optional faults (`item-still-fails`, `held-refresh-fails`) are named in the harness's `optional` field, with a
 * setup or with the reason why the source cannot give the fault. Every suite file names both.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCE_KINDS, type SourceKind } from '../../source/kinds';
import { OPTIONAL_RESILIENCE_FAULTS } from './sourceItemResilience';

/** The connector folder of each kind. */
const FOLDERS: Readonly<Record<SourceKind, string>> = {
  gmail: 'gmail',
  'google-calendar': 'google-calendar',
  'google-contacts': 'google-contacts',
  'google-drive': 'google-drive',
  'outlook-mail': 'outlook-mail',
  slack: 'slack',
  whatsapp: 'whatsapp',
  'apple-mail': 'apple-mail',
  'apple-contacts': 'apple-contacts',
  'apple-calendar': 'apple-calendar',
  'apple-notes': 'apple-notes',
  imessage: 'imessage',
  obsidian: 'obsidian',
  teams: 'teams',
};
/**
 * Kinds whose acquisition does not run the source item pipeline, with the reason. Teams history pages go through
 * TeamsBatch and the Teams store (unify-teams-shared-surfaces D4); import-full-teams-history owns their faults.
 */
const NO_ITEM_PIPELINE: Readonly<Partial<Record<SourceKind, string>>> = {
  teams: 'Teams history pages go through TeamsBatch and the Teams store, not source items',
};
const ITEM_KINDS = SOURCE_KINDS.filter((kind) => NO_ITEM_PIPELINE[kind] === undefined);

const CONNECTORS = fileURLToPath(new URL('../../connectors', import.meta.url));

function suiteFile(kind: SourceKind): string {
  return join(CONNECTORS, FOLDERS[kind], `${kind}.resilience.test.ts`);
}

const IMPORTS_SUITE =
  /import\s*\{[^}]*\bsourceItemResilienceSuite\b[^}]*\}\s*from\s*['"][^'"]*index\/testing\/sourceItemResilience['"]/;
const CALLS_SUITE = /\bsourceItemResilienceSuite\s*\(/;
/** Obsidian has no item form fault: its file faults are access refusal or size. */
const NO_WIDESPREAD_FORM_FAULT: Readonly<Partial<Record<SourceKind, string>>> = {
  obsidian: 'local disk reads have no form-fault code',
};

describe('source item resilience registry', () => {
  it('has a connector folder for every source kind', () => {
    for (const kind of SOURCE_KINDS) expect(existsSync(join(CONNECTORS, FOLDERS[kind])), kind).toBe(true);
  });

  for (const kind of ITEM_KINDS) {
    it(`${kind} runs the item resilience suite`, () => {
      const file = suiteFile(kind);
      expect(existsSync(file), `${kind}: ${file} exists`).toBe(true);
      const text = readFileSync(file, 'utf8');
      expect(IMPORTS_SUITE.test(text), `${kind}: the file imports sourceItemResilienceSuite`).toBe(true);
      expect(CALLS_SUITE.test(text), `${kind}: the file calls sourceItemResilienceSuite`).toBe(true);
    });
    it(`${kind} proves the widespread form boundary or names why it cannot`, () => {
      const reason = NO_WIDESPREAD_FORM_FAULT[kind];
      if (reason) {
        expect(reason.length).toBeGreaterThan(0);
        return;
      }
      const text = readFileSync(suiteFile(kind), 'utf8');
      expect(
        /it\('stops the source when most |it\('stops the source with "needs an update" when most /.test(text),
        `${kind}: add a fixture test for widespread form failures`,
      ).toBe(true);
    });
  }

  // Review (acceptance suite): every source names each optional fault, with its setup or with the reason why the
  // source cannot give it.
  for (const fault of OPTIONAL_RESILIENCE_FAULTS) {
    it(`every source names the optional fault ${fault}`, () => {
      const names = new RegExp(`['"]${fault}['"]\\s*:`);
      const missing = ITEM_KINDS.filter((kind) => {
        const file = suiteFile(kind);
        return !existsSync(file) || !names.test(readFileSync(file, 'utf8'));
      });
      expect(missing, `${fault}: the kinds that do not name it`).toEqual([]);
    });
  }
});
