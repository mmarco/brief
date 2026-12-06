/**
 * The dialogs Settings' actions open (explainer, Full Disk Access, keep-or-delete, WhatsApp pairing, Slack sign-in,
 * picker and free space), shared by Settings and first-run Setup so a connect started from either page runs the same
 * flow (self-contained-mac-install D6).
 */
import { ExplainerModal } from '../ExplainerModal.js';
import { FdaRequestModal } from '../FdaRequestModal.js';
import { DisconnectDialog } from '../DisconnectDialog.js';
import { WhatsappPairDialog } from '../whatsapp/WhatsappPairDialog.js';
import { SlackSignInDialog } from '../slack/SlackSignInDialog.js';
import { SlackPickerDialog } from '../slack/SlackPickerDialog.js';
import { SlackFreeSpaceDialog } from '../slack/SlackFreeSpaceDialog.js';
import { connectorLabel } from '../../lib/connectorCopy.js';
import { rendererPlatform } from '../../lib/platform.js';
import { isExplainerConnector, type SettingsActions } from '../../lib/useSettingsActions.js';

export function SettingsDialogs({ actions }: { actions: SettingsActions }): JSX.Element {
  return (
    <>
      {actions.pendingContactsConnect && isExplainerConnector(actions.pendingContactsConnect) && (
        <ExplainerModal
          connectorId={actions.pendingContactsConnect}
          onContinue={() => void actions.onContinueExplainer()}
          onCancel={actions.onCancelExplainer}
        />
      )}
      {actions.retention && (
        <DisconnectDialog
          key={actions.retention.key}
          source={actions.retention.source}
          label={connectorLabel(actions.retention.source)}
          account={
            actions.retention.accountLabel ?? actions.statuses.find((x) => x.id === actions.retention!.source)?.account
          }
          mode={actions.retention.mode}
          slackSignsOut={
            actions.retention.source === 'slack'
              ? (actions.statuses
                  .find((x) => x.id === 'slack')
                  ?.accounts?.find((a) => a.id === actions.retention!.accountId)?.slack?.signsOut ?? null)
              : undefined
          }
          microsoftAccountType={
            actions.retention.source === 'outlook-mail'
              ? actions.statuses
                  .find((x) => x.id === 'outlook-mail')
                  ?.accounts?.find((a) => a.id === actions.retention!.accountId)?.microsoft?.accountType
              : undefined
          }
          revokeUrl={actions.retention.revokeUrl}
          onRevoke={(url) => void actions.onRevoke(url)}
          pending={actions.retentionPending}
          onConfirm={(choice) => void actions.onRetentionConfirm(choice)}
          onCancel={() => {
            if (!actions.retentionPending) actions.setRetention(null);
          }}
        />
      )}
      {actions.whatsappPairing && (
        <WhatsappPairDialog
          relink={actions.whatsappPairing.relink}
          onCancel={() => {
            void actions.onCancelConnect('whatsapp');
            actions.setWhatsappPairing(null);
          }}
          onClose={() => actions.setWhatsappPairing(null)}
        />
      )}
      {actions.slackSignIn && (
        <SlackSignInDialog
          workspace={actions.slackSignIn.workspace}
          user={actions.slackSignIn.user}
          platform={rendererPlatform()}
          onStart={(signInId, via) => actions.startSlackSignIn(signInId, via)}
          onCancel={() => {
            void actions.onCancelConnect('slack');
            actions.setSlackSignIn(null);
          }}
          onClose={() => actions.setSlackSignIn(null)}
          onDone={(accountId, workspace) => {
            // The picker opens before any history is read (spec: Successful sign-in).
            actions.setSlackPicker({
              accountId,
              workspace: workspace ?? actions.slackSignIn?.workspace ?? 'this workspace',
            });
            actions.setSlackSignIn(null);
          }}
        />
      )}
      {actions.slackPicker && (
        <SlackPickerDialog
          key={actions.slackPicker.accountId}
          accountId={actions.slackPicker.accountId}
          workspace={actions.slackPicker.workspace}
          onClose={() => actions.setSlackPicker(null)}
          onSaved={() => void actions.refresh()}
        />
      )}
      {actions.slackFreeSpace && (
        <SlackFreeSpaceDialog
          workspace={actions.slackFreeSpace.workspace}
          reclaim={actions.slackFreeSpace.reclaim}
          pending={actions.slackFreeing}
          onConfirm={() => void actions.onSlackFreeSpaceConfirm()}
          onCancel={() => {
            if (!actions.slackFreeing) actions.setSlackFreeSpace(null);
          }}
        />
      )}
      {actions.pendingFdaConnect && (
        <FdaRequestModal
          triggeringConnector={actions.pendingFdaConnect}
          appBundlePath={actions.appBundlePath}
          onOpenSettings={() => void actions.onOpenFdaSettings()}
          onRestart={() => void actions.onRestartForFda()}
          onCancel={actions.onCancelFda}
        />
      )}
    </>
  );
}
