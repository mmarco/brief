# Brief

Brief is a local-first inbox + assistant for the conversations that run through your work and personal life. The details of one decision can be scattered across email, chat, and notes. By the time someone asks for your answer, their message may be buried under a day’s updates.

Start with the person to pick up where you left off. When you need to decide what to handle next, set priorities in your own words. With priority matching enabled, Brief brings relevant conversations forward in your Inbox. Open the exchange to see what was said and decide how to respond.

**[Read the Brief documentation](https://mmarco.github.io/brief/)** · [Product vision](docs/PRODUCT.md)

## Use Brief

- Connect your accounts and choose what appears in Work and Personal modes. [First-run guide](https://mmarco.github.io/brief/first-run.html)
- Choose what deserves your attention and see how Brief uses those choices in Inbox. [Set your priorities](https://mmarco.github.io/brief/technical/priorities.html)
- Import a note from an Obsidian vault and find it in Search. [Find your first note](https://mmarco.github.io/brief/first-search.html)
- Check what stays on your device and what goes to a provider. For example, a cloud Ask backend receives your question and supporting records. [Privacy and provider actions](https://mmarco.github.io/brief/privacy.html)

## Contribute

Brief uses Electron, TypeScript and SQLite. macOS has the established development workflow. Windows ARM64 is in validation.

Start with [platform setup and connector access](https://mmarco.github.io/brief/platform-setup.html). Slack and WhatsApp connect through Google Chrome. Desktop setup downloads the remaining pinned helpers from public releases without GitHub sign-in. For your first app run, use an [isolated development profile](https://mmarco.github.io/brief/isolated-profile.html).

Follow a note from import to search in the [codebase tour](https://mmarco.github.io/brief/codebase.html). Find shipped UI components and full-screen examples in the [Storybook guide](https://mmarco.github.io/brief/contribute/storybook.html). See the [technical guides](https://mmarco.github.io/brief/technical/features.html) for ingestion, indexing, priorities and Ask’s read-only MCP tools.

## Preview the documentation

With Node.js and npm installed, run these commands from the repository root. The documentation uses public npm packages and requires no provider account.

```sh
npm --prefix website ci
npm --prefix website run dev
```

Open the local URL that VitePress prints.

## License

Brief’s original source code is licensed under [AGPL-3.0-only](LICENSE). Third-party components retain their own licenses. See the [dependency license review](docs/validation/dependency-licensing.md).
