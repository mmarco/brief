# Tour the codebase

<DiagramFigure name="processes" title="Who owns each operation?" :height="356" />

Follow one imported Obsidian note. This path shows where to start when a source cannot read a file, an imported record is missing, or a reader displays the wrong content.

| Step | Where to look in the checkout | What it owns |
| --- | --- | --- |
| Connect a vault | `src/main/obsidianSourceDriver.ts` and `src/main/sources/obsidian/` | The main process handles the folder selection and the source lifecycle. |
| Read the note | `src/connectors/obsidian/` | The connector walks the vault and reads eligible files. Its filesystem adapter owns read-only access. |
| Store the record | `src/db/obsidian/obsidian.ts` | The repository stores the source-specific data in Brief’s local database. |
| Display the record | `src/renderer/src/`, `src/preload/` and `src/shared/` | The renderer requests data through the typed desktop bridge. Main owns access to the data. |

For the full import contract, read `docs/CONNECTORS.md` in the checkout. Use `docs/sources/obsidian.md` for vault-specific rules and `docs/ARCHITECTURE.md` for process boundaries.

For the transaction and worker boundaries behind this example, read [How ingestion works](./technical/ingestion). To follow the note into an answer, see [What Ask can read through MCP](./technical/mcp).

## Make a first contribution

For a renderer change, find the shipped component in Storybook and open its **Renderer source** panel. The [component library guide](./contribute/storybook) walks through an Inbox row and its full screen.

For a documentation change, edit a Markdown file under `website/pages/`. From the repository root, run:

```sh
npm --prefix website ci
npm --prefix website run dev
```

Open the local URL printed by VitePress. Before submitting the change, run `npm --prefix website run build` to check the production pages and internal links.

To trace a sample note from acquisition to a search hit, [run the connector fixture walkthrough](./connector-fixture).

Follow [a desktop request](./contribute/desktop-request) to see which process can grant file access. For storage changes, start with [the migration guide](./contribute/schema) and [choose a targeted test](./contribute/choose-tests).

For an application change, check [platform setup and connector access](./platform-setup), then [launch with a fixture in an isolated profile](./isolated-profile). Read `AGENTS.md` and the source guide for the area you plan to change. Use an isolated profile and the source’s fixtures when you verify the change. The test commands and profile rules are in `docs/agent-reference/validation.md`.
