# Choose the right test for a change

Choose the smallest check that crosses the boundary you changed. For a bug, reproduce the failure with that check, make the change, then rerun the same case. Commands below run from the checkout root. Desktop and database examples assume a [prepared checkout](../platform-setup).

| What changed? | Start with | What that check establishes |
| --- | --- | --- |
| Renderer component or screen state | `npm run build-storybook` then `npm run test:storybook` | The [component library](./storybook) renders the production component with fictional data and exercises representative interactions in both appearances. |
| Pure transformation or settings rule | `npm exec -- vitest run src/shared/web/embeddingModels.test.ts` | The TypeScript inputs produce the expected choices without a model or account. Substitute the test beside your owner. |
| Storage, account scope or migration | `npm exec -- vitest run src/db/contacts/contactReplyChannels.test.ts` or the relevant migration test | Repository behavior on seeded data, including account boundaries. It does not drive a renderer. |
| Typed request or main handler | `npm exec -- vitest run src/main/ipc/media.test.ts` | Handler wiring and delegated behavior. Add a fixture-backed UI check if the change affects what a user can open. |
| User flow across processes | `npm run test:e2e:targeted -- --spec=e2e/obsidian.spec.ts` | The desktop app imports fixture data and reads it through its real process boundaries. Choose the spec for your flow. |
| Provider consent, OS grants or real-model behavior | Follow the matching opt-in procedure in `docs/agent-reference/validation.md` | Only a run with the required authorization, platform and dependencies can establish live behavior. A passing fixture proves the fixture path. |

## Select and report the run

Use `npm run test:e2e:targeted -- --explain` to see the branch selection. Supply repeated `--spec=e2e/<name>.spec.ts` arguments to choose exact fixture files. The targeted runner prepares its inputs. Use `--no-build` only when the same checkout’s prepared app and resources still match. Use an owned isolated profile for every run. A docs-only change can be checked with `npm --prefix website run build` and the changed pages in the preview.

Report the command, platform, pass/fail count and skips. If a case times out, inspect the failing assertion and trace. An isolated retry that passes is worth recording alongside the initial failure. Record a macOS-only skip on Windows as deferred platform coverage.

Before merge, follow the integrated-candidate gates in `AGENTS.md`: `npm run check`, `npm test`, a complete Electron gate, and the Ask surface review. Focused iteration and final merge verification answer different questions. For a worked example, see [Prove a connector with a fixture](../connector-fixture).
