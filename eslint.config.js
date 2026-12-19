// ESLint for Brief (refactoring-roadmap-2026-10, design.md D10): a deliberately
// small set of type-aware rules that catch real defects. Style belongs to
// Prettier; layering and import cycles belong to tests/architecture.test.ts;
// type roles to tests/designTokens.test.ts. Add a rule only with a decision.
//
// D10's `no-restricted-imports` for the retired design-token aliases is not
// configured: the aliases (--bg, --fg, --muted, --accent, --serif, --sans,
// --mono) are CSS custom properties, not importable modules, and
// tests/designTokens.test.ts already fails on any use of them.
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      'out/**',
      'dist/**',
      'dist-dev/**',
      'release/**',
      'storybook-static/**',
      'node_modules/**',
      'resources/**',
      'seeds/**',
      'docs/**',
      'openspec/**',
      '.claude/**',
      '.agents/**',
      '.superpowers/**',
      '.repowise/**',
      '**/native/build/**',
    ],
  },
  {
    // Older code carries disable comments for rules this config does not
    // enable (no-console, no-var-requires, …); they are inert, not errors.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // Files in tsconfig.node.json or tsconfig.web.json use their own
        // project, and the e2e specs and helpers use e2e/tsconfig.json (the
        // nearest tsconfig.json; it extends tsconfig.node.json and excludes
        // the e2e helpers tsconfig.node.json already includes, since
        // typescript-eslint refuses a file that is in two projects). The
        // scripts and remaining root configs belong to none, so they are checked
        // against tsconfig.node.json's options; the scripts glob leaves out
        // the scripts tsconfig.node.json includes, for the same reason.
        projectService: {
          allowDefaultProject: [
            'vitest.config.ts',
            'scripts/!(probe-hot-reads|probe-outlook-mail|component-census|browser-session-check).ts',
            'tools/browser-sandbox/*.test.ts',
            'tools/browser-sandbox/*.spec.ts',
            'tools/browser-sandbox/playwright.config.ts',
            'website/pages/.vitepress/config.mts',
            'website/pages/.vitepress/theme/index.ts',
          ],
          defaultProject: 'tsconfig.node.json',
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 256,
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true, requireDefaultForNonUnion: false },
      ],
      // A warning, so an `any` with its inline justification stays visible
      // without failing the check (CLAUDE.md: no `any` without one).
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
);
