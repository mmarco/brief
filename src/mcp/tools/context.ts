/** `brief_context`: what the model needs before searching. Never record text. */
import { sourceEligibleSql } from '../../db/source/sourceRetrieval';
import { ragIndexing } from '../../db/rag/indexer';
import { HIDDEN_PHASES_SQL } from '../../db/source/sourceAccounts';
import { slackProfileSql } from '../../db/cardRecords';
import { formatLocal } from './dates';
import { dateOfAllDayKey } from '../../shared/web/allDayDate';
import { attentionOfLevel } from '../../shared/web/attention';
import { listGroups, priorityDefaults } from '../../db/contacts/contactGroups';
import type { ToolDeps, ToolOutcome } from './types';

export const CONTEXT_DESCRIPTION =
  'Ask sends this same context with each question, so call it only to refresh that snapshot; other clients can call it first. Returns local time and zone, accounts, indexed counts, indexing and semantic state, at most 50 Brief and imported Contact Groups with source-qualified scopeName and read-only origin, Unknown/Favorites/Everyone else/Services attention defaults, and a guide to the eight other tools. Group pagination is marked by groupsTruncated; no member names are expanded. Retained records of disconnected accounts remain readable. The records count of each account includes records retained Deleted at source once, also reported apart as deletedAtSource (historical, not current). Counts are indexed Content, not proof of complete source history.';

export const TOOL_GUIDE: Record<string, string> = {
  search:
    "A Teams message (source teams) is returned and cited by its Teams ID (teams:…); read it with get_record. Find currently indexed records by words and meaning, or an address or reference as written; words in double quotes are an exact phrase every returned record must contain (quote only a phrase the user gave; unquoted words match broadly); also returns the people a query names unless people is false (use false for a topic or subject). Scope before ranking by sources, dates, threadId, contactId/role, group, relationship and mediaKind, passed as arguments only when the question asks for them, never typed into the query; for recent records pass a from date. At most k ranked matches is not a complete inventory; to list records use list_records. A record whose source proved it deleted is still returned once, as its last acquired version labelled sourceStatus Deleted at source: historical, never current state; a record without sourceStatus is current, and a record deleted from Brief is never returned. Google Drive records are imported metadata, plus a file's text only after an explicit read (get_record read_files) while the file is unchanged; Ask tools never query Google's online file-content index. Obsidian notes (source obsidian) are the user's own writing: no participants, their links connect notes and never people, each dated by a day (a date property, a date in the file name, else the modification day); a note missing from its vault is still returned, labelled Deleted at source, while a note excluded in Obsidian is not returned. Slack (source slack) is the user's imported work Slack messages; a message in a reply chain carries replyThreadId for list_records; its profile cards fold into Contacts like other cards, including locally held catalog members without imported messages; a profile card does not establish conversation history.",
  get_record:
    "Read eligible Content records whole, up to 20 ids in one call (pass every id you need at once), including body status, participants and source-reported attachment kind and availability; image bytes are not read. Sent or filed mail stays readable outside Inbox. Apple Mail's Mailbox and Outlook Mail's Folder metadata reflect the last committed folder check. A Google Drive record has metadata and, unless an explicit read stored its text, an unavailable body; pass read_files: true only when the user asks to read a Drive file or what it says (Brief then fetches its current text from Google and sends it to this backend). Never preview bytes or the file itself. For an Obsidian note: its vault, folder, note date, tags, typed properties and links, a resolved link giving the linked note's record id to read next. A Slack thread reply names the imported message it replies to (repliesTo); a Slack record in a reply chain carries replyThreadId. A record whose source proved it deleted comes back as its last acquired version labelled sourceStatus Deleted at source (historical, not current); one deleted from Brief is under notFound and its text is unavailable.",
  list_records:
    'List eligible indexed Content, including sent and filed mail and outgoing chats, newest first by source, dates, threadId, Contact/role, group or relationship (the user\'s own words about people: a question about "my family" or "my VIPs" is scoped with group, not by guessing names) and mediaKind; whole: true returns full text, to read a chat or thread. For unread or Standard Inbox questions: inbox: true for Brief\'s Standard Inbox items only, unread: true for unread Standard Inbox items (unread does not establish a reply obligation; unread covers only the last 30 days. Tell the user about this limit. Use from/to to narrow the period), mentionsMe: true for records that mention the user (Slack @mentions only). These filters do not read the Prioritized Needs your attention bucket: state that limitation when asked for it. replyThreadId from a Slack record lists that Slack thread (parent and replies). Drive entries are local metadata, with text only from an explicit read. Pass a from date for recent records. Follow every nextCursor with cursor alone to keep the same filters; indexing or unknown media coverage limits absence claims. Records retained Deleted at source are listed labelled (historical); inbox and unread list current records only.',
  list_threads:
    'List mail threads, chats (direct or group) and Slack conversations (kind channel for a channel; a DM is direct, a group DM group) by sources, name words and dates, most recently active first, with a threadId, kind, members and record count (deletedAtSource: how many of them are retained Deleted at source, not new activity). Use it to find a named group chat, Slack channel or thread, or the busiest ones in a date range.',
  count_records:
    "Count records in a scope grouped by source, account, day, week, month, counterpart Contact or thread: for how many, who most, which chat most, or when busiest. Takes list_records' filters, including inbox, unread, mentionsMe and replyThreadId (for example unread: true by source or thread: where unread items are; unread covers only the last 30 days. Tell the user about this limit. Use from/to to narrow the period). The total counts records retained Deleted at source once, with deletedAtSource as their historical subtotal; inbox and unread count current records only. No record text.",
  find_people:
    'Find Contacts by official name or identifier; observed-name matches are explicitly unapproved suggestions and do not verify an alias or add records. Results report known/unknown, nameKnown, officialNameSource and incomplete recognition. Use a Contact ID for records. With a Brief or imported group scopeName, or a relationship, list those people; ambiguous bare group names return qualified choices. Topics and chats need no Contact.',
  get_contact:
    "Read one Contact's official name, recognition and bounded unapproved name suggestions, identities, card fields, relationship, source-qualified Groups, attention and shared identities. Unknown defaults to Never unless the user chose otherwise. Preferences are not record urgency and do not filter unscoped records; a card or suggestion alone does not establish message history. Last interaction and card facts are current: a record or card deleted at source is not current activity.",
  calendar_range:
    'Use both bounds for past activity. Upcoming reads select the next occurrence per series; set occurrences to all for an explicit full schedule. List eligible calendar events overlapping two dates, including multi-day all-day events and retained records of disconnected accounts. Take today and tomorrow from the local date above, not UTC.',
};

