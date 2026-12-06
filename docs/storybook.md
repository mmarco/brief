# Brief’s component library

Start the local catalog with `npm run storybook`. Open the local address printed by Storybook. Use the sidebar to find a shared control, a feature component, or a full screen. The appearance toolbar switches between Brief’s light and dark themes. Resize the preview to inspect compact layouts.

For an example from the Inbox, see the [contributor guide](../website/pages/contribute/storybook.md).

## Use a component in Brief

1. Find the example that matches the feature and state.
2. Open the **Renderer source** panel. Read the production owner and its colocated story to check the import and props.
3. Import that production owner in the feature. Keep its existing controller for product actions.
4. Add or update the story when the visible state changes. Use the renderer’s styles and fictional data from `src/renderer/preview`.
5. Run `npm run build-storybook`. Run `npm run test:storybook` against that build.

## Write a story

Set a stable title, a production component, and a name for each useful state. Keep compound controls together where a child needs its parent. A full screen uses the production route tree with an in-memory route. The preview supplies the browser bridge, application styling, and routing for isolated components. Use the `briefHandlers` story parameter for typed fictional responses. Keep actions inside the preview. Use the `platform` parameter for a platform-specific example.

The build writes `storybook-static/index.json`. Each entry contains its stable story ID and source file. Use the ID with the merge commit to identify the exact example in Subframe. The [Subframe maintenance procedure](agent-reference/validation.md#after-a-merge-update-the-subframe-library) covers reference pages, comparisons, and provenance.
