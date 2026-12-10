# Set up Brief and choose an account mode

On macOS, a fresh profile opens the Setup wizard so you can choose what to import. On Windows ARM64, open **Settings**, select a supported source and use its connection controls. After an account is connected, the mode in the sidebar controls which accounts you see. If you are working on the app, start with [platform setup](./platform-setup) and use an [isolated profile](./isolated-profile).

## Connect your first source on macOS

1. In **Setup**, check the sources you want to use. The checklist starts empty. Selecting a source records your choice. Sign-in, permissions and imports come later.
2. Choose how far back the first imports should reach. The shared window applies to sources that support one. You can adjust it later where that source offers the setting.
3. Work through the selected sources one at a time. Choose **Connect** and complete that source’s sign-in, phone scan, folder selection or permission prompt. On macOS, Messages requires **System Settings → Privacy & Security → Full Disk Access**. Return to Brief so it can check the grant.

   Apple Mail, Notes, Contacts and Calendar share one Apple Account. Sign in through the Chrome window that Brief opens. Google, Microsoft, Slack and WhatsApp also connect through Chrome. Brief shows a notice before the window opens. Sign in, then close the window. Only Messages needs Full Disk Access on macOS. If you close the window before sign-in completes, select **Retry** or continue with the next source.
4. Continue after each connection. An import can run while you set up the next source. If a connection fails or you decline access, retry or skip that source and continue with the others.
5. Choose an AI provider for Ask and, separately, whether to download and use the local search embedding model. Both steps are optional. Configure the Reranker and Classifier for Inbox priority matching in Settings when you want background matching. You can start with keyword search and configure models later.

**Skip setup** lets you explore an empty profile. Reopen **Setup** from **Settings → Preferences** when you are ready. Setup started automatically on a new profile resumes on launch while it is in progress.

## Choose which accounts appear

Set each account’s **kind** in Settings. Select the **mode** in the sidebar. Brief remembers both choices.

| Sidebar mode | Accounts whose records you see |
| --- | --- |
| **All accounts** (default) | Work, Personal and Both |
| **Work** | Work and Both |
| **Personal** | Personal and Both |

For example, classify a company mailbox as **Work**, a private WhatsApp account as **Personal**, and a shared calendar as **Both**. In Work mode, the calendar remains visible and the WhatsApp messages drop out of Inbox, Search and new Ask tool reads. Switching back restores their visibility. Mode filters whole accounts, so a personal-looking message in the company mailbox still appears in Work.

**If something looks missing**, first select All accounts, then check its account kind and import status in Settings. Switching modes leaves stored data, sync and indexing in place. Priorities, Settings and the saved Assistant session list span the profile. Background priority matching also continues across modes. Files added directly to [Knowledge](./knowledge) are available in every mode.

See [privacy and provider actions](./privacy) before connecting a live account or selecting a cloud backend. The checkout contracts are `openspec/specs/first-run-setup/spec.md` and `openspec/specs/account-modes/spec.md`.
