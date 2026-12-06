# Self-host the Brief sandbox

The sandbox opens Brief with a fictional product manager's workspace. It serves its own scripts, fonts, records and media. Visitors need a browser. The host serves static files.

## Build and host

1. Use the repository's Node version and install the dependencies from the lockfile.
2. Run `npm run build:sandbox` from the repository root.
3. Copy the **contents** of `out/browser-sandbox/` to a directory on your HTTPS server. Keep the `assets/` directory beside `index.html`.
4. Open the directory URL, including its trailing slash. For example, use `https://your-host.example/demos/brief/`.

The server must serve JavaScript modules with a JavaScript MIME type. Hash routes support bookmarks and reloads under a subdirectory. Serve a new build as one directory so the page and its assets use the same revision.

## Explore the workspace

Start in Priorities to see the pricing decision and migration rollout. Use Inbox to find the conversations that affect those decisions. Open a Contact to see their history across accounts and channels.

Select **Sample Ask questions** to explore a priority, a subject or a person. Open a Contact first for questions about that person. Activate a numbered citation to read the supporting record. Try **Which priorities need Anna’s input?** for a person and a decision. Compare it with **What is the latest with Anna?** or **What was the Q3 paid tier decision?** Each answer cites the email, conversation, meeting, note or document that supports it.

Use **Sandbox options** to replay setup, try a denied permission, switch platform or reset the workspace. Sends, imports and external actions use simulation. Use a fictional value when trying a key field. The sandbox stores the simulated key status. Each tab keeps its workspace changes through reloads when session storage is available. Reset restores the original records and clears local edits in that tab.

## Verify the static output

Run `npm run build:sandbox`. Then run `npm run test:sandbox`. The Playwright tests serve the built files from a nested path. On Windows, they use the installed Edge browser. On other platforms, install the matching Playwright Chromium browser.
