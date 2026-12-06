import type { StorybookConfig } from '@storybook/react-vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { mergeConfig } from 'vite';
import { catalogSources } from '../scripts/storybook-catalog.mjs';
import pkg from '../package.json' with { type: 'json' };

const config: StorybookConfig = {
  framework: '@storybook/react-vite',
  managerHead: (head) =>
    head + '<script>window.briefCatalog=' + JSON.stringify(catalogSources()).replaceAll('<', '\\u003c') + ';</script>',
  stories: ['../src/renderer/src/**/*.stories.@(ts|tsx)'],
  core: { disableTelemetry: true },
  typescript: { reactDocgen: false },
  viteFinal(config) {
    return mergeConfig(config, {
      define: { __BRIEF_APP_VERSION__: JSON.stringify(pkg.version) },
      plugins: [tailwindcss()],
      esbuild: { jsx: 'automatic' },
      resolve: { alias: { '@shared': resolve('src/shared'), '@renderer': resolve('src/renderer/src') } },
    });
  },
};
export default config;
