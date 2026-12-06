/**
 * How many places a new window read touches (refactoring-roadmap-2026-10 D11, task 8.4).
 *
 * A reader read the window asks for, forwarded unchanged, is declared in
 * three places and no others:
 *
 *   1. the declaration pair in src/shared/web/ipc/: its channel in
 *      channels.ts (the preload's zod-free list) and its arguments, result
 *      and `read: '<read name>'` in contract.ts;
 *   2. its db domain's reads table (src/db/<domain>/<domain>Reads.ts), with its priority;
 *   3. the hook that consumes it in the renderer.
 *
 * Nothing in src/main changes: the domain's request union is derived from its
 * handlers, the forward is built by src/main/ipc/forward.ts from the contract,
 * and READS and READ_PRIORITY are composed from the db tables.
 *
 * The test makes exactly those edits to in-memory copies (no file on disk is
 * written), type-checks the files they reach with an in-memory TypeScript
 * program (compose.ts's full `Handlers`, forward.ts's fit check, READS, the
 * hook), and then drops each place in turn to show it is needed.
 */
import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import ts from 'typescript';

const ROOT = resolve(__dirname, '..');
const at = (path: string): string => resolve(ROOT, path);

interface Edit {
  /** The place this edit belongs to; channels.ts and contract.ts are one place, the declaration. */
  place: 'declaration' | 'reads table' | 'hook';
  path: string;
  /** Insert `text` after `anchor` in the file, or create the file when there is no anchor. */
  anchor?: string;
  text: string;
}

const EDITS: Edit[] = [
  {
    place: 'declaration',
    path: 'src/shared/web/ipc/channels.ts',
    anchor: 'export const REQUEST_CHANNELS = {\n',
    text: "  scratchRead: 'brief:scratchRead',\n",
  },
  {
    place: 'declaration',
    path: 'src/shared/web/ipc/contract.ts',
    anchor: 'export const REQUESTS = {\n',
    text: "  scratchRead: request<number>()(REQUEST_CHANNELS.scratchRead, z.tuple([id]), { read: 'scratchRead', execution: 'reader' }),\n",
  },
  {
    place: 'declaration',
    path: 'src/shared/web/ipc/channels.ts',
    anchor: 'export const BACKGROUND_READ_REQUEST_NAMES = [\n',
    text: "  'scratchRead',\n",
  },
  {
    place: 'reads table',
    path: 'src/db/contacts/contactReads.ts',
    anchor: 'export const contactReads = {\n',
    text: '  scratchRead: count((_db: Db, contactId: string) => contactId.length),\n',
  },
  {
    place: 'hook',
    path: 'src/renderer/src/hooks/useScratchRead.ts',
    text: [
      "import { brief } from '../lib/brief';",
      "export const readScratch = (): Promise<number> => brief().scratchRead('c-1');",
      '',
    ].join('\n'),
  },
];

/** What must still type-check with the edits: every check a missing place would trip. */
const CHECKED = [
  'src/main/ipc/compose.ts',
  'src/main/ipc/forward.ts',
  'src/main/workers/reader-protocol.ts',
  'src/shared/web/ipc/contract.ts',
  'src/shared/web/ipc/channels.ts',
  'src/db/contacts/contactReads.ts',
  'src/renderer/src/hooks/useScratchRead.ts',
].map(at);
/** The renderer's view of `window.brief` (the preload's declaration), which `brief()` returns. */
const RENDERER_GLOBALS = at('src/preload/global.d.ts');

function compilerOptions(): ts.CompilerOptions {
  const file = at('tsconfig.node.json');
  const config = ts.readConfigFile(file, (p) => ts.sys.readFile(p));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT, undefined, file);
  // Only diagnostics are wanted; the project's composite/incremental settings write nothing here.
  const { tsBuildInfoFile: _unused, ...rest } = parsed.options;
  void _unused;
  // The hook is renderer code calling `brief()` (src/renderer/src/lib/brief.ts), typed by `Window`.
  const lib = [...(rest.lib ?? []), 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'];
  return { ...rest, lib, noEmit: true, composite: false, incremental: false };
}

let previous: ts.Program | undefined;
const options = compilerOptions();

/** Diagnostics of CHECKED with these edits applied in memory. */
function diagnostics(edits: Edit[]): string[] {
  const overrides = new Map<string, string>();
  for (const edit of edits) {
    const path = at(edit.path);
    if (edit.anchor === undefined) {
      overrides.set(path, edit.text);
      continue;
    }
    const source = overrides.get(path) ?? ts.sys.readFile(path);
    if (source === undefined || !source.includes(edit.anchor))
      throw new Error(`${edit.path} no longer has the anchor ${JSON.stringify(edit.anchor)}: update this test`);
    overrides.set(path, source.replace(edit.anchor, edit.anchor + edit.text));
  }
  const host = ts.createCompilerHost(options, true);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (p) => overrides.get(resolve(p)) ?? readFile(p);
  host.fileExists = (p) => overrides.has(resolve(p)) || fileExists(p);
  host.getSourceFile = (p, lang, onError, create) => {
    const text = overrides.get(resolve(p));
    return text !== undefined ? ts.createSourceFile(p, text, lang, true) : getSourceFile(p, lang, onError, create);
  };
  const roots = CHECKED.filter((p) => overrides.has(p) || ts.sys.fileExists(p));
  const program = ts.createProgram({
    rootNames: [...roots, RENDERER_GLOBALS],
    options,
    host,
    ...(previous ? { oldProgram: previous } : {}),
  });
  previous = program;
  return roots.flatMap((p) => {
    const file = program.getSourceFile(p);
    if (!file) return [`${p}: not in the program`];
    return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map(
      (d) => `${p.slice(ROOT.length + 1)}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n').split('\n')[0]}`,
    );
  });
}

describe('a new reader read the window asks for', () => {
  it('touches at most three places: the channels.ts + contract.ts declaration, its db reads table and its hook', () => {
    expect(diagnostics([])).toEqual([]);
    // Sufficient: these edits alone type-check, with no change under src/main.
    expect(diagnostics(EDITS)).toEqual([]);
    const places = new Set(EDITS.map((e) => e.place));
    const files = new Set(EDITS.map((e) => e.path));
    expect(
      places.size,
      `A new read must touch at most three places (the channels.ts + contract.ts declaration, the db reads table, ` +
        `the consuming hook); it touched ${places.size}: ${[...files].join(', ')}`,
    ).toBeLessThanOrEqual(3);
    expect([...files].filter((f) => f.startsWith('src/main/'))).toEqual([]);
  }, 180_000);

  it('needs each of those places: without one, the typecheck names what is missing', () => {
    const without = (path: string) => diagnostics(EDITS.filter((e) => e.path !== path)).join('\n');
    // The channel alone, without its contract entry, breaks the declaration pair's key check.
    expect(without('src/shared/web/ipc/contract.ts')).toMatch(/scratchRead/);
    // The contract entry alone, without its channel.
    expect(without('src/shared/web/ipc/channels.ts')).toMatch(/scratchRead/);
    // A forward to a read no db table declares.
    expect(without('src/db/contacts/contactReads.ts')).toMatch(/its read is not in READS/);
  }, 180_000);
});