TOOL_GUIDE.search +=
  ' File matches appear separately under files with an exact revision, page, match type and cite token. A visual match is an image embedding, not a complete caption. Missing or partial coverage limits absence claims.';
TOOL_GUIDE.get_record +=
  ' For an indexed file match, pass file with its exact id and revision instead of ids. Read page 1 for the page list, then request relevant pages with page and limit (at most five adjacent pages). Cite the page that supplies the claim. This read never starts indexing; read_files remains Drive-only.';
TOOL_GUIDE.list_records +=
  ' fileCoverage reports indexed files and pages separately; it does not add them to record counts.';
TOOL_GUIDE.count_records += ' fileCoverage is separate from total, which still counts records only.';

/** Retrieval eligibility: counts include records retained Deleted at source, reported as their own subtotal. */
const ELIGIBLE = sourceEligibleSql('r', 'c', 'retrieval');

/** A Slack account counts its messages: its profile cards are Contacts' cards, not Content (D117). */
const MESSAGES_NOT_CARDS = `NOT ${slackProfileSql('r')}`;

interface AccountRow {
  id: string;
  source: string;
  label: string | null;
  account_key: string;
  enabled: number;
  records: number;
  deleted_at_source: number;
  newest: number | null;
  newest_all_day: number | null;
}

