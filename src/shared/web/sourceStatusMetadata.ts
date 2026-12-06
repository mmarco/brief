import type { InspectionSummary } from './sourceInspection';
/** Local database facts used to compose Settings' live status rows. */
export interface AccountStatusFacts {
  liveRecords: number;
  records: number;
  generation: number;
  /** Slack (D120): copies Free up space would delete, and whether Settings suggests it (100 MB or more). */
  slackReclaim?: { files: number; bytes: number; suggest: boolean };
}
export type SourceStatusFacts = Record<string, AccountStatusFacts>;
export type WhatsappHistory = Record<string, NonNullable<InspectionSummary['history']>>;
