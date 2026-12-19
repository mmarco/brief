/**
 * Whether each source's exact-message stars sync natively (message-stars "Each source has a declared star sync
 * capability"; design D5). `native` sources send the user's Star, Unstar or Retry to the provider through a
 * registered writer once the account allows it; `local` sources keep the star Only in Brief and never claim or
 * attempt a provider change. Only a capability verified to produce a user-visible native star is `native`:
 * Gmail (the STARRED label, PR4) and Outlook Mail (the flag, PR5) are native. Apple Mail, Slack and iMessage stay local by
 * decision (2026-10-20); WhatsApp stays local until a separate change verifies native starring.
 */
import type { StarSource } from './messageStars';

export type StarCapability = 'native' | 'local';

export const STAR_CAPABILITY: Record<StarSource, StarCapability> = {
  gmail: 'native',
  'apple-mail': 'local',
  'outlook-mail': 'native',
  slack: 'local',
  whatsapp: 'local',
  imessage: 'local',
  // Brief keeps Teams stars Only in Brief: Teams has no star of its own (unify-teams-shared-surfaces).
  teams: 'local',
};
