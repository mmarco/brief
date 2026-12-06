-- open-in-source links. Open in Gmail opened a 404. Since v1.7.0.0 the Gmail mapper put the account's address in
-- Gmail's /mail/u/N/ slot, which takes an account index only. A stored link of that shape names the account by
-- `authuser` instead, keeping the same percent-encoded address and the #all/<message id> fragment the mapper now
-- writes; an index link (/u/0/, no address known) already works and stays. Data only: no schema change, no precheck,
-- foreign keys on. Retained source versions (079) are immutable and keep the link as it was acquired.
UPDATE gmail_messages
SET deep_link = 'https://mail.google.com/mail/?authuser='
  || substr(deep_link, 32, instr(deep_link, '/#all/') - 32)
  || substr(deep_link, instr(deep_link, '/#all/') + 1)
WHERE deep_link LIKE 'https://mail.google.com/mail/u/%/#all/%'
  AND substr(deep_link, 32, instr(deep_link, '/#all/') - 32) GLOB '*[^0-9]*';

-- Open in Google Calendar opened the event in the browser's default Google account, which says "Could not find the
-- requested event" for an event of any other account. Every stored https link that does not name its account yet gains
-- `authuser` with its account's address, encoded as the mapper's encodeURIComponent does for a Google address (letters,
-- digits and . - _ ' stay; + and @ are escaped).
UPDATE google_calendar_events
SET deep_link = deep_link
  || CASE WHEN instr(deep_link, '?') > 0 THEN '&' ELSE '?' END
  || 'authuser='
  || replace(replace((SELECT a.account_key FROM source_accounts a WHERE a.id = google_calendar_events.account_id), '+', '%2B'), '@', '%40')
WHERE deep_link LIKE 'https://%'
  AND deep_link NOT LIKE '%authuser=%';

-- Open in Slack stopped on Slack's "open the desktop app" page: the workspace's /archives/ permalink goes there when
-- the desktop app is not installed. Every stored permalink becomes the web client link the mapper now writes, which
-- opens the conversation with the message's thread pane (a reply's parent thread, named by the permalink's thread_ts).
UPDATE slack_messages
SET deep_link = 'https://app.slack.com/client/'
  || (SELECT a.team_id FROM slack_accounts a WHERE a.account_id = slack_messages.account_id)
  || '/' || conversation_id || '/thread/' || conversation_id || '-'
  || CASE WHEN deep_link LIKE '%?thread_ts=%' THEN thread_ts ELSE ts END
WHERE deep_link LIKE 'https://%.slack.com/archives/%'
  AND EXISTS (SELECT 1 FROM slack_accounts a WHERE a.account_id = slack_messages.account_id);

INSERT INTO schema_migrations(version,applied_at) VALUES(88,unixepoch()*1000);
