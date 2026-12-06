import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isTestFile, ROOT } from './architecture/importGraph';
import { SOURCE_RULES, type SourceFile } from './architecture/sourceRules';

function productionSources(): SourceFile[] {
  const files: SourceFile[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        visit(full);
        continue;
      }
      if (!/\.tsx?$/.test(name) || name.endsWith('.d.ts')) continue;
      const path = relative(ROOT, full).replaceAll('\\', '/');
      if (isTestFile(path) || /(^|\/)[^/]*fixture[^/]*\.tsx?$/i.test(path)) continue;
      files.push({ path, text: readFileSync(full, 'utf8') });
    }
  };
  visit(join(ROOT, 'src'));
  return files;
}

describe('production source rules', () => {
  const files = productionSources();

  it('walks production source once and reports every violated rule with path and line', () => {
    expect(files.length).toBeGreaterThan(100);
    const failures = files.flatMap((file) =>
      SOURCE_RULES.flatMap((rule) => {
        const violation = rule.violates(file);
        return violation ? [`${rule.id}: ${file.path}:${violation}`] : [];
      }),
    );
    expect(failures).toEqual([]);
  });
});

describe('each source rule catches a scratch violation', () => {
  const counterexamples: Record<string, SourceFile> = {
    'no-dangerous-html': {
      path: 'src/renderer/src/components/Scratch.tsx',
      text: 'export const Scratch = () => <div dangerouslySetInnerHTML={{ __html: "bad" }} />;',
    },
    'apple-time-owner': { path: 'src/connectors/apple-notes/scratch.ts', text: 'const epoch = 978307200000;' },
    'no-node-readline': {
      path: 'src/connectors/imessage/scratch.ts',
      text: "import { createInterface } from 'node:readline';",
    },
    'dev-check-owner': { path: 'src/main/scratch.ts', text: 'const dev = !app.isPackaged;' },
    'phone-normalizer-owner': {
      path: 'src/db/scratch.ts',
      text: "import { parsePhoneNumberFromString } from 'libphonenumber-js';",
    },
    'no-whatsapp-session-db': {
      path: 'src/connectors/whatsapp/scratch.ts',
      text: "const forbidden = 'session.db';",
    },
    'stored-markdown-no-link-trim': {
      path: 'src/shared/node/markdown.ts',
      text: "import { trimLinks } from './linkTrim';",
    },
    'gmail-no-gog-token-write': {
      path: 'src/connectors/gmail/scratch.ts',
      text: "const args = ['auth', 'add'];",
    },
    'profile-reclaim-owner': { path: 'src/db/scratch.ts', text: "db.pragma('auto_vacuum = INCREMENTAL');" },
    'no-incremental-google-scopes': {
      path: 'src/connectors/gmail/scratch.ts',
      text: "url.searchParams.set('include_granted_scopes', 'true');",
    },
    'slack-memory-session': {
      path: 'src/main/sources/slack/scratch.ts',
      text: "const partition = 'persist:slack-sign-in';",
    },
    'worker-unhandled-rejection': { path: 'src/main/workers/scratch-worker.ts', text: 'process.on("message", run);' },
  };

  for (const rule of SOURCE_RULES) {
    it(`${rule.id} reports its synthetic violation`, () => {
      const example = counterexamples[rule.id];
      expect(example, `missing scratch case for ${rule.id}`).toBeDefined();
      expect(rule.violates(example!)).toMatch(/^line \d+:/);
    });
  }

  it('covers exactly the declared rules', () => {
    expect(Object.keys(counterexamples).sort()).toEqual(SOURCE_RULES.map((rule) => rule.id).sort());
  });

  it('ignores comments and test or fixture files', () => {
    const scopes = SOURCE_RULES.filter((rule) => rule.id === 'no-incremental-google-scopes');
    expect(scopes[0]!.violates({ path: 'src/connectors/gmail/auth.ts', text: '// include_granted_scopes' })).toBeNull();
    expect(isTestFile('src/connectors/gmail/auth.test.ts')).toBe(true);
    expect(isTestFile('src/validation/scratch.ts')).toBe(true);
  });
});
