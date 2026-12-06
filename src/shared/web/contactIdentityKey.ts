/** Source identity keys shared by Contact composition and name review. */
export const IDENTITY_KINDS = ['email', 'phone', 'handle', 'card'] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];
export interface ContactIdentityKey {
  kind: IdentityKind;
  value: string;
}
