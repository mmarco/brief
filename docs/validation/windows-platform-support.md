# Windows platform support in validation

The delivered development/build foundation is recorded in [Windows delivery](windows-foundation-delivery.md). Full parity remains incomplete in add-windows-parity. This table describes acquisition capabilities selected by the current platform registry; a listed capability is not live provider, installed-app or release acceptance.

| Source identifier | Windows acquisition | Acceptance |
| --- | --- | --- |
| `gmail` | Supported platform path | Live checks pending |
| `google-calendar` | Supported platform path | Live checks pending |
| `google-contacts` | Supported platform path | Live checks pending |
| `google-drive` | Supported platform path | Live checks pending |
| `outlook-mail` | Supported platform path | Live checks pending |
| `slack` | Supported platform path | Live checks pending |
| `whatsapp` | Supported platform path | Live checks pending |
| `obsidian` | Supported platform path | Live checks pending |
| `teams` | Supported platform path | Live checks pending |

Apple Mail, Notes, Calendar, Contacts and iMessage acquisition/native actions remain macOS-only. Windows keeps stored source types and retained readers/evidence; it adds no relay, Phone Link or replacement Apple connector.

Use native Windows ARM64 Node and PowerShell. Run Full setup and Doctor in [WORKTREES.md](../WORKTREES.md#windows-foundation), then `npm run dev`. Local unsigned package commands and owned installer verification are documented in [BUILD.md](../BUILD.md#windows-arm64-local-validation) and [packaging acceptance](windows-packaging.md). Publication and signing are separate release work.

[Real acceptance](windows-parity-acceptance.md) requires development and installed evidence for all eight sources, shared app operations and all three Ask backends. A user-run Ollama for the local Ask vendor, dedicated live participation, actual automatic managed setup and affected Mac acceptance remain outstanding. Both private helper releases are published and verified; explicit Full/warm/lock-drift setup has passed. Current integrated Windows gates/package receipts are tracked separately in the foundation delivery record. Deferred Mac native checks are not passed.

On macOS the shared development bundle remains exactly `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app`. Always use `npm run dev`; preserve its identity and TCC grants. Windows uses its native launcher.
