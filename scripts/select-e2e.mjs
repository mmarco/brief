import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIVE_SPEC, PERSONAL_SPEC, REAL_SPEC, REFERENCE_SPEC } from './e2e-execution.mjs';

const SOURCE_FLAGS = {
  gmail: 'BRIEF_GMAIL_FIXTURE',
  imessage: 'BRIEF_IMESSAGE_FIXTURE',
  'apple-mail': 'BRIEF_APPLE_MAIL_FIXTURE',
  'apple-notes': 'BRIEF_APPLE_NOTES_FIXTURE',
  contacts: 'BRIEF_CONTACTS_FIXTURE',
  whatsapp: 'BRIEF_WHATSAPP_FIXTURE',
  obsidian: 'BRIEF_OBSIDIAN_FIXTURE',
  slack: 'BRIEF_SLACK_FIXTURE',
};
const SOURCE_NAMES = {
  gmail: ['gmail'],
  imessage: ['imessage'],
  'apple-mail': ['apple-mail', 'appleMail'],
  'apple-notes': ['apple-notes', 'appleNotes'],
  contacts: ['apple-contacts', 'contacts', 'contact'],
  whatsapp: ['whatsapp'],
  obsidian: ['obsidian'],
  slack: ['slack'],
};
const AREA_PAGES = {
  ask: ['AskPage'],
  attention: ['ContactListPage', 'InboxPage'],
  // Chat components also draw Inbox's Threads, Drafts and Sent views (consolidate-inbox-filters).
  chat: ['InboxPage', 'ChatFavoritesPage', 'ChatComposePage', 'ChatConversationPage', 'ChatSourcesPage'],
  'contact-conversation': ['ContactPage'],
  contacts: ['ContactListPage', 'ContactPage', 'IdentitiesPage'],
  content: ['ContentPage', 'InspectedContentPage'],
  'content-detail': ['InspectedContentPage', 'InboxPage'],
  inbox: ['InboxPage'],
  markdown: ['ContentPage', 'InspectedContentPage', 'AskPage', 'InboxPage'],
  obsidian: ['SettingsPage'],
  priorities: ['PrioritiesPage'],
  settings: ['SettingsPage'],
  // The sidebar's Inbox filters and their counts are on every page (consolidate-inbox-filters).
  sidebar: ['*'],
  slack: ['SettingsPage'],
  ui: ['*'],
  whatsapp: ['SettingsPage'],
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalize = (file) => file.replaceAll('\\', '/').replace(/^\.\//, '');

function sourceKind(file) {
  const connector = /^src\/connectors\/([^/]+)\//.exec(file)?.[1];
  const source = /^src\/main\/sources\/([^/]+)\//.exec(file)?.[1];
  const driver = /^src\/main\/([^/]+)SourceDriver\.ts$/.exec(file)?.[1];
  const db = /^src\/db\/(?:[^/]+\/)?([^/]+)\.ts$/.exec(file)?.[1];
  for (const [kind, names] of Object.entries(SOURCE_NAMES)) {
    if (names.some((name) => connector === name || source === name || driver === name || db?.startsWith(name))) {
      return kind;
    }
  }
  return null;
}

function isHub(file) {
  return (
    file.startsWith('src/shared/web/ipc/') ||
    file.startsWith('src/db/migrations/') ||
    file.startsWith('src/preload/') ||
    [
      'src/main/ipc/registry.ts',
      'src/main/ipc/compose.ts',
      'src/main/workers/reader-protocol.ts',
      'src/main/index.ts',
      'src/db/index.ts',
      'package.json',
      'playwright.config.ts',
      'playwright.parallel.config.ts',
      'scripts/e2e-execution.mjs',
      'scripts/run-e2e-targeted.mjs',
      'scripts/run-e2e-shard.mjs',
    ].includes(file) ||
    /^electron\.vite\.config\.[^/]+$/.test(file)
  );
}

function changedLines(patch) {
  const lines = [];
  let lineNumber = 0;
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      lineNumber = Number(hunk[1]);
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      lines.push({ number: lineNumber, text: line.slice(1) });
      lineNumber += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      lines.push({ number: lineNumber, text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      lineNumber += 1;
    }
  }
  return lines;
}

function touchedExports(content, patch) {
  const declarations = [];
  for (const [index, line] of content.split('\n').entries()) {
    const match = /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)\b/.exec(line);
    if (match) declarations.push({ number: index + 1, name: match[1] });
  }
  const names = new Set();
  for (const line of changedLines(patch)) {
    const removed = /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)\b/.exec(
      line.text,
    );
    if (removed) names.add(removed[1]);
    const owner = declarations.findLast((declaration) => declaration.number <= line.number);
    if (owner) names.add(owner.name);
  }
  return [...names];
}