export async function briefContext(deps: ToolDeps): Promise<ToolOutcome> {
  const now = deps.now();
  const rows = deps.db
    .prepare(
      `SELECT a.id,a.source,a.label,a.account_key,c.enabled,
      (SELECT count(*) FROM rag_documents d JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision WHERE d.account_id=a.id AND ${ELIGIBLE} AND ${MESSAGES_NOT_CARDS}) records,
      (SELECT count(*) FROM source_record_lifecycle h JOIN rag_documents d ON d.record_id=h.record_id JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
        WHERE h.state='deleted-at-source' AND d.account_id=a.id AND ${ELIGIBLE} AND ${MESSAGES_NOT_CARDS}) deleted_at_source,
      (SELECT max(d.timestamp) FROM rag_documents d JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision WHERE d.account_id=a.id AND ${ELIGIBLE} AND ${MESSAGES_NOT_CARDS}) newest,
      (SELECT d.all_day FROM rag_documents d JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision WHERE d.account_id=a.id AND ${ELIGIBLE} AND ${MESSAGES_NOT_CARDS}
        ORDER BY d.timestamp DESC, d.all_day ASC LIMIT 1) newest_all_day
    FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE c.phase NOT IN ${HIDDEN_PHASES_SQL}
    ORDER BY a.source, COALESCE(a.label,a.account_key)`,
    )
    .all() as AccountRow[];
  let semantic: 'ready' | 'disabled' | 'unavailable' = 'unavailable';
  const retrieval = deps.retrieval();
  if (retrieval) {
    try {
      semantic = (await retrieval.status()).semantic;
    } catch {
      semantic = 'unavailable';
    }
  }
  const accounts = rows.map((r) => ({
    source: r.source,
    account: r.label ?? r.account_key,
    connected: r.enabled === 1,
    // A newest all-day occurrence is a date (its date key), never a time.
    records: r.records,
    ...(r.deleted_at_source ? { deletedAtSource: r.deleted_at_source } : {}),
    newest:
      r.newest === null ? null : r.newest_all_day === 1 ? dateOfAllDayKey(r.newest) : formatLocal(r.newest, deps.zone),
  }));
  return {
    ok: true,
    sent: [],
    data: {
      now: formatLocal(now, deps.zone),
      timeZone: deps.zone,
      accounts,
      ...(accounts.length === 0 ? { note: 'No source is connected, so there is nothing to search.' } : {}),
      indexing: ragIndexing(deps.db),
      semanticSearch: semantic,
      ...peopleGroups(deps),
      tools: TOOL_GUIDE,
    },
  };
}

/**
 * The user's groups for Ask (add-contact-management): names, levels and member
 * counts in rank order, and the editable built-in defaults. Never a member's name: a
 * group's people come from find_people with group. A level is what the user
 * wants brought forward or kept quiet, not evidence of importance.
 */
function peopleGroups(deps: ToolDeps) {
  const page = listGroups(deps.db, { limit: 50 });
  const groups = page.groups;
  const defaults = priorityDefaults(deps.db);
  return {
    groups: groups.map((g) => ({
      name: g.name,
      scopeName: g.scopeName ?? `Brief / ${g.name} [local:${g.id}]`,
      origin: g.origin ?? 'local',
      readOnly: g.origin === 'imported',
      level: g.level,
      attention: attentionOfLevel(g.level),
      members: g.memberCount,
    })),
    groupsTruncated: page.nextCursor !== null,
    levels: { everyoneElse: defaults.everyone, services: defaults.services, unknown: defaults.unknown },
    attentionDefaults: {
      favorites: attentionOfLevel(defaults.favorites),
      everyoneElse: attentionOfLevel(defaults.everyone),
      services: attentionOfLevel(defaults.services),
      unknown: attentionOfLevel(defaults.unknown),
    },
    groupsNote:
      "Brief Groups are editable; imported Contact Groups are read-only source facts. Use each group's scopeName; duplicate bare names are ambiguous. Relationships are user-owned words. find_people with group lists members. Attention is a preference, not proof of urgency: Unknown defaults to Never unless changed, and explicit choices win. An incoming message waits in Needs your attention when no Never applies, no Done mark covers it, and either an Always setting (sender, conversation, star or message type) applies with no later reply, or priority matching is on and it matches an active priority on the user's Priorities page; a reply does not end a priority match. By priority (attention `priorities`) adds no wait of its own. A Done mark hides a message that would otherwise wait from every section. These tools cannot verify the Prioritized sections. inbox/unread read Standard Inbox. Rules do not hide unfiltered records.",
  };
}
