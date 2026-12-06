import type { SOURCE_DESCRIPTORS, SourceKind } from '../sourceDescriptors';

export type InboxSource = {
  [K in SourceKind]: (typeof SOURCE_DESCRIPTORS)[K]['inboxPosition'] extends number ? K : never;
}[SourceKind];

export interface InboxAccountCount {
  source: InboxSource;
  accountId: string;
  count: number;
}
