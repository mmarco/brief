/**
 * Account modes (add-account-modes D1 to D4): the kind of each account, the one mode of the app, and the one answer
 * to "which accounts are in the mode". Reads run on any connection (main, reader, retrieval); main writes.
 */
import { CONSUMER_DOMAINS } from '../shared/web/consumerDomains';
import {
  isAccountKind,
  isAccountMode,
  kindInMode,
  type AccountKind,
  type AccountKindView,
  type AccountMode,
  type AccountModeView,
} from '../shared/web/accountMode';
import { accountGroupKey, resolveAccountGroupMembers } from '../shared/web/accountGroups';
import type { BrandId } from '../shared/web/sourceBrands';
import { SOURCE_DESCRIPTORS, type SourceKind } from '../shared/web/sourceDescriptors';
import type { ContentContext } from '../shared/web/context';
import { requireSource } from '../source/contract';
import type { Db } from './index';
import { stmt } from './statements';

const PERSONAL_SOURCES = new Set(['imessage', 'whatsapp', 'apple-notes', 'apple-contacts']);
const ADDRESS = /([^\s@:]+@([^\s@]+))$/;

/**
 * The kind of an account the user has not set (D2). Slack is work; the phone's own sources are personal; an Obsidian
 * vault follows its context; an account keyed by an email address follows the address's domain; the rest are Both.
 */
export function defaultAccountKind(
  source: string,
  accountKey: string,
  obsidianContext?: ContentContext | null,
): AccountKind {
  // Teams is held only for Microsoft work accounts (unify-teams-shared-surfaces D2).
  if (source === 'slack' || source === 'teams') return 'work';
  if (PERSONAL_SOURCES.has(source)) return 'personal';
  if (source === 'obsidian') return !obsidianContext || obsidianContext === 'ambiguous' ? 'both' : obsidianContext;
  const domain = ADDRESS.exec(accountKey.trim().toLowerCase())?.[2];
  if (!domain) return 'both';
  return CONSUMER_DOMAINS.has(domain) ? 'personal' : 'work';
}

/** The saved mode; All accounts until the user chooses another. */
export function getAccountMode(db: Db): AccountMode {
  try {
    const mode = stmt(db, 'SELECT mode FROM account_mode_state WHERE id=1').pluck().get();
    return isAccountMode(mode) ? mode : 'all';
  } catch (error) {
    // A profile of an older schema, opened read-only by a probe, has no mode: every account shows.
    if (error instanceof Error && /no such table/.test(error.message)) return 'all';
    throw error;
  }
}

export function setAccountMode(db: Db, mode: AccountMode, now = Date.now()): AccountMode {
  requireSource(isAccountMode(mode), 'invalid-account-mode');
  stmt(
    db,
    `INSERT INTO account_mode_state(id,mode,updated_at) VALUES(1,?,?)
     ON CONFLICT(id) DO UPDATE SET mode=excluded.mode,updated_at=excluded.updated_at`,
  ).run(mode, now);
  return mode;
}

/** Sets an account's kind; null returns the account to its default. */
export function setAccountKind(db: Db, accountId: string, kind: AccountKind | null, now = Date.now()): void {
  requireSource(stmt(db, 'SELECT 1 FROM source_accounts WHERE id=?').get(accountId), 'unknown-account');
  if (kind === null) {
    stmt(db, 'DELETE FROM account_mode_kinds WHERE account_id=?').run(accountId);
    return;
  }
  requireSource(isAccountKind(kind), 'invalid-account-kind');
  stmt(
    db,
    `INSERT INTO account_mode_kinds(account_id,kind,updated_at) VALUES(?,?,?)
     ON CONFLICT(account_id) DO UPDATE SET kind=excluded.kind,updated_at=excluded.updated_at`,
  ).run(accountId, kind, now);
}

/** Resolve the current brand identity and save all its source memberships as one choice. */
export function setAccountGroupKind(db: Db, brand: BrandId, key: string, kind: AccountKind, now = Date.now()): void {
  requireSource(isAccountKind(kind), 'invalid-account-kind');
  requireSource(brand !== 'obsidian', 'use-vault-context');
  db.transaction(() => {
    const rows = stmt(db, 'SELECT id accountId,source,account_key accountKey FROM source_accounts').all() as Array<{
      accountId: string;
      source: SourceKind;
      accountKey: string;
    }>;
    const members = resolveAccountGroupMembers(rows, brand, key);
    requireSource(members, 'unknown-account-group');
    for (const member of members) setAccountKind(db, member.accountId, kind, now);
  })();
}

