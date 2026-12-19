# Set up Brief and choose an account mode

On macOS, a fresh profile opens the Setup wizard so you can choose what to import. On Windows ARM64, open **Settings**, select a supported source and use its connection controls. After an account is connected, the mode in the sidebar controls which accounts you see. If you are working on the app, start with [platform setup](./platform-setup) and use an [isolated profile](./isolated-profile).

## Connect your first source on macOS

1. In **Setup**, check the sources you want to use. The checklist starts empty. Selecting a source records your choice. Sign-in, permissions and imports come later.
2. Choose how far back the first imports should reach. The shared window applies to sources that support one. You can adjust it later where that source offers the setting.
3. Work through the selected sources one at a time. Choose **Connect** and complete that source’s sign-in, phone scan, folder selection or permission prompt. On macOS, Messages requires **System Settings → Privacy & Security → Full Disk Access**. Return to Brief so it can check the grant.

   Apple Mail, Notes, Contacts and Calendar share one Apple Account. Google, Microsoft, Slack and WhatsApp also connect through Chrome. Brief fills its window with instructions while Chrome opens. Sign in or scan the QR code in Chrome, then close the Chrome window. Brief checks the sign-in and returns you to Setup. If you close Chrome before sign-in completes, select **Try again** or continue with the next source.
4. Continue after each connection. An import can run while you set up the next source. If a connection fails or you decline access, retry or skip that source and continue with the others.
5. Choose an AI vendor and, separately, whether to download and use the local search embedding model. Both steps are optional. The vendor answers Ask and also serves Inbox priority matching, row summaries and group suggestions. For a cloud vendor, save its key. For **Ollama · this Mac**, start your own Ollama. You can start with keyword search and configure models later.

**Skip setup** lets you explore an empty profile. Reopen **Setup** from **Settings → Preferences** when you are ready. Setup started automatically on a new profile resumes on launch while it is in progress.

## Check import progress

Open **Settings** to check the connection and import progress separately. **Connected** means Brief verified the account. Its import can still be in progress. A connection check leaves the import schedule unchanged.

For Teams, compare the saved message count with the number of selected conversations that are complete. **Partial history** means some history is still missing. Brief shows the next check time when it has scheduled another pass.

If a file needs attention, review its reason before you retry. A rejected attachment does not prevent Brief from downloading other available files.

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
