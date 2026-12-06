/**
 * Account modes (add-account-modes): the app shows all accounts, the work accounts or the personal accounts. A mode
 * selects whole accounts by their kind. It never filters by a record's stored context (`context.ts`).
 */
export type AccountMode = 'all' | 'work' | 'personal';
export const ACCOUNT_MODES: readonly AccountMode[] = ['all', 'work', 'personal'];
export const ACCOUNT_MODE_LABELS: Record<AccountMode, string> = {
  all: 'All accounts',
  work: 'Work',
  personal: 'Personal',
};
export const ACCOUNT_MODE_ICONS: Record<AccountMode, string> = {
  all: 'all_inclusive',
  work: 'work_outline',
  personal: 'home',
};

/** What an account is for. Both shows in every mode. */
export type AccountKind = 'work' | 'personal' | 'both';
export const ACCOUNT_KINDS: readonly AccountKind[] = ['work', 'personal', 'both'];
export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = { work: 'Work', personal: 'Personal', both: 'Both' };

export const isAccountMode = (value: unknown): value is AccountMode => ACCOUNT_MODES.some((mode) => mode === value);
export const isAccountKind = (value: unknown): value is AccountKind => ACCOUNT_KINDS.some((kind) => kind === value);

/** Work shows Work and Both; Personal shows Personal and Both; All accounts shows every kind. */
export function kindInMode(kind: AccountKind, mode: AccountMode): boolean {
  return mode === 'all' || kind === 'both' || kind === mode;
}

/** An account's kind with whether the user set it. */
export interface AccountKindView {
  accountId: string;
  kind: AccountKind;
  /** False while the kind is Brief's default. */
  chosen: boolean;
}
export interface AccountModeView {
  mode: AccountMode;
  kinds: AccountKindView[];
}
