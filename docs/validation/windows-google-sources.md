# Windows Google source checkpoint

Native Windows ARM64 implementation evidence; live-account acceptance is still open.

The existing Google source owner now selects gog.exe for Windows development and
packaged resources. Explicit overrides and the existing Gmail fixture transport
retain their behavior; Mac still selects gog. Six tests include actual ARM64
helper execution under a system-only PATH from development resources and a
simulated packaged directory containing Unicode and an ampersand. This is not
an installed-package acceptance claim.

OAuth authorization now forwards cancellation to the token exchange, rejects a
late successful exchange after cancellation, and reports the existing
GmailAuthCancelledError for an aborted exchange. Three new loopback tests use a
local callback and test token endpoint. They neither open Google nor use a real
account. Other token errors retain their behavior.

The focused Google source regression run passed 124 tests, including existing
Calendar date/time, Contacts membership, Drive preview and account-fencing
coverage. Two additional read-only QA SQLite tests and 15 launcher/process tests
passed. The two Windows E2E cases passed through the real app: the worker and
in-process backfill paths each connect the supported Gmail fixture, acquire six
records and attachments, report Calendar access not granted, retain data across
restart, and remove it after explicit Delete. Profiles are owned temporary
profiles; the normal profile is untouched.

Calendar, Contacts and Drive already use the shared platform launcher.
Calendar/Contacts aggregate QA reads now use the installed better-sqlite3
binding instead of requiring an external sqlite3 command. The small QA helper
opens an existing database read-only, refuses writes and always closes it.
Tests verify scalar/null/empty reads, rejected mutation, released handles and
absence of accidental database creation. Drive already uses the binding.

No Calendar, Contacts or Drive production fixture mode was added. Source
records, imported Groups, Drive metadata-only storage, provider writes and Ask
tool fields/search semantics remain unchanged.

Real Calendar/Contacts/Drive consent, real multi-account observations, Mac
execution and packaged-app evidence remain pending. Automatic approval review
rejected executing the opt-in real Google specs because explicit live-account
participation was not established. No such spec ran in this checkpoint.
