# Personal test profiles

A contributor can test Brief on data that has the shape of their own profile. One setup routine builds two profiles on
the contributor's Mac, from the contributor's own Brief profile and their own decisions:

- the **fixture profile**: an anonymized sample of whole conversations, frozen. Each `personal` test run starts from a
  new clone of it.
- the **live profile**: a copy of the data without the sign-ins. The contributor signs in on it once. The `live` tests
  send real messages from it, only to the recipients of a local allowlist, behind the live test send guard.

## What is kept where

Everything personal stays in one owned directory, outside the checkout and outside synced folders. The routine makes
it with mode 0700 and refuses a link, a path in the checkout and a path in `~/Library/CloudStorage`, `~/Dropbox` or
iCloud Drive.

| Path in `~/Library/Application Support/Brief-Validation/personal/` | Content |
|---|---|
| `.brief-personal-owner.json` | The owner marker. The launch guards accept a profile below the root only when the root has it. |
| `decisions.json` | Mode 0600. The decisions and the allowlist. |
| `key` | Mode 0600. 32 random bytes for the substitutes. The same key gives the same fixture. |
| `fixture/frozen/` | The frozen fixture, read-only, with `manifest.json` (counts, shapes, `vectors`, content hash). |
| `runs/<id>/` | The clone of one `personal` run. The run removes it. |
| `live/` | The live profile, with its own `browser-profile/` (the sign-ins made on it). |
| `scan-needles.json` | Mode 0600. Keyed hashes of the identity values of the source (person names, addresses, phone numbers, handles, private domains, workspace and account labels), for `npm run test:personal:scan`. No plain value. |

The repository holds no allowlist value and no value of a profile. `scripts/personal-profiles/decisions.example.json`
shows the format with reserved example values. Committed specs name a recipient by its role in the allowlist, and take
their expectations from the manifest and from what the app shows at run time.

The fixture keeps the structure of the data and loses its content:

- whole conversations, with each Contact, account and file that they refer to, at about the sample fraction, with the
  uncommon shapes (long threads, attachments, markup-heavy mail, group chats, reactions);
- names, addresses, phone numbers, handles and provider ids become consistent substitutes (`example.com` addresses,
  `555-01xx` phone numbers). Times move by 1 offset per fixture;
- free text and markup become fake text of the same shape. Files become generated files of the same type and size
  class;
- the search index is built again from the rewritten rows;
- the calendar time-zone names stay on purpose (`KEPT_ON_PURPOSE` in `scripts/personal-profiles/columnClasses.ts`);
- no sign-in, no AI provider key, no cache and no send history is copied.

A leak check searches the finished fixture, free database pages and files included, for the source values. One find
removes the fixture, and the report gives table and class only.

## Limits

- **No vectors yet.** The routine builds the full-text index only. The manifest says `vectors: false`, and specs that
  need vectors must skip on such a fixture.
- **No file index.** The fixture has no index of images and PDF pages. That index needs the app's PDF reader, OCR and
  vision model, and the routine does not run them. The manifest says `fileIndex: false`. Specs that need the file
  index must skip on such a fixture.
- **File indexing is off.** The routine stores the file index policy "paused, local only" in the fixture, in each run
  clone and in the live profile. `openLiveProfile` stores it again before each live run. Reason: with the default
  policy, the app sends each eligible image and PDF page to the active cloud Ask vendor. On the fixture this uses the
  contributor's request allowance for generated filler files. On the live profile it sends the contributor's real
  files a second time. Do not resume file indexing in an app on these profiles.
- **No cloud Ask key.** The personal, live, sign-in and agent-seed launches give each cloud Ask key name an empty
  value. The app then gets no key from the shell or from the checkout's `.env` file. A spec that needs a key must give
  it in its own launch environment.
- **Ask chats are mostly removed.** An Ask chat stays only when every record that it refers to is in the sample. This
  includes the records of the file pages that an answer cites.
- **References inside JSON are not followed.** The sample follows references in columns. A kept row can name a removed
  record inside a JSON value, and the app then reads that reference as missing.
- **Unfinished sends block the live step.** The routine does not make or refresh the live profile while a send of the
  source profile is not in a final state, because the copy could send it again. It names the source kind and the
  count. Let the send finish or fail in Brief, then run the routine again.
- **macOS only.** The Windows form of the routine is in `TODOS.md`.
- **iMessage and Apple Mail are not in the live tier yet.** They send through macOS automation, and task 6.4 of the
  change measures whether stock Electron can do it. `e2e/live-send.spec.ts` skips them.

## Cautions

WARNING: An action on the live profile is real. A send, a reaction, an edit, a delete or a read mark reaches the
provider and the other members of the conversation. The guard lets it through only when every member is in the
allowlist, and it stops sends at the limit of each app run.

CAUTION: A sign-in on the live profile is a second session of the account. The provider can ask for a new sign-in or
limit requests. Run the live tests on demand only, and quit the live app after each run.

