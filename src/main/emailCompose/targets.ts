import { parseAddressList, type ComposeFields, type MailProvider } from '../../shared/web/emailCompose';
import type { ComposeAccountContext } from './service';

export type ComposeHeldMessage = {
  provider: MailProvider;
  accountId: string;
  recordId: string;
  nativeMessageId: string;
  isDraft: boolean;
  subject: string;
  replyTo: string;
  bodyMarkdown: string;
  participants: { role: 'sender' | 'to' | 'cc' | 'bcc'; address: string }[];
};
const lower = (address: string) => address.toLowerCase();
function unique(addresses: readonly string[], excluded: ReadonlySet<string>): string[] {
  const seen = new Set(excluded);
  return addresses.filter((address) => {
    const key = lower(address);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
/**
 * The one addressing rule for a Reply, Reply all or Forward: the draft's first fields and the reply box's preview before
 * any draft (edit-email-recipients D4). It needs no body.
 */
export function replyAddressing(
  kind: 'reply' | 'reply-all' | 'forward',
  held: Omit<ComposeHeldMessage, 'bodyMarkdown'>,
  account: ComposeAccountContext,
): Pick<ComposeFields, 'to' | 'cc' | 'subject'> {
  if (held.accountId !== account.accountId || held.provider !== account.provider)
    throw new Error('email-compose-account-changed');
  if (held.isDraft) throw new Error('email-compose-draft-parent');
  const of = (role: 'sender' | 'to' | 'cc') =>
    held.participants.filter((party) => party.role === role).map((party) => party.address);
  const senders = of('sender');
  if (!senders.length) throw new Error('email-compose-parent-unavailable');
  const own = new Set([...account.ownAddresses, account.address].map(lower));
  const ownMessage = senders.every((address) => own.has(lower(address)));
  const requested = parseAddressList(held.replyTo).valid;
  const answered = ownMessage ? [] : unique(requested.length ? requested : senders, own);
  const to =
    kind === 'forward'
      ? []
      : kind === 'reply'
        ? ownMessage
          ? unique(of('to'), own)
          : answered
        : [...answered, ...unique(of('to'), new Set([...own, ...answered.map(lower)]))];
  const cc = kind === 'reply-all' ? unique(of('cc'), new Set([...own, ...to.map(lower)])) : [];
  if (kind !== 'forward' && !to.length && !cc.length) to.push(account.address);
  const prefix = kind === 'forward' ? 'Fwd: ' : 'Re: ',
    present = kind === 'forward' ? /^fwd?:/i : /^re:/i;
  return {
    to: to.join(', '),
    cc: cc.join(', '),
    subject: present.test(held.subject.trim()) ? held.subject : prefix + held.subject,
  };
}
export function replyFields(
  kind: 'reply' | 'reply-all' | 'forward',
  held: ComposeHeldMessage,
  account: ComposeAccountContext,
): ComposeFields {
  const { to, cc, subject } = replyAddressing(kind, held, account);
  const quote = held.bodyMarkdown
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return { to, cc, bcc: '', subject, markdown: `\n\n${quote}` };
}
