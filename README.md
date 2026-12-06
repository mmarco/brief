# Brief

Brief is a local-first inbox + assistant for the conversations that run through your work and personal life. The details of one decision can be scattered across email, chat, and notes. By the time someone asks for your answer, their message may be buried under a day’s updates.

Start with the person to pick up where you left off. When you need to decide what to handle next, set priorities in your own words. With priority matching enabled, Brief brings relevant conversations forward in your Inbox. Open the exchange to see what was said and decide how to respond.

**[Read the Brief documentation](website/pages/index.md)** · [Product vision](docs/PRODUCT.md)

## Use Brief

- Connect your accounts and choose what appears in Work and Personal modes. [First-run guide](website/pages/first-run.md)
- Choose what deserves your attention and see how Brief uses those choices in Inbox. [Set your priorities](website/pages/technical/priorities.md)
- Import a note from an Obsidian vault and find it in Search. [Find your first note](website/pages/first-search.md)
- Check what stays on your device and what goes to a provider. For example, a cloud Ask backend receives your question and supporting records. [Privacy and provider actions](website/pages/privacy.md)

## Contribute

Brief uses Electron, TypeScript and SQLite. macOS has the established development workflow. Windows ARM64 is in validation.

Start with [platform setup and connector access](website/pages/platform-setup.md). Desktop setup downloads the pinned WhatsApp and Slack helpers from public releases. No GitHub sign-in is required. For your first app run, use an [isolated development profile](website/pages/isolated-profile.md).

Follow a note from import to search in the [codebase tour](website/pages/codebase.md). Find shipped UI components and full-screen examples in the [Storybook guide](website/pages/contribute/storybook.md). See the [technical guides](website/pages/technical/features.md) for ingestion, indexing, priorities and Ask’s read-only MCP tools.

## Preview the documentation

With Node.js and npm installed, run these commands from the repository root. The documentation uses public npm packages and requires no provider account.

```sh
npm --prefix website ci
npm --prefix website run dev
```

Open the local URL that VitePress prints.

## License

Brief’s original source code is licensed under [AGPL-3.0-only](LICENSE). Third-party components retain their own licenses. See the [dependency license review](docs/validation/dependency-licensing.md).
