import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH_KIND = 'scratch-kind';

/** Exact file set rejected by both scratch typechecks for an unregistered non-chat kind. */
export const EXPECTED = [
  'src/db/apple/appleCalendar.ts',
  'src/db/apple/appleContactsRepository.ts',
  'src/db/apple/appleMail.ts',
  'src/db/ask/askThreadReader.test.ts',
  'src/db/contactManagementMigration.test.ts',
  'src/db/contacts/contactClustering.test.ts',
  'src/db/contacts/contactComposition.test.ts',
  'src/db/contacts/contactConsolidatedReads.test.ts',
  'src/db/contacts/contactConsolidationGuards.test.ts',
  'src/db/contacts/contactConsolidationRetention.test.ts',
  'src/db/contacts/contactConversation.ts',
  'src/db/contacts/contactDecisions.test.ts',
  'src/db/contacts/contactEntityKind.test.ts',
  'src/db/contacts/contactIdentityCapture.test.ts',
  'src/db/contacts/contactManagement.test.ts',
  'src/db/contacts/contactOwnAddresses.test.ts',
  'src/db/contacts/contactProjection.test.ts',
  'src/db/contacts/contactRecognition.test.ts',
  'src/db/contacts/contactRelations.test.ts',
  'src/db/contacts/contactSlack.test.ts',
  'src/db/contacts/contactWhatsapp.test.ts',
  'src/db/gmail/gmail.ts',
  'src/db/google/googleCalendar.ts',
  'src/db/google/googleContactsCards.ts',
  'src/db/google/googleContactsRepository.ts',
  'src/db/imessage/imessage.ts',
  'src/db/outlook-mail/outlookMail.ts',
  'src/db/rag/indexer.ts',
  'src/db/rag/scopedSearch.test.ts',
  'src/db/rag/testing.ts',
  'src/db/searchPlace.ts',
  'src/db/source/sourceCalendar.test.ts',
  'src/db/source/sourceRetrieval.ts',
  'src/db/source/sourceRetrievalLinkTrim.test.ts',
  'src/db/threads.ts',
  'src/db/unnamedCardNamesMigration.test.ts',
  'src/db/whatsapp/whatsapp.ts',
  'src/index/testing/sourceFixture.ts',
  'src/main/appleMailSourceDriver.ts',
  'src/main/ipc/contacts.test.ts',
  'src/main/runtime.ts',
  'src/main/slackSourceDriver.ts',
  'src/main/sourceControl.ts',
  'src/main/sourceRetention.ts',
  'src/main/sourceSyncCadence.ts',
  'src/main/sourceSyncCoordinator.test.ts',
  'src/main/sourceSyncRuntime.ts',
  'src/main/sourceSyncScheduler.ts',
  'src/main/sources/registry.ts',
  'src/main/workers/backfill-protocol.ts',
  'src/main/workers/backfill-worker.ts',
  'src/main/workers/reader-worker.test.ts',
  'src/mcp/sources.ts',
  'src/mcp/tools/getRecord.ts',
  'src/mcp/tools/listRecords.test.ts',
  'src/mcp/tools/records.ts',
  'src/renderer/src/components/DisconnectDialog.tsx',
  'src/renderer/src/components/ui/SourceLogo.tsx',
  'src/renderer/src/lib/openContent.ts',
  'src/renderer/src/lib/settingsBrands.ts',
  'src/shared/web/chat.ts',
  'src/shared/web/searchGroups.ts',
  'src/shared/web/sourceBrands.ts',
  'src/shared/web/sourceDescriptors.ts',
  'src/shared/web/sourceInspection.ts',
  'src/shared/web/types/sourceInspection.ts',
  'src/source/contract.test.ts',
  'src/source/contract.ts',
  'src/source/payloads/index.ts',
  'src/validation/mail-backends/provision.ts',
  'tests/sourceRegistries.test.ts',
];

function copyInputs(scratch) {
  for (const path of [
    'src',
    'tests',
    'tsconfig.node.json',
    'tsconfig.web.json',
    'package.json',
    'reader-media.lock.json',
    'pdfjs-host.lock.json',
    'pdfjs-assets.lock.json',
    'electron.vite.config.ts',
    'e2e/helpers/projects.ts',
    'scripts/lib',
    'scripts/check-new-source-kind.d.mts',
    'scripts/select-e2e.d.mts',
    'scripts/probe-hot-reads.ts',
    'scripts/probe-outlook-mail.ts',
  ]) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    cpSync(join(ROOT, path), join(scratch, path), { recursive: true });
  }
  symlinkSync(join(ROOT, 'node_modules'), join(scratch, 'node_modules'), 'dir');
}

