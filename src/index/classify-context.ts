/**
 * Personal/work context classifier for email-shaped Content.
 *
 * The privacy contract (CLAUDE.md core rule #5) is downstream: any
 * `ambiguous` Content is pinned to Tier 0 (on-device) by the LLM router.
 * This module only produces the tag, and it is deliberately conservative:
 * it says `personal` or `work` only when every counterpart agrees, and
 * `ambiguous` otherwise.
 *
 *   counterpart domains (every own address excluded)
 *          │
 *          ├─ empty ──────────────────────────────▶ ambiguous
 *          ├─ every one ∈ CONSUMER_DOMAINS ───────▶ personal
 *          ├─ every one ∈ workDomains ∪ {own*} ───▶ work      (* an own domain only
 *          │                                                    when it is not consumer)
 *          └─ anything else (unknown / mixed) ────▶ ambiguous
 *
 * "Own" is the record's account address plus every Google account address
 * Brief holds (src/db/contacts/ownAddresses.ts, add-multiple-google-accounts), and the
 * own address of every Apple Mail account, which is never a counterpart but
 * whose domain is not a work domain (redesign-contact-page), so
 * mail between two of the user's accounts has no counterpart, and a work
 * account's domain is a work domain for every account. Callers: the Gmail,
 * Google Calendar, Apple Calendar and Apple Mail mappers (Apple Mail's own
 * account is null: its Apple Account address is passed as a personal address).
 * `workDomains` comes from BRIEF_WORK_DOMAINS.
 *
 * Context is written once at ingest; `upsertContent`'s ON CONFLICT never
 * rewrites it, so changing the rules re-tags rows only after a reconnect.
 */

import { CONSUMER_DOMAINS } from '../shared/web/consumerDomains';

export type Context = 'personal' | 'work' | 'ambiguous';

export { CONSUMER_DOMAINS };

/**
 * Lower-cased domain of an email address, or null when the input has no
 * `@` with a non-empty domain. `+suffix` aliases and display names are
 * irrelevant to the domain and are not parsed here.
 */
export function domainOf(address: string): string | null {
  const at = address.lastIndexOf('@');
  if (at < 0) return null;
  const domain = address
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain.length > 0 ? domain : null;
}

/**
 * Parse `BRIEF_WORK_DOMAINS` ("acme.com, Sub.Acme.com ,") into a de-duped,
 * lower-cased list. Empty / undefined → [].
 */
export function parseWorkDomains(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const d = part.trim().toLowerCase();
    if (d.length > 0 && !out.includes(d)) out.push(d);
  }
  return out;
}

export interface ClassifyInput {
  /** Domains of every party other than the user, any case, may repeat. */
  counterpartDomains: readonly string[];
  /** Domain of the authenticated account; null when unknown (Apple Mail). */
  selfDomain: string | null;
  /** Domains of the user's other own addresses (every Google account Brief holds). */
  ownDomains?: readonly string[];
  /** User-declared work domains (already lower-cased or not; normalized here). */
  workDomains: readonly string[];
}

export function classifyByEmailDomain(input: ClassifyInput): Context {
  const counterparts = new Set(input.counterpartDomains.map((d) => d.trim().toLowerCase()).filter((d) => d.length > 0));
  if (counterparts.size === 0) return 'ambiguous';

  const self = input.selfDomain ? input.selfDomain.trim().toLowerCase() : null;
  const work = new Set(input.workDomains.map((d) => d.trim().toLowerCase()));
  if (self && !CONSUMER_DOMAINS.has(self)) work.add(self);
  for (const own of input.ownDomains ?? []) {
    const d = own.trim().toLowerCase();
    if (d.length > 0 && !CONSUMER_DOMAINS.has(d)) work.add(d);
  }

  let allConsumer = true;
  let allWork = true;
  for (const d of counterparts) {
    if (!CONSUMER_DOMAINS.has(d)) allConsumer = false;
    if (!work.has(d)) allWork = false;
  }
  if (allConsumer) return 'personal';
  if (allWork) return 'work';
  return 'ambiguous';
}

/** The user's own addresses as a mapper sees them: its account's, and every other one Brief holds. */
export interface OwnAddresses {
  /** The address of the account that imported the record; null when unknown (Apple Mail). */
  account: string | null;
  /** Every Google account address Brief holds (src/db/contacts/ownAddresses.ts). */
  addresses: readonly string[];
  /**
   * The user's other own addresses whose domains say nothing about work: an
   * Apple Mail account's own address (an iCloud custom domain is personal).
   * Never counterparts, and never a work domain.
   */
  personal?: readonly string[];
}

/**
 * Convenience for mappers: derive counterpart domains from participant
 * addresses, excluding every one of the user's own addresses, then classify.
 */
export function classifyParticipants(
  participantAddresses: readonly string[],
  own: OwnAddresses,
  workDomains: readonly string[],
): Context {
  const selfLower = own.account ? own.account.trim().toLowerCase() : null;
  const owned = new Set(own.addresses.map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0));
  if (selfLower) owned.add(selfLower);
  const personal = new Set(
    (own.personal ?? []).map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0 && !owned.has(a)),
  );
  const counterpartDomains: string[] = [];
  for (const a of participantAddresses) {
    const lower = a.trim().toLowerCase();
    if (lower.length === 0) continue;
    if (owned.has(lower) || personal.has(lower)) continue;
    const d = domainOf(lower);
    if (d) counterpartDomains.push(d);
  }
  return classifyByEmailDomain({
    counterpartDomains,
    selfDomain: selfLower ? domainOf(selfLower) : null,
    ownDomains: [...owned].flatMap((a) => domainOf(a) ?? []),
    workDomains,
  });
}
