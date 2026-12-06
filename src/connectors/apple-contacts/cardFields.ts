/** The labeled values a Contacts.app card carries, as the native binding returns them. */
/** A value from a Contacts.app card with its label ("work", "mobile"), or null when unlabeled. */
export interface LabeledValue {
  label: string | null;
  value: string;
}

export interface ContactSocialProfile {
  label: string | null;
  service: string;
  username: string;
  url: string;
}

export interface ContactInstantMessage {
  label: string | null;
  service: string;
  username: string;
}

export interface ContactRelation {
  label: string | null;
  name: string;
}

/** `date` is YYYY-MM-DD; the year is 0000 when the card stores only month and day. */
export interface ContactDate {
  label: string | null;
  date: string;
}