CAUTION: The WhatsApp sign-in on the live profile adds a linked device to the phone. Remove it in WhatsApp, Linked
devices, when you stop to use the live profile.

## Contributor procedure

**Before you start**

- Use a Mac with this checkout and its dependencies (`npm ci`).
- Make sure that the volume of `~/Library/Application Support` has the free space that the dry run reports.
- Quit any Brief that runs on the fixture, on a run clone or on the live profile. The routine stops when one runs.

### Setup, dry run and keep-list review

1. Run `npm run test:personal:setup -- --dry-run`.
   NOTE: On the first run the routine asks for the source profile, the sample fraction, the source kinds of the
   fixture, the source kinds that live tests can send from, the allowlist (a role name, a source kind and a value for
   each recipient) and the send limit. It writes the answers to `decisions.json`. A later run asks nothing. To change
   the answers, add `--reconfigure`.
2. Read the report. The dry run checks the schema of the source and reports the space that a build needs. It copies
   nothing.
3. Run `npm run test:personal:setup -- --list-keep`.
4. Read the list. It holds each column that the fixture keeps unchanged.
   CAUTION: If a column in the list can hold text, a name, an address or a provider id, do not build. Change its class
   in `scripts/personal-profiles/columnClasses.ts` first.

### Build and sign-in

1. Run `npm run build:test`.
   NOTE: The sign-in step and the `personal` and `live` projects need a build with development switches. A plain
   `npm run build` has none, and the guard does not exist in it.
2. Run `npm run test:personal:setup`.
3. Read the progress. The routine copies the source by clone, samples, anonymizes, builds the search index, runs the
   leak check, freezes the fixture and makes the live profile.
4. If the routine offers the local `pre-commit` hook, answer yes to install it.
5. When Brief opens on the live profile, sign in to each source that you chose for live sends.
6. Quit Brief. The routine stores the provider id of each Slack member, Teams member and `self` entry in
   `decisions.json`.

### Run the `personal` tests

1. Run `BRIEF_PERSONAL_TESTS=1 npx playwright test --project=personal`.
2. If the run stops with "No frozen personal fixture exists", do the build steps.
3. If the run says that the fixture does not match its manifest, run `npm run test:personal:setup` again.

### Run the `live` tests

WARNING: `e2e/live-send.spec.ts` sends 1 real message from each signed-in source kind to its first allowlist role.
Run it only when you intend those sends.

1. Run `BRIEF_LIVE_TESTS=1 npx playwright test e2e/live-guard.spec.ts --project=live`.
2. Make sure that the run passes. The launcher confirms the guard before the first test, and the run stops when the
   guard is not active or the allowlist is invalid.
3. Run `BRIEF_LIVE_TESTS=1 npx playwright test e2e/live-send.spec.ts --project=live`.
4. Read the result. A source kind that is not allowed, not signed in, or without a direct conversation with its role
   recipient is skipped with the reason.
5. Quit any Brief that the run left open on the live profile.

### Refresh

1. Run `npm run test:personal:setup`. The routine builds the fixture again with the same key, and it replaces the data
   of the live profile. The sign-ins of the live profile stay.
2. To refresh only the live profile, run `npm run test:personal:setup -- --live-only`.
3. To skip the sign-in step, add `--no-sign-in`.

### Scan before a commit

1. Run `npm run test:personal:scan`.
2. If the check names a file and a line, remove the value from that line. The check never prints the value.
   NOTE: The `pre-commit` hook runs the same check. Without a decisions file the check passes and says that it checked
   nothing.

### Removal

WARNING: The removal deletes the fixture, the live profile and its sign-ins. It cannot be undone.

1. Quit every Brief that runs on a profile below the owned root.
2. Sign out of the sources of the live profile at each provider, or remove the WhatsApp linked device.
3. Run `chmod -R u+w ~/Library/Application\ Support/Brief-Validation/personal`.
4. Run `rm -rf ~/Library/Application\ Support/Brief-Validation/personal`.
5. Remove the lines of the personal scan from `.git/hooks/pre-commit`, if you installed the hook.

## For agents

- Never open, copy or launch on the contributor's normal profile. The launch guards accept only a temporary profile or
  a profile below the owned root.
- Never put a value from the fixture, the live profile or `decisions.json` into a tracked file, a log or a PR.
- Run the `live` project only when the user asks for it. Get [permission for live sends](validation.md#real-cloud-test-authorization) from the account owner before each run.
- To test the `personal` and `live` specs without the contributor's data, build a generated owned root
  `<temporary folder>/<dir>/Brief-Validation/personal` with the routine's own functions (see
  `tests/personal-profiles/setupBuild.test.ts`), and set `BRIEF_PERSONAL_ROOT` to it. The e2e helpers and the guard of
  a development build accept the name only for a directory in the temporary folder. A build without development
  switches removes the name at start.
