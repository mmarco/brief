# Local Nextcloud mail experiment

This is validation tooling, not a production architecture or connector. See
the partial report and the
OpenSpec `nextcloud-mail-ingestion-comparison` task list for outstanding work.

Prerequisites: Node/npm dependencies, Docker CLI, the dedicated
`colima-brief-mail-validation` Docker context and the images in `versions.json`.
The explicitly authorized runtime was installed with Homebrew. Start its VM with:

```sh
colima start brief-mail-validation --runtime docker --vm-type vz --cpus 4 --memory 6 --disk 40 --mount none --activate=false --ssh-config=false
```

Provisioning downloads are separate from fixture execution. Download the official
Mail artifact named in `versions.json` to a private staging path; provisioning
checks its SHA-256 before using it. Pull both images by their manifest digests.

```sh
node --import tsx src/validation/mail-backends/provision.ts /absolute/private/path/mail-v5.10.14.tar.gz
node --import tsx src/validation/mail-backends/gate.ts /absolute/private/run/manifest.json
node --import tsx src/validation/mail-backends/cleanup.ts /absolute/private/run/manifest.json
npx vitest run src/validation/mail-backends
npm run check
```

Provision prints the newly created private manifest path. It creates only named,
labeled run resources. Cleanup checks both manifest membership and daemon labels;
there is no global prune. It retains the private manifest/diagnostics after
removing resources. Failed cleanup leaves the remaining resources in the journal.
Keep raw output private. Never commit run directories, credentials, source content
or real source paths. Do not mount the real Apple Mail directory or Brief profile.

The network is Docker `--internal`. Requested published addresses are loopback
only, but Docker 29 does not publish ports for this internal-only network. The
probe therefore uses `docker exec` with PHP HTTP/IMAP clients inside the network.
No Docker socket is mounted in containers. NC state lives in a run-owned volume;
GreenMail is disposable in-memory upstream fixture data. Offline tests pause,
rather than restart, GreenMail to preserve the recovery-control data.

A gate rejection is a successful observation, not a harness error. Unexecuted
stages may not be reported passed. The gate has one synthetic case, not the
48-case parity corpus. It requires successful online reads, healthy offline NC,
failed/successful offline reads, and restored upstream controls before assigning
its result. Interrupted probes may leave upstream paused: use manifest-owned
cleanup to stop/remove it. Do not rerun a completed offline gate against an
unavailable upstream without restoring it first.

The broad global cron queue can wait on unrelated NC work. The probe executes
only the shipped Mail SyncJob through `occ background-job:execute`; production
scheduling, upgrades, backups and long-running support remain unmeasured.
Real-account execution is not enabled by these commands. It needs explicit
account/window selection, separate supported NC consent and the read-only checks
in the report. No app bundle build, signing, TCC reset or real-profile migration
is part of this experiment.

## Explicitly authorized real Gmail smoke check

The real mode provisions a separate instance with outbound access for Google,
still published only on loopback. It loads the repository’s configured OAuth
client credentials, configures NC’s supported Google integration, and generates
a private `LOGIN.txt`. It does not reuse Brief/gog access or refresh tokens.

```sh
node --import tsx src/validation/mail-backends/real-setup.ts /absolute/private/path/mail-v5.10.14.tar.gz
# Complete Google sign-in in your browser using the generated local login file.
node --import tsx src/validation/mail-backends/real-probe.ts /absolute/private/run/manifest.json
```

Run these only with explicit real-account authorization. The recorded experiment
allows standard account metadata synchronization, then retrieves up to ten newest
Inbox bodies and their attachments; it does not fetch every mailbox body. The
account must be a single Gmail OAuth account. The probe disables the account’s
importance classifier through NC’s PATCH endpoint and verifies that setting,
trash retention and automatic out-of-office behavior before synchronizing. The
global classifier default did not prevent the connected account enabling it.
No general cron queue, message-send or message-flag endpoint is invoked.

Response files, selected account identity, body contents and attachment hashes
remain in the private run directory. Only allowlisted aggregate smoke results
may enter the report. Zero selected attachments means attachment testing did
not run. Cached flag equality is not independent upstream flag verification.
This smoke test does not establish parity with the Brief Gmail API lane.

Use the same manifest-owned cleanup command when finished. It removes the NC
volume, including NC’s stored OAuth tokens, but retains the private host
diagnostics/content directory. Removing the local volume is not revoking the
Google grant; revoke that separately in Google if desired. Do not claim secure
erasure of VM disk blocks or host backups.

## Additional research commands

```sh
# Read-only internal NC schema/count inspection; no real values are printed.
node --import tsx src/validation/mail-backends/datastore.ts /absolute/private/run/manifest.json
# Destructive only to newly created synthetic NC accounts; fixture mode required.
node --import tsx src/validation/mail-backends/retention.ts /absolute/private/fixture/manifest.json
node --import tsx src/validation/mail-backends/cleanup-collision.ts /absolute/private/fixture/manifest.json
# Provider reference for the SAME ten real messages, under the NC grant.
node --import tsx src/validation/mail-backends/gmail-reference.ts /absolute/private/real/manifest.json
# Re-evaluate captured data without new provider reads.
node --import tsx src/validation/mail-backends/gmail-reference.ts /absolute/private/real/manifest.json --reuse-capture
# Build a standalone fixture benchmark (SQL imports require bundling).
npx esbuild src/validation/mail-backends/scale.ts --bundle --platform=node --format=esm --packages=external --loader:.sql=text --outfile=out/mail-probe/scale.mjs
node out/mail-probe/scale.mjs
# Build only dedicated JS entries, NEVER the shared app bundle.
npx esbuild src/validation/mail-backends/apple-real-main.ts src/validation/mail-backends/apple-real-worker.ts --bundle --platform=node --format=cjs --packages=external --loader:.sql=text --out-extension:.js=.cjs --outdir=out/mail-probe
node --import tsx scripts/probe-mail-native.mjs
node --import tsx scripts/probe-mail-regressions.mjs
node --import tsx src/validation/mail-backends/final-report.ts
```

The cleanup-collision reproduction intentionally exposes data loss in the fixture
NC store. Its pre-existing metadata should not be treated as a pristine oracle
afterward. Reprovision for a pristine rerun. Keep the real grant out of this mode.
The native probe checks before/after bundle fingerprint and CDHash and reports
unavailable on absent prerequisites; it never enables FDA or re-signs the app.
The source-driver sample is bounded to ten eligible records in its selected window.
