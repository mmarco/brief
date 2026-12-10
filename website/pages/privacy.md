# Privacy and provider actions

A Gmail message illustrates three different actions. Reading its imported body uses Brief’s local copy. Asking a cloud model to summarize it can send the body to that model. Starring the message can change the exact message in Gmail. Use the matrix to check the destination and trigger for each action.

## Reading and analysis

| Action | What leaves the device | Trigger and local effect |
| --- | --- | --- |
| Import or refresh a connected source | Network sources receive authenticated read requests. Local sources such as an Obsidian vault are read on the device. | Connect starts acquisition. While Brief is open, scheduled checks can read more data from enabled accounts. Brief stores imported records locally. |
| Import through the browser session | Chrome sends the web app's authenticated read requests to the provider. Brief keeps session cookies and tokens inside its Chrome profile. | Loading WhatsApp Web or the Slack client can show you as online and send read receipts. Mail imports never mark a message as read. [Browser-session sources](./source-help#sources-on-the-browser-session) |
| Find in Knowledge | The search term stays in Brief, including when Drive files appear in the results. | Typing filters locally available metadata and indexed text. Opening a Drive preview is a separate action. [Knowledge guide](./knowledge) |
| Use desktop Search | With Drive connected, Brief also sends the typed query to Google to match file contents. Local full-text and embedding searches run on the device. | Typing in desktop Search can trigger the Drive lookup. Downloading the optional embedding model is a separate Settings action. [Indexing and embeddings](./technical/indexing) |
| Preview or read a Drive file | An on-demand preview contacts Google. When the user asks Ask to read or answer about a file, its record tool can fetch current text from Google. | A cloud Ask backend can subsequently receive that text as supporting evidence. |
| Ask a question | A cloud backend receives the question and the supporting context and tool results used for the answer. Gateways can forward requests to an upstream model. Local Bonsai uses a local server. | The backend selected in Settings handles the question. The in-process MCP tools can read eligible records. [What Ask can read](./technical/mcp) |
| Match Inbox priorities | The selected reranker receives each active priority query and eligible message documents. The selected classifier receives shortlisted targets, active priority texts and permitted earlier context. Documents can include participant details. Optional Slack history adds up to 20 earlier messages from the same thread or one-to-one DM within 168 hours; sent replies need a separate choice. OpenRouter and LLM API can forward requests to the model company. | Matching runs in the background after the user accepts the two-stage disclosure, turns on the switch and saves keys for both selected routes in Settings. The Reranker and Classifier are independent of Ask. Missing credentials or an unsupported route stop sends without a provider substitution. [Priority matching](./technical/priorities) |
| Suggest Contact Groups | With a cloud model, the configured backend receives a bounded selection of held conversations and people. | Automatic analysis is off initially. Enabling it in Settings → People selects the backend and model for suggestions. Accepting a suggestion creates a local group. |

## Changes made by the user

| Action | What Brief changes | When the provider is involved |
| --- | --- | --- |
| Star a Knowledge item or mark an Inbox item read in Brief | The local library star or Inbox read choice. | These actions stay local. A Knowledge star belongs to that item, including when the item is a mail attachment. |
| Favorite a conversation or Search shortcut | Brief saves the shortcut locally. | A local favorite leaves provider metadata unchanged. An imported Slack star can also appear in Favorites. |
| Star or unstar an exact message | Brief records the local choice first. | Gmail can update the message’s STARRED label and Outlook Mail can update its flag with account permission. Apple Mail, iMessage, Slack and WhatsApp message-star choices stay in Brief. Check the displayed sync status. |
| Prepare an email draft | Brief saves a private revision. An eligible draft can also autosave through Gmail, Outlook Mail or iCloud Mail (Apple Mail) after editing pauses. | Provider autosave can transfer recipients, body and attachments **before Send**. The composer distinguishes local save from confirmed provider save. |
| Send mail or a chat message | The composer records the account, destination and content for the attempt. | Explicit Send can dispatch through the selected mail account, Slack conversation, linked WhatsApp account or Messages on macOS, subject to the source’s capabilities and permissions. |
| React to a message | The reaction targets the exact live message. | Adding or removing your reaction can change a Slack or WhatsApp conversation for other participants. The account and message must still be eligible. |
| Create a WhatsApp group | Brief does not create WhatsApp groups. | Nothing is sent to WhatsApp. Create a group in WhatsApp itself. |
| Disconnect an account on the browser session | Brief removes the provider's cookies and site storage from its Chrome profile when no other account of that provider stays connected. | Brief ends nothing at the provider. Remove Brief's session or linked device on the provider's own page. |
| Disconnect an account | **Keep** retains imported data. **Delete** removes the scoped local records and source evidence, including evidence behind saved citations. Saved questions and answers remain. | Neither choice deletes the originals at the provider. Disconnect ends nothing at the provider. |

**If a send is unconfirmed**, the provider may already have accepted it. Check the conversation or use the available delivery check before sending again. Brief does not automatically resend an uncertain attempt. For Slack, **Check delivery** looks for the original attempt, while **Send again** can create a duplicate.

In the checkout, the behavior contracts are under `openspec/specs/`, including `email-compose`, `message-stars`, `message-reactions` and `source-disconnect-retention`.
