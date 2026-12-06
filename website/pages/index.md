# What is Brief?

Brief is a local-first inbox + assistant. Use it when you remember the person but have forgotten where you discussed something, or when too many messages have arrived to read them all. Open a Contact to pick up a conversation across accounts. Open Prioritized Inbox to decide where to spend your attention.

- **Connect your accounts.** [Run Setup and choose an account mode](./first-run) to control which sources appear.
- **Decide what to read first.** Write a priority such as **Get the Orchid contract signed**. With matching enabled, a request to approve the final terms can appear under that priority in **Inbox → Prioritized**. [Set up priority matching](./technical/priorities) or [choose attention rules for people and conversations](./people-inbox).
- **Try Brief.** Import a sample note and find it by title. [Find your first note](./first-search)
- **Find a shared file.** Use [Knowledge](./knowledge) to follow an attachment back to its message.
- **Check what leaves the device.** Look up an action in the [privacy and provider-actions matrix](./privacy).
- **Understand Brief.** Follow imported data into Content, Search and Ask. [Explore the technical guide](./technical/features)
- **Set up a checkout.** Choose a docs-only, unit-test or desktop setup. [Check platform and connector requirements](./platform-setup)
- **Work on Brief.** Follow that same note from the connector to the reader and find the code that owns each step. [Tour the codebase](./codebase)

## Platforms and privacy

macOS has the established desktop workflow. Windows ARM64 support is in validation.

Source imports are read-only. Some features use the network. For example, a connected Google Drive account sends typed search queries to Google. If you select a cloud Ask backend, it receives your question and the supporting records Brief supplies. You can use the note walkthrough with a local vault on a profile that has no connected cloud accounts.
