# seeds/

Fixture stubs for the connectors whose data source is a **spawned helper
binary**, plus Obsidian's sample vault. Nothing in here is demo data, and nothing in here ever reaches a
packaged build.

```
seeds/
├── imsg-fixture/imsg-stub.sh          → stands in for the `imsg` helper      (BRIEF_IMESSAGE_FIXTURE=1)
├── gog-fixture/gog-stub.sh            → stands in for the `gog` helper       (BRIEF_GMAIL_FIXTURE=1)
├── wacli-fixture/wacli-stub.sh        → stands in for the `wacli` helper     (BRIEF_WHATSAPP_FIXTURE=1)
├── slacrawl-fixture/slacrawl-stub.sh  → stands in for the `slacrawl` helper  (BRIEF_SLACK_FIXTURE=1)
└── obsidian-fixture/vault/            → a sample vault, read in place        (BRIEF_OBSIDIAN_FIXTURE=1)
```

## Seed mode is gone (v1.0.0.0)

The Seed Connector, `BRIEF_MODE`, `BRIEF_SEED_SET`, `exportToSeed()` on the
Connector contract and the `seeds/synthetic/` dataset were all removed in
Increment 13. Do not reintroduce a demo-data mode — CLAUDE.md core rule #3.

What replaced it is a fixture per source, each behind its own env var, each
ignored outside dev. Three of the eight are in-process fakes rather than files on
disk; the full table lives in
[`docs/CONNECTORS.md`](../docs/CONNECTORS.md) → "Exercising a connector without
its source":

| Flag | Substitutes | Where the fake lives |
|------|-------------|----------------------|
| `BRIEF_IMESSAGE_FIXTURE=1` | the `imsg` helper | `seeds/imsg-fixture/imsg-stub.sh` |
| `BRIEF_GMAIL_FIXTURE=1` \| `oauth-pending` \| `oauth-no-compose` | Google OAuth + the `gog` helper (reads and `gmail drafts`) | in-process fake for the token endpoint, `seeds/gog-fixture/gog-stub.sh` for the helper; `oauth-no-compose` grants no `gmail.compose` until the second consent; the stub runs `gmail drafts` only with `GOG_STUB_ALLOW_WRITES=1` in `$GOG_HOME/knobs.sh`, which Brief writes in fixture mode |
| _(none — Apple Calendar has no fixture)_ | EventKit | real store only; evidence is `e2e/qa-real-apple-calendar.spec.ts` |
| `BRIEF_APPLE_MAIL_FIXTURE=1` | the `Envelope Index` SQLite file | in-process `buildFixtureEnvelopeIndex` |
| `BRIEF_CONTACTS_FIXTURE=1` | Contacts.framework | in-process `createContactsFixture()` |
| `BRIEF_WHATSAPP_FIXTURE=1` | the `wacli` helper | `seeds/wacli-fixture/wacli-stub.sh` over `src/connectors/whatsapp/fixture-core.mjs` |
| `BRIEF_OBSIDIAN_FIXTURE=1` | the vault folder picker | `seeds/obsidian-fixture/vault`, read in place |
| `BRIEF_SLACK_FIXTURE=1` | Slack's sign-in window + the `slacrawl` helper | fake sign-in in `src/main/devFixtures.ts`, `seeds/slacrawl-fixture/slacrawl-stub.sh` over `src/connectors/slack/fixture-core.mjs` |

```bash
BRIEF_IMESSAGE_FIXTURE=1 npm run dev   # no Full Disk Access needed
BRIEF_GMAIL_FIXTURE=1    npm run dev   # no OAuth, no Keychain, no network
```

## Rules for editing a stub

1. **The stub and the connector's types encode the same schema.** `imsg-stub.sh`
   mirrors imsg v0.8.1's RPC shape verbatim and `gog-stub.sh` mirrors gogcli's
   `--json` output. Bumping `imsg.lock.json` or `gog.lock.json` means
   re-verifying both sides; `src/connectors/imessage/fixture-integration.test.ts`
   and `src/connectors/gmail/gog-fixture-integration.test.ts` drive the real
   client against the real stub precisely to catch that drift.
2. **A spawned-helper fixture is TWO fakes, and they must agree.** Unit tests
   inject an in-process `spawnFn`; e2e gets the shell stub. Content that exists
   in only one corpus produces an e2e failure that looks nothing like a fixture
   mismatch — an assertion passes under `npm test` and returns zero rows under
   `npm run test:e2e`.
3. **Derive timestamps at invocation** (`date +%s`), never bake one in. A frozen
   timestamp silently ages out of every recency window and the surface just goes
   quiet.
4. **No real PII or secrets.** Everything here is checked into git.
5. **These are test doubles, not a corpus.** The original five fixtures together produce
   17 Content rows (the Contacts fixture adds cards, not Content). The UI
   surfaces that need a rich multi-source
   corpus have their e2e coverage skipped instead — see TODOS.md P1 for the
   `BRIEF_E2E_CORPUS=1` design that would fix it.
