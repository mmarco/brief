/**
 * The card shapes Brief maps into Apple Contacts records. They keep the names of Contacts.framework (CNContact,
 * CNGroup), because the stored payload kept them; the iCloud Contacts client builds them from the vCards
 * (add-browser-session-sources D14).
 */
import type {
  ContactDate,
  ContactInstantMessage,
  ContactRelation,
  ContactSocialProfile,
  LabeledValue,
} from './cardFields.js';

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

export interface NativeContactGroup {
  nativeId: string;
  name: string;
  memberNativeIds: string[];
}
