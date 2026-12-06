/**
 * electron-vite config — wires up main, preload, and renderer bundles.
 *
 *   ┌──────────────────────────────────────────────────────────┐
 *   │  Brief (Electron)                                        │
 *   ├──────────────────────────────────────────────────────────┤
 *   │  main      ──▶ src/main/index.ts                         │
 *   │              + src/db/, src/connectors/, src/index/      │
 *   │              (Node API, owns DB, runs connectors)        │
 *   ├──────────────────────────────────────────────────────────┤
 *   │  preload   ──▶ src/preload/index.ts                      │
 *   │              (contextBridge — exposes typed IPC to       │
 *   │              renderer as window.brief)                   │
 *   ├──────────────────────────────────────────────────────────┤
 *   │  renderer  ──▶ src/renderer/src/main.tsx (+ React)       │
 *   │              (DOM, no Node access)                       │
 *   └──────────────────────────────────────────────────────────┘
 *
 * Migrations are .sql files; we copy them into the build output so the
 * runtime can read them via `import.meta.url` resolution.
 *
 * electron-vite 5 externalizes dependencies for main and preload by default
 * (`build.externalizeDeps`), which is what `externalizeDepsPlugin()` used to
 * do here; the plugin is deprecated in 5.x. Native modules (better-sqlite3,
 * the Apple bindings and sqlite-vec) must stay
 * external — bundling them breaks their binary loading.
 *
 * gstack-shortcut(dec-cf2d3e0e): the Electron 33 → 44 upgrade (plus
 * electron-vite 5, electron-builder 26, better-sqlite3 13) landed inside
 * Increment 14's Stage 0 instead of its own PR, so a TCC or native-binding
 * regression hides inside a larger diff. Upgrade when real-mode Connect for
 * Contacts, Calendar or Full Disk Access regresses after Stage 0: split the
 * runtime bump into its own commit series and bisect there.
 */

import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import packageInfo from './package.json';

// `bytecodePlugin` (V8 bytecode for faster startup + obfuscation) is
// incompatible with `"type": "module"` in package.json. Skip it for
// Increment 0; revisit if startup latency becomes a problem.

// `import.meta.env.DEV` in main is the compile-time half of dev-only gates
// (the Slack `.env` session, src/main/sources/slack/devSession.ts): true for
// `electron-vite dev` and for an explicit `electron-vite build --mode
// development` (the real-Slack QA spec's build), false for `npm run build`.
// electron-vite's build otherwise fixes it to false whatever the mode.
//
// `__BRIEF_BUILT_IN_OAUTH__` (src/main/builtInConfig.ts) carries the OAuth
// clients into a package build only: scripts/mac/package.cjs sets
// BRIEF_PACKAGE_OAUTH=1 after loading the builder's `.env`. Every other build
// gets null, so `npm run build`, dev and e2e bundles hold no client value.
// Only these three public client values are read, never a key or token.
export function builtInOAuthDefine(env: NodeJS.ProcessEnv): string {
  if (env.BRIEF_PACKAGE_OAUTH !== '1') return 'null';
  const value = (name: string): string | null => env[name]?.trim() || null;
  return JSON.stringify({
    googleClientId: value('BRIEF_GMAIL_OAUTH_CLIENT_ID'),
    googleClientSecret: value('BRIEF_GMAIL_OAUTH_CLIENT_SECRET'),
    microsoftClientId: value('BRIEF_MICROSOFT_CLIENT_ID'),
  });
}

// `__BRIEF_DEV_SWITCHES__` (src/main/devSwitches.ts) says whether a main bundle
// has development switches: fixtures, binary overrides, `--brief-env`, `.env`
// and the development log. Off by default. Only the development server and a
// build that sets BRIEF_BUILD_DEV_SWITCHES=1 (scripts/e2e-prepare.cjs) turn it
// on, so a package build can never carry it (scripts/mac/package.cjs removes
// the name before it builds).
export function devSwitchesDefine(command: string, env: NodeJS.ProcessEnv): 'true' | 'false' {
  return command === 'serve' || env.BRIEF_BUILD_DEV_SWITCHES === '1' ? 'true' : 'false';
}

export default defineConfig(({ command, mode }) => ({
  main: {
    define: {
      'import.meta.env.DEV': JSON.stringify(command === 'serve' || mode === 'development'),
      __BRIEF_BUILT_IN_OAUTH__: builtInOAuthDefine(process.env),
      __BRIEF_DEV_SWITCHES__: devSwitchesDefine(command, process.env),
    },
    build: {
      rollupOptions: {
        external: ['better-sqlite3', 'sqlite-vec', 'sharp', '@resvg/resvg-js', 'heic-convert', 'libheif-js'],
        // Five entries: the main process and the backfill, retrieval, reader
        // and media utility processes. Each worker is a separate entry rather
        // than a chunk so `utilityProcess.fork()` has a real file to point at.
        input: {
          index: resolve('src/main/index.ts'),
          'backfill-worker': resolve('src/main/workers/backfill-worker.ts'),
          'retrieval-worker': resolve('src/main/workers/retrieval-worker.ts'),
          'reader-worker': resolve('src/main/workers/reader-worker.ts'),
          'media-worker': resolve('src/main/workers/media-worker.ts'),
          'email-markup-worker': resolve('src/main/emailCompose/markup-worker.ts'),
        },
      },
      // Migrations are loaded at runtime via fs — copy them next to the
      // built JS. electron-vite's default behavior for `assets` works
      // here because the .sql files are referenced via `__dirname` join.
      assetsInlineLimit: 0,
    },
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@db': resolve('src/db'),
        '@connectors': resolve('src/connectors'),
        '@source': resolve('src/source'),
        '@index': resolve('src/index'),
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
      },
    },
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    define: { __BRIEF_APP_VERSION__: JSON.stringify(packageInfo.version) },
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') },
      },
    },
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer/src'),
      },
    },
  },
}));
