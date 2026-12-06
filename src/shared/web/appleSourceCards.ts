export interface AppleSourceCardSummary {
  id: string;
  accountId: string;
  displayName: string;
  nativeKey: string;
}
export interface AppleSourceCardPage {
  items: AppleSourceCardSummary[];
  nextCursor: string | null;
}
export interface AppleSourceCardDetail extends AppleSourceCardSummary {
  card: {
    source: 'apple-contacts';
    identifiers: Array<{
      kind: 'email' | 'phone' | 'handle';
      label: string | null;
      value: string;
      normalizedValue: string;
    }>;
    fields: {
      organization: string;
      jobTitle: string;
      birthday: string | null;
      postalAddresses: string[];
      urls: string[];
    };
  };
}