/** Every account's kind: the user's choice, else the default. */
export function accountKinds(db: Db): AccountKindView[] {
  const rows = stmt(
    db,
    `SELECT a.id,a.source,a.account_key accountKey,k.kind,v.context vault FROM source_accounts a
     LEFT JOIN account_mode_kinds k ON k.account_id=a.id LEFT JOIN obsidian_vaults v ON v.account_id=a.id ORDER BY a.id`,
  ).all() as Array<{
    id: string;
    source: string;
    accountKey: string;
    kind: string | null;
    vault: ContentContext | null;
  }>;
  const chosenByGroup = new Map<string, Set<AccountKind>>();
  const groupOf = (row: (typeof rows)[number]): string => {
    const brand = SOURCE_DESCRIPTORS[row.source as SourceKind]?.brand;
    if (!brand) return `legacy\u0000${row.id}`;
    return `${brand}\u0000${accountGroupKey(brand, row.source as SourceKind, row.accountKey, row.id)}`;
  };
  for (const row of rows) {
    if (!isAccountKind(row.kind)) continue;
    const group = groupOf(row);
    const choices = chosenByGroup.get(group) ?? new Set<AccountKind>();
    choices.add(row.kind);
    chosenByGroup.set(group, choices);
  }
  return rows.map((row) => {
    if (isAccountKind(row.kind)) return { accountId: row.id, kind: row.kind, chosen: true };
    const choices = chosenByGroup.get(groupOf(row));
    const inherited = choices?.size === 1 ? [...choices][0] : undefined;
    return inherited
      ? { accountId: row.id, kind: inherited, chosen: true }
      : { accountId: row.id, kind: defaultAccountKind(row.source, row.accountKey, row.vault), chosen: false };
  });
}

export function accountModeView(db: Db): AccountModeView {
  return { mode: getAccountMode(db), kinds: accountKinds(db) };
}

/** The ids of the accounts the mode shows, or null under All accounts (no filter). */
export function accountsInMode(db: Db): Set<string> | null {
  const mode = getAccountMode(db);
  if (mode === 'all') return null;
  return new Set(
    accountKinds(db)
      .filter((row) => kindInMode(row.kind, mode))
      .map((row) => row.accountId),
  );
}

/** Whether the mode shows this account. */
export function accountInMode(db: Db, accountId: string): boolean {
  return accountsInMode(db)?.has(accountId) ?? true;
}

/**
 * The mode as one SQL term over an account id column, with its positional parameters; null under All accounts.
 * Accounts are few, so the ids are bound.
 */
export function accountModeSql(db: Db, column: string): { sql: string; params: string[] } | null {
  const ids = accountsInMode(db);
  if (!ids) return null;
  if (!ids.size) return { sql: '0', params: [] };
  return { sql: `${column} IN (${[...ids].map(() => '?').join(',')})`, params: [...ids] };
}

/** The same term with the ids written into the SQL, for a query whose parameters are positional and fixed. */
export function accountModeInlineSql(db: Db, column: string): string | null {
  const ids = accountsInMode(db);
  if (!ids) return null;
  if (!ids.size) return '0';
  return `${column} IN (${[...ids].map((id) => `'${id.replaceAll("'", "''")}'`).join(',')})`;
}

/**
 * A Contact the mode shows (D4), as SQL over the Contact's id: it has a source card or took part in a record from an
 * account in the mode, or it has neither from any account (a Contact the user made). Null under All accounts.
 */
export function contactInModeSql(db: Db, contactId: string): string | null {
  const cards = accountModeInlineSql(db, 'mc.account_id');
  const records = accountModeInlineSql(db, 'mr.account_id');
  if (!cards || !records) return null;
  const card = (extra: string): string =>
    `EXISTS(SELECT 1 FROM contact_source_cards mc WHERE mc.contact_id=${contactId}${extra})`;
  const party = (extra: string): string =>
    `EXISTS(SELECT 1 FROM contact_identity_holders mi
      JOIN source_participant_identifiers mp ON mp.identity_kind=mi.identity_kind AND mp.identity_value=mi.identity_value
      JOIN source_records mr ON mr.id=mp.record_id AND mr.revision=mp.source_revision
      WHERE mi.contact_id=${contactId}${extra})`;
  return `(${card(` AND ${cards}`)} OR ${party(` AND ${records}`)} OR (NOT ${card('')} AND NOT ${party('')}))`;
}