function ipcNames(patch) {
  const names = new Set();
  for (const line of changedLines(patch)) {
    for (const match of line.text.matchAll(/(?:brief:|REQUEST_CHANNELS\.)([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
  }
  return [...names];
}

function importedPaths(spec) {
  const paths = [];
  for (const match of spec.content.matchAll(/(?:from\s*|import\s*|require\()\s*['"]([^'"]+)['"]/g)) {
    const target = match[1];
    if (!target?.startsWith('.')) continue;
    const resolved = posix.normalize(posix.join(posix.dirname(spec.path), target));
    if (resolved.startsWith('e2e/')) paths.push(resolved);
  }
  return paths;
}

/** Follow test helpers only: product modules remain the selector's inputs, not a second code index. */
function withHelpers(spec, helpers) {
  const dependencies = new Set();
  const bodies = [spec.content];
  const pending = [spec];
  const visited = new Set([spec.path]);
  while (pending.length) {
    for (const path of importedPaths(pending.pop())) {
      const candidates = [path, `${path}.ts`, `${path}.tsx`, `${path}.mjs`, `${path}/index.ts`];
      for (const candidate of candidates) dependencies.add(candidate);
      const found = candidates.find((candidate) => Object.hasOwn(helpers, candidate));
      if (!found || visited.has(found)) continue;
      visited.add(found);
      bodies.push(helpers[found]);
      pending.push({ path: found, content: helpers[found] });
    }
  }
  return { ...spec, content: bodies.join('\n'), dependencies };
}

function pageRoutes(appSource) {
  const routes = new Map();
  for (const match of appSource.matchAll(/<Route\s+path="([^"]+)"\s+element=\{<([A-Za-z_$][\w$]*)/g)) {
    const [, route, page] = match;
    if (route === '*' || !page.endsWith('Page')) continue;
    routes.set(page, [...(routes.get(page) ?? []), route]);
  }
  // The catch-all route opens Priorities, the home page (add-inbox-priorities D10).
  routes.set('PrioritiesPage', ['/']);
  return routes;
}

function visitsRoute(content, route) {
  if (route === '/') return /['"`]#?\/['"`]/.test(content);
  const pattern = escapeRegExp(route).replace(/:[A-Za-z_$][\w$]*/g, '[^/?#\\s\'"`]+');
  return new RegExp(`(?:#)?${pattern}(?=[/?#\\s'"\x60]|$)`).test(content);
}

/** Select gate specs from text prepared by the CLI; reasons remain deterministic for review. */
export function selectE2e(changedFiles, diffText, specIndex) {
  const specs = specIndex.specs
    .filter((spec) => ![REAL_SPEC, REFERENCE_SPEC, PERSONAL_SPEC, LIVE_SPEC].some((pattern) => pattern.test(spec.path)))
    .map((spec) => withHelpers(spec, specIndex.helpers ?? {}))
    .sort((a, b) => a.path.localeCompare(b.path));
  const reasons = {};
  const add = (spec, reason) => {
    (reasons[spec.path] ??= []).push(reason);
  };
  const quick = specs.find((spec) => spec.path === 'e2e/qa-quick.spec.ts');
  if (quick) add(quick, 'always: qa-quick');
  const routes = pageRoutes(specIndex.appSource);
  const files = [...new Set(changedFiles.map(normalize))].sort();
  const full = files.some(isHub);
  if (full) {
    const hubs = files.filter(isHub).join(', ');
    for (const spec of specs) add(spec, `shared hub: ${hubs}`);
  } else {
    for (const file of files) {
      const detail = diffText[file] ?? { patch: '', content: '' };
      if (/^e2e\/[^/]+\.spec\.ts$/.test(file)) {
        const spec = specs.find((candidate) => candidate.path === file);
        if (spec) add(spec, `changed spec: ${file}`);
      }
      if (file.startsWith('e2e/helpers/')) {
        for (const spec of specs) if (spec.dependencies.has(file)) add(spec, `imports changed helper: ${file}`);
      }
      if (!file.startsWith('src/')) continue;
      const stem = basename(file).replace(/\.[^.]+$/, '');
      const exports = touchedExports(detail.content, detail.patch);
      const requests = ipcNames(detail.patch);
      const kind = sourceKind(file);
      const flag = kind ? SOURCE_FLAGS[kind] : null;
      const page = /^src\/renderer\/src\/pages\/(?:[^/]+\/)?([A-Za-z_$][\w$]*Page)\.tsx$/.exec(file)?.[1];
      const area = /^src\/renderer\/src\/components\/([^/]+)\//.exec(file)?.[1];
      const routePaths = [
        ...new Set(
          [...(page ? [page] : []), ...(area ? (AREA_PAGES[area] ?? []) : [])].flatMap((name) =>
            name === '*' ? [...routes.values()].flat() : (routes.get(name) ?? []),
          ),
        ),
      ];
      for (const spec of specs) {
        if (spec.content.includes(stem)) add(spec, `mentions ${stem}: ${file}`);
        for (const name of exports) {
          if (new RegExp(`\\b${escapeRegExp(name)}\\b`).test(spec.content))
            add(spec, `mentions changed export ${name}: ${file}`);
        }
        for (const name of requests) {
          if (new RegExp(`(?:window\\.brief|brief\\(\\))\\.${escapeRegExp(name)}\\b`).test(spec.content)) {
            add(spec, `calls changed IPC ${name}: ${file}`);
          }
        }
        if (flag && spec.content.includes(flag)) add(spec, `uses ${flag}: ${file}`);
        for (const route of routePaths) if (visitsRoute(spec.content, route)) add(spec, `visits ${route}: ${file}`);
      }
    }
  }
  const selected = Object.keys(reasons).sort();
  return {
    full,
    specs: selected,
    reasons: Object.fromEntries(selected.map((spec) => [spec, [...new Set(reasons[spec])]])),
  };
}

export function createSpecIndex(root = process.cwd()) {
  const directory = join(root, 'e2e');
  const helpers = {};
  const visit = (relative) => {
    const path = join(root, relative);
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && /\.(?:ts|tsx|mjs)$/.test(file)) helpers[file] = readFileSync(join(root, file), 'utf8');
    }
  };
  visit('e2e/helpers');
  return {
    specs: readdirSync(directory)
      .filter((file) => file.endsWith('.spec.ts'))
      .map((file) => ({ path: `e2e/${file}`, content: readFileSync(join(directory, file), 'utf8') })),
    appSource: readFileSync(join(root, 'src/renderer/src/App.tsx'), 'utf8'),
    helpers,
  };
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function changedFromGit(base) {
  const files = new Set();
  for (const args of [
    ['diff', '--name-only', `${base}...HEAD`],
    ['diff', '--name-only', 'HEAD'],
    ['ls-files', '--others', '--exclude-standard'],
  ]) {
    for (const file of git(args).split('\n')) if (file) files.add(normalize(file));
  }
  const details = {};
  for (const file of files) {
    // Documentation and binary agent evidence affect neither symbol nor IPC matching.
    if (!/^(?:src|e2e)\/.*\.(?:ts|tsx|js|mjs)$/.test(file)) continue;
    const patch =
      git(['diff', '--unified=0', `${base}...HEAD`, '--', file]) + git(['diff', '--unified=0', 'HEAD', '--', file]);
    const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
    details[file] = {
      patch:
        patch ||
        `@@ -0,0 +1,${content.split('\n').length} @@\n${content
          .split('\n')
          .map((line) => `+${line}`)
          .join('\n')}`,
      content,
    };
  }
  return { files: [...files], details };
}

function main(args) {
  let base = 'origin/main';
  let json = false;
  let explain = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--base') {
      base = args[++index];
      if (!base) throw new Error('--base requires a ref');
    } else if (arg === '--json') json = true;
    else if (arg === '--explain') explain = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const { files, details } = changedFromGit(base);
  const result = selectE2e(files, details, createSpecIndex());
  if (explain) for (const spec of result.specs) process.stderr.write(`${spec}: ${result.reasons[spec].join('; ')}\n`);
  if (json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else process.stdout.write(`${result.full ? 'FULL\n' : ''}${result.specs.join('\n')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
