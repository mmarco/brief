import { useState } from 'react';
import {
  activeEditor$,
  rootEditor$,
  readOnly$,
  ButtonWithTooltip,
  useCellValue,
  iconComponentFor$,
} from '@mdxeditor/editor';
import { $createLinkNode, $isLinkNode, $toggleLink } from '@lexical/link';
import {
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  type LexicalEditor,
} from 'lexical';
import { ComposerLinkDialog } from './ComposerLinkDialog';
import { composerLinkAddress } from './linkAddress';

function captureLink(editor: LexicalEditor) {
  return editor.getEditorState().read(() => {
    const current = $getSelection();
    const selection = $isRangeSelection(current) ? current.clone() : null;
    const parent = selection?.anchor.getNode().getParent();
    const link = $isLinkNode(parent) && parent.is(selection?.focus.getNode().getParent() ?? null) ? parent : null;
    const label = link?.getTextContent() ?? selection?.getTextContent() ?? '';
    return {
      editor,
      selection,
      key: link?.getKey(),
      label,
      address: link?.getURL() ?? composerLinkAddress(label) ?? '',
      editing: !!link,
    };
  });
}

export function EmailLinkControl() {
  const active = useCellValue(activeEditor$);
  const root = useCellValue(rootEditor$);
  const readOnly = useCellValue(readOnly$);
  const icon = useCellValue(iconComponentFor$);
  const [snapshot, setSnapshot] = useState<ReturnType<typeof captureLink> | null>(null);

  function close(label?: string, href?: string) {
    if (!snapshot) return;
    const { editor, selection, key } = snapshot;
    setSnapshot(null);
    if (!editor.isEditable()) return;
    editor.update(
      () => {
        if (selection) $setSelection(selection.clone());
        else $getRoot().selectEnd();
        if (!label || !href) return;
        const link = key ? $getNodeByKey(key) : null;
        if ($isLinkNode(link)) {
          link.setURL(href);
          if (link.getTextContent() !== label) link.splice(0, link.getChildrenSize(), [$createTextNode(label)]);
          link.selectEnd();
        } else if (selection && !selection.isCollapsed() && selection.getTextContent() === label) {
          $toggleLink(href);
          const selected = $getSelection();
          if ($isRangeSelection(selected))
            selected.anchor.set(selected.focus.key, selected.focus.offset, selected.focus.type);
        } else {
          const node = $createLinkNode(href).append($createTextNode(label));
          $getSelection()?.insertNodes([node]);
          node.selectEnd();
        }
      },
      { discrete: true },
    );
    editor.focus();
  }

  return (
    <>
      <ButtonWithTooltip
        aria-label="Link"
        title="Link"
        disabled={readOnly}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          const editor = active ?? root;
          if (editor?.isEditable()) setSnapshot(captureLink(editor));
        }}
      >
        {icon('link')}
      </ButtonWithTooltip>
      {snapshot && <ComposerLinkDialog initial={snapshot} onCancel={() => close()} onSave={close} />}
    </>
  );
}
