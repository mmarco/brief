/**
 * The dialogs Settings' actions open (Full Disk Access for Messages, keep-or-delete, Slack picker and free space), shared by Settings and first-run Setup so a connect started from either page runs the same
 * flow (self-contained-mac-install D6).
 */
import { FdaRequestModal } from '../FdaRequestModal.js';
import { DisconnectDialog } from '../DisconnectDialog.js';
import { SlackPickerDialog } from '../slack/SlackPickerDialog.js';
import { SlackFreeSpaceDialog } from '../slack/SlackFreeSpaceDialog.js';
import { connectorLabel } from '../../lib/connectorCopy.js';
import type { SettingsActions } from '../../lib/useSettingsActions.js';

export function SettingsDialogs({ actions }: { actions: SettingsActions }): JSX.Element {
  return (
    <>
      {actions.retention && (
        <DisconnectDialog
          key={actions.retention.key}
          source={actions.retention.source}
          label={connectorLabel(actions.retention.source)}
          account={
            actions.retention.accountLabel ?? actions.statuses.find((x) => x.id === actions.retention!.source)?.account
          }
          mode={actions.retention.mode}
          onRevoke={(url) => void actions.onRevoke(url)}
          pending={actions.retentionPending}
          onConfirm={(choice) => void actions.onRetentionConfirm(choice)}
          onCancel={() => {
            if (!actions.retentionPending) actions.setRetention(null);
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
          appBundlePath={actions.appBundlePath}
          onOpenSettings={() => void actions.onOpenFdaSettings()}
          onRestart={() => void actions.onRestartForFda()}
          onCancel={actions.onCancelFda}
        />
      )}
    </>
  );
}
