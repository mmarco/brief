/**
 * Typed surface over the Contacts.framework native binding.
 *
 * The actual `.node` artifact is built from `binding.gyp` + `src/contacts.mm`
 * during `npm install` (the binding's own `gypfile: true` triggers
 * node-gyp), and re-built for Electron's ABI by `electron-builder
 * install-app-deps`. NAPI keeps the artifact ABI-stable across Node and
 * Electron without a swap-rebuild.
 *
 * Tests never import the real native module; they pass a `NativeContacts`
 * stub through DI to AppleContactsConnector.
 *
 * Read-only by design. When a future increment adds add/update/delete,
 * extend `NativeContacts` with the corresponding methods and follow the
 * extension-point comment in `src/contacts.mm` (§3 — Field writers).
 */

import { createRequire } from 'node:module';
import { APPLE_NATIVE_BINDINGS, nativeBindingModule } from '../../../shared/node/nativeBinding.js';
import type {
  ContactDate,
  ContactInstantMessage,
  ContactRelation,
  ContactSocialProfile,
  LabeledValue,
} from '../cardFields.js';

export interface RawContact {
  /** CNContact.identifier — stable across launches. */
  identifier: string;
  givenName: string;
  familyName: string;
  middleName: string;
  nickname: string;
  namePrefix: string;
  nameSuffix: string;
  organizationName: string;
  jobTitle: string;
  departmentName: string;
  /**
   * Every labeled value carries the label through
   * `[CNLabeledValue localizedStringForLabel:]` ("work", "mobile", a custom
   * label verbatim), or null when the card leaves it unlabeled.
   */
  emailAddresses: LabeledValue[];
  /**
   * `value` is CNPhoneNumber.stringValue as typed in Contacts. The upsert
   * pipeline formats it (src/shared/node/phone.ts) before storing or matching.
   */
  phoneNumbers: LabeledValue[];
  /** URLs from CNContactUrlAddressesKey (personal websites, LinkedIn, etc.). */
  urlAddresses: string[];
  /** Pre-formatted via CNPostalAddressFormatter — multi-line strings. */
  postalAddresses: string[];
  /** YYYY-MM-DD when set; year may be 0000 if the user only stored month/day. */
  birthday: string | null;
  /** `service` is the localized service name ("LinkedIn"). */
  socialProfiles: ContactSocialProfile[];
  /** `service` is the localized service name ("Skype"). */
  instantMessageAddresses: ContactInstantMessage[];
  contactRelations: ContactRelation[];
  /** Labeled dates other than the birthday ("anniversary"), YYYY-MM-DD, year 0000 when unset. */
  dates: ContactDate[];
  imageData: Buffer | null;
  /** ms since epoch from CNContact.modificationDate, or 0 — Apple keeps modificationDate private. */
  modifiedAtMs: number;
}

export type AuthStatus = 'notDetermined' | 'authorized' | 'denied' | 'restricted' | 'limited' | 'unknown';

export interface BoundedContactsSnapshot {
  cards: RawContact[];
  complete: boolean;
  changed: boolean;
  authorization: AuthStatus;
  /** Absent on older bindings; never grants empty-group replacement authority. */
  groups?: NativeContactGroup[];
  groupsComplete?: boolean;
}

export interface NativeContactGroup {
  nativeId: string;
  name: string;
  memberNativeIds: string[];
}

export interface NativeContacts {
  getAuthStatus(): AuthStatus;
  /**
   * Fire the OS access prompt when status is `notDetermined`. When status
   * is already `denied` or `restricted`, this opens the System Settings
   * privacy pane as a recovery affordance and resolves with the current
   * status (no prompt — Apple won't re-prompt after a denial). When status
   * is `authorized`, resolves immediately.
   */
  requestAccess(): Promise<AuthStatus>;

  fetchAllContacts(): Promise<RawContact[]>;
  /** Bounded unified-store enumeration; never acquires image bytes. */
  fetchBoundedSnapshot(maxCards: number, maxBytes: number): Promise<BoundedContactsSnapshot>;

  /**
   * Predicate fetches over the unified contact store. Useful for entity
   * resolution from Inc 7 onward (Gmail sender → CNContact merge etc).
   * All return Promises so callers don't block the event loop on the
   * Contacts.framework call.
   */
  findContactsByName(name: string): Promise<RawContact[]>;
  findContactByIdentifier(identifier: string): Promise<RawContact | null>;
  findContactsByEmail(email: string): Promise<RawContact[]>;
  /**
   * Predicate fetch by phone number. Used by Inc 9 iMessage entity
   * resolution to merge a handle like `+14155551234` into the existing
   * Apple Contacts graph instead of creating a phone-only stub.
   * Accepts any string Contacts.framework's CNPhoneNumber will tolerate
   * — E.164 is preferred but the predicate handles loose formats.
   */
  findContactsByPhone(phone: string): Promise<RawContact[]>;

  /** Subscribe to CNContactStoreDidChange. Returns an unsubscribe handle. */
  subscribeChanges(cb: () => void): () => void;
  /** Returns the user's "me" contact card, if one is set. */
  getCurrentUserMe(): RawContact | null;
}

let cached: NativeContacts | null = null;

/**
 * Load the native binding. Throws on non-darwin platforms or when the
 * binding hasn't been rebuilt for the current ABI. Production callers
 * wrap this in a try/catch and surface the failure as a connector
 * `error` status in Settings — the rest of Brief still works without
 * the Contacts binding.
 */
export function loadNative(): NativeContacts {
  if (cached) return cached;
  if (process.platform !== 'darwin') {
    throw new Error('apple-contacts native binding is darwin-only');
  }
  // The native binding is published as a private file: dependency
  // (`brief-apple-contacts-native`) declared in the root package.json.
  // npm runs node-gyp via the binding's own `install` script, so the
  // `.node` artifact lands at
  // node_modules/brief-apple-contacts-native/build/Release/contacts.node.
  // Requiring the package name keeps the resolution stable across
  // dev (`npm run dev`), tests (`npm test`), and packaging
  // (`electron-builder install-app-deps`). Use createRequire so this
  // file stays ESM-friendly. A packaged build requires its Resources copy
  // instead (nativeBindingModule).
  const requireFn = createRequire(import.meta.url);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const native = requireFn(nativeBindingModule(APPLE_NATIVE_BINDINGS.contacts)) as NativeContacts;
  cached = native;
  return native;
}
