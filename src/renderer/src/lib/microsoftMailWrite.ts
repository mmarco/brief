import type { ConnectorState } from '../../../shared/web/types';
import type { MailWriteConsentState } from '../../../shared/web/microsoft';

type Account = NonNullable<ConnectorState['accounts']>[number];
const LABELS: Record<MailWriteConsentState, string> = {
  'not-enabled': 'Sending is not enabled',
  granted: 'Sending enabled',
  'admin-approval-needed': 'Sending needs administrator approval',
  'reconnect-needed': 'Reconnect to enable sending',
  'permission-missing': 'Sending permission is missing',
};
export function microsoftMailWriteView(account: Pick<Account, 'id' | 'state' | 'microsoft'>): {
  state: MailWriteConsentState;
  label: string;
  action: 'enable' | 'copy-approval' | null;
} | null {
  if (!account.id || !['connected', 'importing', 'interrupted'].includes(account.state)) return null;
  const state = account.microsoft?.mailWrite ?? 'not-enabled';
  return {
    state,
    label: LABELS[state],
    action: state === 'granted' ? null : state === 'admin-approval-needed' ? 'copy-approval' : 'enable',
  };
}
