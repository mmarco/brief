/**
 * Entry of the browser preview (`/preview.html`, dev server only). Installs the
 * preview bridge as `window.brief`, then starts the app exactly as
 * `src/renderer/src/main.tsx` does. The import is dynamic so the bridge exists
 * before any app module evaluates.
 */
import { createPreviewBridge } from './bridge.js';
import { previewHandlers } from './handlers.js';

if ('brief' in window)
  throw new Error('The Brief browser preview must not run inside Brief: the real bridge is present.');

const { api } = createPreviewBridge(previewHandlers);
Object.defineProperty(window, 'brief', { value: api, configurable: false, writable: false });

await import('../src/main.js');
