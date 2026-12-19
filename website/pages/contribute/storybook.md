# Use Brief’s component library

Storybook is Brief’s official catalog of shipped UI. Use it to find a shared control, inspect a feature such as an Inbox row or mail composer, or see how the parts work together on a full screen.

Open **Components → Ask → Answer → Live File Page Citation** and **Saved File Page Citation** to compare the two file evidence links. A live citation opens the exact page in Knowledge. A saved citation opens the excerpt that Ask received after the indexed revision changes. It does not substitute a replacement page.

Open **Components → Contacts → Contact profile hover** to compare a selected mention with a shared address. Check that only **View profile** links to the Contact, the source and account appear once, each shared holder has its own link, and an unavailable profile has none. These states also serve Inbox, Search, Ask, Assistant answers and message participants. Use the **ContactUpcomingEvents** story to expand the meeting from its initial summary.

## Find the component Brief uses

1. From a [prepared checkout](../platform-setup), run `npm run storybook` at the repository root. Open the local address it prints.
2. Open **Components → Inbox → Inbox Row → Unread Mail**. Select the row, then switch the appearance between light and dark.
3. Open the **Renderer source** panel. For this example, the owner is `src/renderer/src/components/inbox/InboxRow.tsx`. Import that component in Brief. The story beside it supplies the example data.
4. Open **Screens → Inbox → Inbox** to see the row in its list. For a message draft, open **Components → Compose → Mail Composer → New Message** and edit the subject. Storybook uses fictional records and a browser bridge, so this draft stays in the preview. The Unread Filters and Filters Cleared stories show both toolbar states. In the Inbox owner parts, hover a priority heading or tab to its Done action to see how it replaces the unread count.

Find the Inbox sender card examples in **Components → Inbox**. Compare an inherited choice, an explicit override, a shared sender and a matched priority. Check that the profile leads, source details wrap, Reset appears only for an override and the help starts closed.

## Change a component

Change its renderer owner and its colocated `.stories.tsx` file together. Give each new state a descriptive name. When a change affects how components fit together, update the screen example too. Keep the story ID stable so existing Subframe references continue to work.

Build and check the catalog from the repository root.

```sh
npm run build-storybook
npm run test:storybook
```

The browser check loads the static stories, checks the rendered screens and exercises representative interactions. For a change to IPC, persistence or sending, also run the owner’s tests and the corresponding Electron spec. [Choose the right test](./choose-tests)

## Update Subframe after merge

Use the merged Storybook examples to update Subframe’s component library and then its reference pages. Capture fictional story data and record the merge commit, story ID and any visual differences in the Subframe provenance record. The checkout procedure is in `docs/agent-reference/validation.md` under **After a merge, update the Subframe library**.
