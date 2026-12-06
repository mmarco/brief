# Browser preview

Brief's renderer running in an ordinary browser with made-up data, for UI and design work (for example in
Subframe's browser). It is not a demo mode: the app never loads it, and nothing here reaches main, a worker or a
profile.

## Use

1. `npm run dev` (it also launches Brief-Dev; the preview needs only the renderer dev server it starts).
2. Open <http://localhost:5173/preview.html>. Routes work as in the app: `#/inbox`, `#/contacts`, `#/content`,
   `#/ask`, `#/settings/general`, and the open views in `routes.ts`.

## How it works

- `../preview.html` loads `main.ts`, which installs `bridge.ts`'s stand-in as `window.brief` and then imports the
  app's own entry (`src/main.tsx`). Components are unchanged.
- `bridge.ts` builds the bridge the way the preload does, from the IPC contract's channel lists. A request with a
  handler answers from it (typed by the contract, so the typecheck flags drifted data); any other request logs
  `[preview] no preview data for <name>` in the console and stays pending, so its screen shows a loading state.
- `data/` holds the made-up world (`cast.ts`: `.example` addresses, 555-01xx numbers) and one module per area.
  Events never fire and writes change nothing.

## Keeping it working

- `preview.test.ts` renders every route in `routes.ts` in jsdom and fails on an unanswered request or a failure
  page. Lists virtualized by react-virtuoso render no rows in jsdom, so check those screens in a browser too.
- To cover a new screen: add its route to `routes.ts`, run the test, and add handlers for the requests it names.

## Kept out of the Electron app

- The renderer build's only input is `index.html` (`electron.vite.config.ts`); `tests/rendererPreview.test.ts`
  pins that.
- The `renderer-preview-isolated` architecture check permits the catalog harness and colocated stories to use these fixtures. It rejects imports from production renderer modules. See [Brief’s component library](../../../docs/storybook.md).
