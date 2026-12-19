import { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { insertMarkers, type ComposerMark, type MarkerDialect } from '../../../../shared/web/composerMarkers';
import {
  projectRichChat,
  replaceRichText,
  type RichMark,
  type RichRun,
  type RichChatProjection,
} from './richChatProjection';
import './richChatEditor.css';

export type RichChatEditorHandle = {
  focus: () => void;
  getRawSelection: () => { start: number; end: number };
  setRawSelection: (start: number, end?: number) => void;
};

function markClass(mark: RichMark): string {
  return mark ? `chat-rich-editor__${mark}` : '';
}

type EditorProps = {
  value: string;
  dialect: MarkerDialect;
  typingMark?: ComposerMark | null;
  onMarkConsumed?: () => void;
  onFormat?: (mark: ComposerMark) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (next: string, caret: number, composing: boolean) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
  onFocus?: () => void;
  onBlocked?: () => void;
};
const tags = {
  bold: 'strong',
  italic: 'em',
  strike: 'del',
  code: 'code',
  block: 'code',
  quote: 'span',
  link: 'span',
} as const;
function renderRun(run: RichRun) {
  const tag = run.mark ? tags[run.mark] : 'span';
  const node = document.createElement(tag);
  if (run.href) {
    // Keep the draft editable without navigating on a click.
    node.setAttribute('role', 'link');
    node.setAttribute('aria-label', run.text);
    node.title = run.href;
  }
  node.className = markClass(run.mark);
  node.textContent = run.text;
  return node;
}
function projectionNodes(projection: RichChatProjection) {
  const nodes = projection.runs.map(renderRun);
  // Give Chromium a final line box without adding characters to the draft.
  if (projection.visible.endsWith('\n')) nodes.push(document.createElement('br'));
  return nodes;
}

function editorSelection(root: React.RefObject<HTMLDivElement | null>, projection: RichChatProjection) {
  const visibleSelection = (): { start: number; end: number } => {
    const element = root.current;
    const selection = window.getSelection();
    if (
      !element ||
      !selection?.rangeCount ||
      !element.contains(selection.anchorNode) ||
      !element.contains(selection.focusNode)
    )
      return { start: projection.visible.length, end: projection.visible.length };
    const offset = (node: Node, within: number): number => {
      const range = document.createRange();
      range.selectNodeContents(element);
      range.setEnd(node, within);
      return range.toString().length;
    };
    const anchor = offset(selection.anchorNode!, selection.anchorOffset);
    const focus = offset(selection.focusNode!, selection.focusOffset);
    return { start: Math.min(anchor, focus), end: Math.max(anchor, focus) };
  };
  const setVisibleSelection = (start: number, end: number): void => {
    const element = root.current;
    if (!element) return;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const locate = (index: number): { node: Node; offset: number } => {
      let remaining = index,
        node: Node | null = walker.nextNode();
      while (node) {
        const length = node.textContent?.length ?? 0;
        if (remaining <= length) return { node, offset: remaining };
        remaining -= length;
        node = walker.nextNode();
      }
      return { node: element, offset: element.childNodes.length };
    };
    const first = locate(start);
    walker.currentNode = element;
    const last = locate(end);
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  const rawSelection = (): { start: number; end: number } => {
    const { start, end } = visibleSelection();
    return { start: projection.rawOffset(start), end: projection.rawOffset(end, start === end ? 'start' : 'end') };
  };
  const visibleOffset = (raw: number): number => {
    for (let index = 0; index <= projection.visible.length; index++)
      if (projection.rawOffset(index) >= raw) return index;
    return projection.visible.length;
  };

  return { visibleSelection, setVisibleSelection, rawSelection, visibleOffset };
}
function inputDifference(previous: string, nextVisible: string) {
  let start = 0;
  while (start < nextVisible.length && start < previous.length && nextVisible[start] === previous[start]) start++;
  let oldEnd = previous.length,
    newEnd = nextVisible.length;
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === nextVisible[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  return { start, end: oldEnd, text: nextVisible.slice(start, newEnd) };
}
function handleShortcut(
  event: KeyboardEvent<HTMLDivElement>,
  insertText: (text: string) => void,
  restore: (redo: boolean) => void,
  onFormat: EditorProps['onFormat'],
) {
  const modifier = event.metaKey || event.ctrlKey;
  if (!modifier) {
    if (event.key !== 'Enter') return false;
    event.preventDefault();
    insertText('\n');
    return true;
  }
  const key = event.key.toLowerCase();
  if (key === 'z') {
    event.preventDefault();
    restore(event.shiftKey);
    return true;
  }
  if (!onFormat || event.altKey) return false;
  if (key !== 'b' && key !== 'i') return false;
  event.preventDefault();
  onFormat(key === 'b' ? 'bold' : 'italic');
  return true;
}

function useDraftEdits(
  { value, dialect, onChange, onBlocked, typingMark, onMarkConsumed }: EditorProps,
  projection: RichChatProjection,
  writeProjection: () => void,
) {
  const pendingCaret = useRef<number | null>(null);
  const composing = useRef(false);
  const history = useRef<{ undo: string[]; redo: string[] }>({ undo: [], redo: [] });

  const restore = (redo: boolean) => {
    const from = redo ? history.current.redo : history.current.undo;
    const to = redo ? history.current.undo : history.current.redo;
    const previous = from.pop();
    if (previous !== undefined) {
      to.push(value);
      pendingCaret.current = projectRichChat(previous, dialect).visible.length;
      onChange(previous, previous.length, false);
    }
  };
  const commit = (next: string, caret: number, isComposing: boolean): void => {
    if (next === value) {
      writeProjection();
      return;
    }
    history.current.undo.push(value);
    if (history.current.undo.length > 100) history.current.undo.shift();
    history.current.redo = [];
    onChange(next, caret, isComposing);
  };
  const replace = (start: number, end: number, text: string): void => {
    const edit = replaceRichText(projection, start, end, text);
    if (!edit) {
      writeProjection();
      onBlocked?.();
      return;
    }
    if (typingMark && text.trim()) {
      const from = edit.caret - text.trimStart().length;
      const formatted = insertMarkers(edit.value, from, from + text.trim().length, typingMark, dialect);
      onMarkConsumed?.();
      pendingCaret.current = start + text.length;
      commit(formatted.body, formatted.caret, composing.current);
      return;
    }
    pendingCaret.current = start + text.length;
    commit(edit.value, edit.caret, composing.current);
  };

  return { replace, restore, pendingCaret, composing };
}

export const RichChatEditor = forwardRef<RichChatEditorHandle, EditorProps>(function RichChatEditor(props, ref) {
  const {
    value,
    dialect,
    label,
    placeholder,
    disabled,
    onFocus,
    onFormat,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
  } = props;
  const root = useRef<HTMLDivElement>(null);
  const projection = useMemo(() => projectRichChat(value, dialect), [value, dialect]);
  const { visibleSelection, setVisibleSelection, rawSelection, visibleOffset } = editorSelection(root, projection);
  const writeProjection = () => root.current?.replaceChildren(...projectionNodes(projection));
  const { replace, restore, pendingCaret, composing } = useDraftEdits(props, projection, writeProjection);
  useImperativeHandle(ref, () => ({
    focus: () => root.current?.focus(),
    getRawSelection: rawSelection,
    setRawSelection: (start, end = start) => setVisibleSelection(visibleOffset(start), visibleOffset(end)),
  }));
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const selection = window.getSelection();
    const held = selection?.anchorNode && element.contains(selection.anchorNode) ? visibleSelection().start : null;
    writeProjection();
    const caret = pendingCaret.current ?? held;
    if (caret !== null) setVisibleSelection(caret, caret);
    pendingCaret.current = null;
  }, [projection]);

  const insertText = (text: string): void => {
    const { start, end } = visibleSelection();
    replace(start, end, text);
  };
  const applyNativeInput = (): void => {
    const nextVisible = root.current?.textContent ?? '';
    if (nextVisible === projection.visible) return;

    const { start, end, text } = inputDifference(projection.visible, nextVisible);
    replace(start, end, text);
  };
  return (
    <div
      ref={root}
      className="chat-rich-editor"
      role="textbox"
      aria-label={label}
      aria-multiline="true"
      aria-disabled={disabled || undefined}
      contentEditable={!disabled}
      suppressContentEditableWarning
      data-placeholder={placeholder}
      onFocus={onFocus}
      onInput={() => {
        if (!composing.current) applyNativeInput();
      }}
      onBeforeInput={(event) => {
        if (
          (event.nativeEvent as InputEvent).inputType !== 'insertParagraph' &&
          (event.nativeEvent as InputEvent).inputType !== 'insertLineBreak'
        )
          return;
        event.preventDefault();
        insertText('\n');
      }}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return;
        insertText(text);
      }}
      onKeyDown={(event) => {
        if (composing.current || event.nativeEvent.isComposing) {
          onKeyDown?.(event);
          return;
        }
        if (!handleShortcut(event, insertText, restore, onFormat)) onKeyDown?.(event);
      }}
      onCompositionStart={() => {
        composing.current = true;
        onCompositionStart?.();
      }}
      onCompositionEnd={() => {
        composing.current = false;
        applyNativeInput();
        onCompositionEnd?.();
      }}
    ></div>
  );
});
