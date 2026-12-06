import type { SandboxWorkspace } from './workspace';

export interface SampleAnswer {
  text: string;
  recordIds: string[];
  title: string;
}

export const sampleQuestions = [
  'What needs my attention today?',
  'What was the Q3 paid tier decision?',
  'What is the latest with Anna?',
  'Which priorities need Anna’s input?',
  'What is the latest with Anna on Q3 pricing?',
  'Why was the on-call rollout paused?',
  'Who owns GTM for the legacy refund window?',
  'What do the discovery and onboarding metrics say?',
] as const;

export function scopedQuestions(workspace: SandboxWorkspace, contactId: string): string[] {
  const contact = workspace.contacts.find((item) => item.id === contactId);
  if (!contact) return [];
  const name = contact.displayName;
  const questions: Record<string, string[]> = {
    'sandbox-contact-anna': [`What is the latest with ${name} on Q3 pricing?`, 'Which priorities need Anna’s input?'],
    'sandbox-contact-mia': ['What does Mia own for the legacy refund window?'],
    'sandbox-contact-leila': ['What does Leila need to tell the customer at renewal?'],
    'sandbox-contact-dev': ['Why did Dev pause the on-call rollout?'],
    'sandbox-contact-theo': ['What does Theo need to verify in the rollback drill?'],
    'sandbox-contact-sam': ['What did Sam and I agree about Sunday?'],
  };
  return [...(questions[contactId] ?? []), `What is the latest with ${name}?`];
}

const cite = (recordId: string) => `{{cite:content:${recordId}}}`;

function answer(
  workspace: SandboxWorkspace,
  title: string,
  claims: Array<{ text: string; id: string }>,
): SampleAnswer | null {
  if (claims.some((claim) => !workspace.records.some((record) => record.id === claim.id))) return null;
  return {
    title,
    text: claims.map((claim) => `${claim.text} ${cite(claim.id)}`).join('\n\n'),
    recordIds: claims.map((claim) => claim.id),
  };
}

