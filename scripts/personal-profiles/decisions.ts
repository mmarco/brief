/**
 * The contributor's decisions for the personal test profiles (add-personal-test-profiles design D2). The setup routine
 * writes them to `decisions.json` in the owned root with mode 0600. The file holds personal values (the allowlist), so
 * a refusal names the field and the reason, and never a value.
 *
 * The schema and its check are in src/shared/node/liveTestDecisions.ts, because the live test send guard of the app
 * reads the same file (design D12). This module reads and writes the file, and re-exports the schema.
 *
 * `decisions.example.json` beside this module shows the form with reserved example values only.
 */
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import {
  checkDecisionsFileFacts,
  decisionsFromText,
  parseDecisions,
  type PartialDecisions,
  type PersonalDecisions,
} from '../../src/shared/node/liveTestDecisions';

export {
  DECISIONS_VERSION,
  DEFAULT_SAMPLE_FRACTION,
  DEFAULT_SEND_LIMIT,
  SELF,
  DECISION_FIELDS,
  DecisionsError,
  parseDecisions,
  missingDecisions,
  type AllowlistEntry,
  type DateWindow,
  type PersonalDecisions,
  type DecisionField,
  type PartialDecisions,
  type DecisionsRefusal,
} from '../../src/shared/node/liveTestDecisions';

/** Reads and checks the decisions file. Refuses a link and a mode other than 0600. */
export function readDecisionsFile(path: string): PersonalDecisions;
export function readDecisionsFile(path: string, options: { partial: true }): PartialDecisions;
export function readDecisionsFile(path: string, options: { partial?: boolean } = {}): PartialDecisions {
  checkDecisionsFileFacts(lstatSync(path));
  const text = readFileSync(path, 'utf8');
  return options.partial ? decisionsFromText(text, { partial: true }) : decisionsFromText(text);
}

/** Checks complete decisions and writes them with mode 0600. A new file replaces the old one in one rename. */
export function writeDecisionsFile(path: string, decisions: PersonalDecisions): void {
  const checked = parseDecisions(JSON.parse(JSON.stringify(decisions)) as unknown);
  const next = `${path}.${process.pid}.tmp`;
  rmSync(next, { force: true });
  writeFileSync(next, `${JSON.stringify(checked, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}