function addScratchKind(scratch) {
  const kindsPath = join(scratch, 'src/source/kinds.ts');
  const kinds = readFileSync(kindsPath, 'utf8');
  const kindsAnchor = "  'outlook-mail',\n] as const;";
  if (!kinds.includes(kindsAnchor)) throw new Error('SOURCE_KINDS insertion point changed');
  writeFileSync(kindsPath, kinds.replace(kindsAnchor, `  'outlook-mail',\n  '${SCRATCH_KIND}',\n] as const;`));

  const metadataPath = join(scratch, 'src/shared/web/sourceRetrieval.ts');
  const metadata = readFileSync(metadataPath, 'utf8');
  const metadataAnchor = "  | { source: 'gmail'; threadKey:";
  if (!metadata.includes(metadataAnchor)) throw new Error('Renderer source union insertion point changed');
  writeFileSync(
    metadataPath,
    metadata.replace(
      metadataAnchor,
      `  | { source: '${SCRATCH_KIND}'; threadKey: string | null; labels: string[]; participants: RetrievalIdentifier[] }\n${metadataAnchor}`,
    ),
  );
}

function typecheck(scratch, config) {
  try {
    execFileSync(join(ROOT, 'node_modules/.bin/tsc'), ['--noEmit', '--pretty', 'false', '-p', config], {
      cwd: scratch,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    return '';
  } catch (error) {
    if (error.status !== 2) throw error;
    return error.stdout;
  }
}

function failingFiles(output) {
  const files = new Set();
  for (const line of output.split('\n')) {
    const match = /^(.+?)\(\d+,\d+\): error TS\d+:/.exec(line);
    if (match) files.add(match[1].replaceAll('\\', '/'));
  }
  return files;
}

function tableFor(file) {
  if (file === 'src/source/payloads/index.ts') return 'Payload validator';
  if (file.startsWith('src/source/')) return 'Payload contract';
  if (file === 'src/shared/web/sourceDescriptors.ts') return 'Display descriptor';
  if (file === 'src/shared/web/sourceInspection.ts') return 'Inspection and Inbox feed';
  if (file === 'src/shared/web/sourceBrands.ts') return 'Brand';
  if (file === 'src/shared/web/searchGroups.ts') return 'Search group';
  if (file === 'src/shared/web/chat.ts') return 'Chat classification';
  if (file === 'src/db/source/sourceRetrieval.ts') return 'Retrieval repository';
  if (file.endsWith('.test.ts')) return 'Dependent test';
  if (file === 'src/main/sources/registry.ts' || file === 'src/main/index.ts') return 'Source module';
  if (file.includes('sourceRetention')) return 'Retention';
  if (file.includes('sourceSync')) return 'Sync lane and cadence';
  if (file === 'src/main/sourceControl.ts') return 'Settings order';
  if (
    /^src\/db\/(?:appleCalendar|appleContactsRepository|appleMail|gmail|googleCalendar|googleContactsCards|googleContactsRepository|imessage|whatsapp)\.ts$/.test(
      file,
    )
  )
    return 'Repository caller';
  if (
    file.includes('/rag/') ||
    file.startsWith('src/mcp/') ||
    file === 'src/db/threads.ts' ||
    file === 'src/db/contacts/contactConversation.ts'
  )
    return 'Search and Ask switch';
  if (file.startsWith('src/renderer/')) return 'Renderer switch';
  return 'Source-kind caller';
}

export function checkNewSourceKind() {
  const scratch = mkdtempSync(join(tmpdir(), 'brief-new-source-kind-'));
  try {
    copyInputs(scratch);
    addScratchKind(scratch);
    const output = ['tsconfig.node.json', 'tsconfig.web.json'].map((config) => typecheck(scratch, config)).join('\n');
    const actual = [...failingFiles(output)].sort();
    for (const file of actual.sort((a, b) => tableFor(a).localeCompare(tableFor(b)) || a.localeCompare(b)))
      process.stdout.write(`${tableFor(file)}: ${file}\n`);
    process.stdout.write(`Count: ${actual.length}\n`);
    const missing = EXPECTED.filter((file) => !actual.includes(file));
    const extra = actual.filter((file) => !EXPECTED.includes(file));
    if (missing.length || extra.length) {
      process.stderr.write(`Missing: ${missing.join(', ') || '(none)'}\nUnexpected: ${extra.join(', ') || '(none)'}\n`);
      return false;
    }
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (!checkNewSourceKind()) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
