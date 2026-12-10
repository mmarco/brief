# Google Contacts source storage — migration 019

> **Task 17.2 of `add-browser-session-sources` (2026-12) replaced the People API and Google OAuth path that this document describes.** Google Contacts reads the Contacts web app's own list call in the Brief-owned Chrome now; see [Google sources](../sources/google.md) and [browser-session sources](browser-session-sources.md). The storage and lifecycle decisions below still apply.

Brief reads saved Google contacts through one fixed People API GET:
`/v1/people/me/connections`, `sources=READ_SOURCE_TYPE_CONTACT`, a versioned
field mask, 100 entries per page and terminal sync token. It never calls a
Google write endpoint. The common Google credential is encrypted by Electron
safeStorage; OpenID/email verifies even a Contacts-only grant. A legacy
Gmail/Calendar credential uses its granted service's verification until the
user explicitly adds the new scope. Sign-in and refresh are generation and
credential-basis fenced.

The exact `Person.resourceName` identifies a source card within its verified
account. Migration 019 adds `google_contacts_cards`, ordered identifiers and
account coverage state alongside the shared registry. An email or phone never
merges two cards; a changed provider key is a new card. Returned names,
nicknames, emails, phones, addresses, organizations, birthdays, events,
biographies, URLs, relations, memberships, user-defined values, external IDs
and metadata retain their order and field provenance. Partial birthdays do
not become invented dates. Photos, Other Contacts, directory profiles and
group-name resolution are outside this field/query contract.

The worker commits each validated page with a durable continuation. It limits
decoded response bytes to 8 MiB and prepared envelopes to 32 MiB, then
rejects an oversized page without truncation. A terminal page installs the
next sync token. An explicit deleted Person tombstones only a known card;
absence never does, including an empty full reread. Expiry drops the unusable
cursor and rereads without deleting retained cards. Removal coverage stays
unverified after expiry until the user deletes local retained source data and
imports afresh. Continuous watch scheduling belongs to increment 11.

Settings has a Google Contacts source row, and the separate Google cards page
uses bounded account-scoped summaries and structured details. Disconnected
kept cards stay browsable; pending deletion hides them. No current canonical
Contacts, Content, Search, Ask, Today, contact documents or Brief consumer
reads these cards. Disconnect from Gmail, Calendar or Contacts fences all
three source generations, then signs out locally. A later Contacts-only local
deletion leaves sibling records and any newly established credential alone.
Saved chat snapshots remain independent.

Older code cannot inspect migration 019's cards; code rollback is not a
conversion. Tests use disposable profiles only. The shared Brief-Dev bundle
remains at its stable macOS TCC path and must report `skipping` on the
build-dev-app fast path before real-account acceptance.
