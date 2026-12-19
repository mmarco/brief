import { ComposerLinkDialog } from '../compose/ComposerLinkDialog';
import { composerLinkAddress } from '../compose/linkAddress';
import { projectRichChat } from './richChatProjection';

type Range = { start: number; end: number };

export function prepareChatLink(body: string, selection: Range) {
  const { start, end } = selection;
  const existing = projectRichChat(body, 'slack').runs.find(
    (run) => run.href && start >= run.rawStart && end <= run.rawEnd,
  );
  const text = body.slice(start, end);
  return {
    body,
    editing: !!existing,
    selection,
    from: existing ? existing.rawStart - 1 : start,
    to: existing?.href ? existing.rawEnd + existing.href.length + 3 : end,
    label: existing?.text ?? text,
    address: existing?.href ?? composerLinkAddress(text) ?? '',
  };
}

export function ChatLinkDialog({
  initial,
  onCancel,
  onSave,
}: {
  initial: ReturnType<typeof prepareChatLink>;
  onCancel: () => void;
  onSave: (replacement: string) => void;
}) {
  return (
    <ComposerLinkDialog
      initial={initial}
      onCancel={onCancel}
      onSave={(label, href) => onSave('[' + label + '](' + href + ')')}
    />
  );
}
