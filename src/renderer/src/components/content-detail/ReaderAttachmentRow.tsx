import { useId, type ComponentProps, type ReactNode } from 'react';
import { Button } from '../ui/button';
import { AttachmentFilenameButton } from './AttachmentFilenameButton';
import { AttachmentSummary } from './DetailParts';

export interface ReaderAttachmentAction {
  key: string;
  label: string;
  onClick: () => void;
  disabled?: boolean | undefined;
  testId?: string | undefined;
}

interface Props extends ComponentProps<typeof AttachmentSummary> {
  attachmentId: string;
  filename: string;
  filenameAction: Omit<ComponentProps<typeof AttachmentFilenameButton>, 'filename' | 'size'>;
  feedback?: ReactNode;
  actions: readonly ReaderAttachmentAction[];
  progress?: string | undefined;
}

/** Presentation only. Source adapters retain availability, wording and stored-ID callbacks. */
export function ReaderAttachmentRow({
  attachmentId,
  filename,
  size,
  mimeType,
  bytes,
  state,
  filenameAction,
  feedback,
  actions,
  progress,
}: Props): JSX.Element {
  const filenameId = `${useId()}-${attachmentId}`;
  return (
    <li data-attachment-id={attachmentId} tabIndex={-1}>
      <span id={filenameId} className="reader-attachment-row__name">
        <AttachmentFilenameButton filename={filename} size={size} mimeType={mimeType ?? null} {...filenameAction} />
      </span>
      {/* Right after the filename in DOM and on screen, so reading and focus order match; it moves as one unit
          when it does not fit (reader.css). */}
      {actions.length ? (
        <div className="reader-attachment-row__actions">
          {actions.map((action) => (
            <Button
              key={action.key}
              variant="ghost"
              size="compact"
              type="button"
              aria-describedby={filenameId}
              disabled={action.disabled}
              data-testid={action.testId}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
      <AttachmentSummary mimeType={mimeType} size={size} bytes={bytes} state={state} />
      {feedback}
      {progress ? <span role="status">{progress}</span> : null}
    </li>
  );
}
