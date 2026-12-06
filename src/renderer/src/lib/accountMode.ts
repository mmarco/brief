/**
 * The app's account mode in the window (add-account-modes D3, D6): read from the profile, saved through main, never
 * in browser storage. A mode shows other accounts on every page, and each page keeps its own caches (warm Inbox pages,
 * the chat navigation cache, counts, search), so a change reloads the window on its current address: every page then
 * reads once under the new mode.
 */
import { useSyncExternalStore } from 'react';
import type { AccountKind, AccountMode, AccountModeView } from '../../../shared/web/accountMode';
import type { BrandId } from '../../../shared/web/sourceBrands';
import { brief } from './brief.js';

const EMPTY: AccountModeView = { mode: 'all', kinds: [] };
let view: AccountModeView = EMPTY;
let started = false;
const listeners = new Set<() => void>();

function emit(next: AccountModeView): void {
  view = next;
  for (const listener of listeners) listener();
}

/** What a change shows: the mode, and under Work or Personal the accounts in it. */
const shown = (v: AccountModeView): string =>
  JSON.stringify([v.mode, v.mode === 'all' ? [] : v.kinds.map((k) => [k.accountId, k.kind])]);

async function read(reloadOnChange: boolean): Promise<void> {
  try {
    const bridge = brief('background');
    if (!bridge?.accountMode) return;
    const next = await bridge.accountMode();
    const changed = shown(next) !== shown(view);
    emit(next);
    if (changed && reloadOnChange) window.location.reload();
  } catch {
    /* The last known mode stays. */
  }
}

function start(): void {
  if (started) return;
  started = true;
  void read(false);
  brief()?.onInboxLocalChanged?.((change) => {
    if (change.kind === 'account-mode') void read(true);
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => listeners.delete(listener);
}

/** The saved mode and each account's kind; All accounts until the profile's answer arrives. */
export function useAccountModeView(): AccountModeView {
  return useSyncExternalStore(
    subscribe,
    () => view,
    () => EMPTY,
  );
}

/** Saves the mode. Main's announcement then reloads the window under it. */
export async function chooseAccountMode(mode: AccountMode): Promise<void> {
  if (mode === view.mode) return;
  await brief().setAccountMode(mode);
}

/** Saves an account's kind; null returns it to Brief's default. */
export async function chooseAccountKind(accountId: string, kind: AccountKind | null): Promise<void> {
  const next = await brief().setAccountKind(accountId, kind);
  if (view.mode === 'all') emit(next);
}

const groupSaves = new Map<string, Promise<void>>();

async function queueKindSave(identity: string, work: () => Promise<AccountModeView>): Promise<void> {
  const previous = groupSaves.get(identity);
  const save = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(work).then((next) => {
    if (view.mode === 'all') emit(next);
  });
  groupSaves.set(identity, save);
  try {
    await save;
  } finally {
    if (groupSaves.get(identity) === save) groupSaves.delete(identity);
  }
}

/** Keep each account's saves in user order and publish only committed readbacks. */
export function chooseAccountGroupKind(
  brand: Exclude<BrandId, 'obsidian'>,
  key: string,
  kind: AccountKind,
): Promise<void> {
  return queueKindSave(`${brand}\u0000${key}`, () => brief().setAccountGroupKind(brand, key, kind));
}

/** The vault owner changes context, relabels notes and commits its account kind in one write. */
export function chooseObsidianVaultKind(key: string, accountId: string, kind: AccountKind): Promise<void> {
  return queueKindSave(`obsidian\u0000${key}`, async () => {
    await brief().setObsidianVaultContext(accountId, kind === 'both' ? 'ambiguous' : kind);
    return brief().accountMode();
  });
}

/** Test seam: forget the window's state. */
export function resetAccountModeForTests(): void {
  groupSaves.clear();
  view = EMPTY;
  started = false;
  listeners.clear();
}