/** Returns only prepared answers. A caller presents sampleQuestions when this returns null. */
export function selectSampleAnswer(
  workspace: SandboxWorkspace,
  question: string,
  contactId?: string,
): SampleAnswer | null {
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const q = normalize(question);
  const namedContact = workspace.contacts.find((c) => {
    const name = normalize(c.displayName);
    const scoped = scopedQuestions(workspace, c.id).some((sample) => normalize(sample) === q);
    return (
      scoped ||
      q === normalize('What is the latest with ' + name.split(' ')[0] + '?') ||
      (c.id === 'sandbox-contact-anna' && q.includes('anna'))
    );
  });
  const recognized =
    sampleQuestions.some((sample) => normalize(sample) === q) ||
    (namedContact && scopedQuestions(workspace, namedContact.id).some((sample) => normalize(sample) === q));
  if (!recognized || (contactId && namedContact && contactId !== namedContact.id)) return null;
  const isAnna = namedContact?.id === 'sandbox-contact-anna';
  const pricing = /q3|pric|paid tier|offsite/.test(q);
  const rollout = /migration|rollout|on call|launch cut|rollback/.test(q);
  const refund = /refund|renewal|gtm|customer/.test(q);
  const metrics = /discovery|onboarding|metric|conversion/.test(q);
  const respond = (title: string, claims: Array<{ text: string; id: string }>): SampleAnswer | null =>
    contactId && claims.some((claim) => !workspace.recordContacts[claim.id]?.includes(contactId))
      ? null
      : answer(workspace, title, claims);

  if (isAnna && /priorit|input/.test(q))
    return respond('Priorities needing Anna’s input', [
      {
        text: 'Anna needs the discovery interviews and November onboarding conversion before Q3 pricing sign-off.',
        id: 'sandbox-pricing-anna-email',
      },
      {
        text: 'Her pricing channel update fixes Team and Business as the paid tiers, while the offsite group reviews the supporting cut.',
        id: 'sandbox-pricing-anna-slack',
      },
      {
        text: 'The offsite agenda brings Anna, Mia and Dev together to decide the paid tiers.',
        id: 'sandbox-offsite-event',
      },
    ]);

  if (/needs my attention|attention today|what matters today/.test(q))
    return respond('Today across pricing, rollout and renewal', [
      {
        text: 'Anna needs the discovery and onboarding cut for the Q3 pricing offsite.',
        id: 'sandbox-pricing-anna-slack',
      },
      {
        text: 'Dev paused the on-call rollout because migration tooling misses the launch cut.',
        id: 'sandbox-migration-slack',
      },
      {
        text: 'Leila needs the confirmed legacy refund window for the renewal reply, while Mia owns GTM language.',
        id: 'sandbox-refund-outlook',
      },
    ]);

  if (namedContact?.id === 'sandbox-contact-sam' && q.includes('sunday'))
    return respond('Sunday plans with Sam', [
      { text: 'Sam offered to bring speakers for the listening session in Messages.', id: 'sandbox-weekend-imessage' },
      { text: 'You confirmed on WhatsApp that you would bring the playlist.', id: 'sandbox-weekend-whatsapp' },
      { text: 'The listening session is also on your calendar.', id: 'sandbox-weekend-event' },
    ]);
  if (rollout)
    return respond('Migration launch and on-call rollout', [
      {
        text: 'Dev says migration tooling misses the launch cut. The retry dashboard and rollback drill must finish before the on-call rollout resumes.',
        id: 'sandbox-migration-slack',
      },
      { text: 'The rollout is paused, and Theo owns the Monday rollback drill.', id: 'sandbox-migration-email' },
      { text: 'The launch checklist records the missing dashboard and owners.', id: 'sandbox-migration-note' },
    ]);
  if (refund)
    return respond('Legacy refund window and GTM ownership', [
      {
        text: 'Leila says the customer keeps its 30-day legacy refund window through renewal. Mia owns GTM language and Leila owns the customer reply.',
        id: 'sandbox-refund-outlook',
      },
      {
        text: 'Mia repeats the GTM owner split and says to keep the 30-day window in the current quote.',
        id: 'sandbox-refund-slack',
      },
      { text: 'Finance later confirmed the renewal window.', id: 'sandbox-refund-gmail' },
    ]);
  if (pricing && isAnna)
    return respond('Latest with Anna on Q3 pricing', [
      {
        text: 'Anna proposed Free, Team at $18 per seat, Business at $32, with Enterprise held for sales.',
        id: 'sandbox-pricing-anna-email',
      },
      {
        text: 'She reports that the paid tier decision is Team and Business, while the offsite still needs the discovery and onboarding cut.',
        id: 'sandbox-pricing-anna-slack',
      },
      {
        text: 'The pricing offsite with Anna, Mia and Dev will review the discovery and onboarding metrics.',
        id: 'sandbox-offsite-event',
      },
    ]);
  if (pricing)
    return respond('Q3 paid tier decision', [
      {
        text: 'The decision brief lists Free, Team at $18 per seat and Business at $32 per seat. Enterprise stays sales-led.',
        id: 'sandbox-pricing-drive',
      },
      {
        text: 'Anna confirms the Team and Business paid tiers in the pricing channel.',
        id: 'sandbox-pricing-anna-slack',
      },
      {
        text: 'The offsite agenda asks the group to review discovery and onboarding conversion before final sign-off.',
        id: 'sandbox-offsite-event',
      },
    ]);
  if (metrics)
    return respond('Discovery and onboarding metrics', [
      { text: 'Eleven of 15 interviewees asked for a paid team tier.', id: 'sandbox-discovery-email' },
      {
        text: 'November onboarding conversion rose to 28% from 22% in October. Activation was 61%.',
        id: 'sandbox-onboarding-metrics',
      },
      { text: 'Anna asked for these numbers before the Q3 pricing sign-off.', id: 'sandbox-pricing-anna-email' },
    ]);
  if (isAnna)
    return respond('Latest with Anna', [
      {
        text: 'Anna is leading the Q3 pricing tier decision and asked for onboarding and expansion numbers.',
        id: 'sandbox-pricing-anna-email',
      },
      {
        text: 'She set the pricing offsite agenda around discovery and onboarding conversion.',
        id: 'sandbox-offsite-event',
      },
      {
        text: 'Her latest pricing channel update names Team and Business as the paid tiers.',
        id: 'sandbox-pricing-anna-slack',
      },
    ]);
  if (namedContact) {
    const records = workspace.records
      .filter((record) => workspace.recordContacts[record.id]?.includes(namedContact.id))
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .slice(0, 3);
    if (records.length === 0) return null;
    return respond(
      `Latest with ${namedContact.displayName}`,
      records.map((record) => ({
        text: `${namedContact.displayName} appears in ${record.title ?? record.label ?? record.source}: ${record.preview}`,
        id: record.id,
      })),
    );
  }
  return null;
}
