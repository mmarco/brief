import { Icon } from '../ui/Icon';
import { attachmentIcon } from './attachmentIcon';

interface Props {
  mimeType?: string | null;
  filename: string;
  size: number | null;
  disabled?: boolean | undefined;
  unavailableReason?: string | undefined;
  onActivate: (() => void) | undefined;
}

/** Presentation only: the source reader retains file authorization and actions. */
export function AttachmentFilenameButton({
  filename,
  mimeType,
  size,
  disabled,
  unavailableReason,
  onActivate,
}: Props): JSX.Element {
  return (
    <button
      type="button"
      className="reader-attachment"
      disabled={disabled || !onActivate}
      title={disabled || !onActivate ? (unavailableReason ?? 'File is not ready to open') : filename}
      onClick={(event) => {
        event.stopPropagation();
        onActivate?.();
      }}
    >
      {mimeType === undefined ? <span aria-hidden="true">↗</span> : <Icon name={attachmentIcon(mimeType)} size={16} />}{' '}
      <span>{filename}</span>
      {size !== null ? (
        <span className="reader-attachment__size"> · {size < 1024 ? `${size} B` : `${Math.ceil(size / 1024)} KB`}</span>
      ) : null}
    </button>
  );
}
