import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  addImportVisitor$,
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  CodeToggle,
  codeBlockPlugin,
  codeMirrorPlugin,
  defaultSvgIcons,
  diffSourcePlugin,
  DiffSourceToggleWrapper,
  headingsPlugin,
  type IconKey,
  InsertCodeBlock,
  InsertTable,
  InsertThematicBreak,
  linkPlugin,
  listsPlugin,
  ListsToggle,
  MDXEditor,
  type MDXEditorMethods,
  quotePlugin,
  realmPlugin,
  markdownProcessingError$,
  markdownSourceEditorValue$,
  markdown$,
  viewMode$,
  StrikeThroughSupSubToggles,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  UndoRedo,
} from '@mdxeditor/editor';
import { $createParagraphNode, $isRootNode } from 'lexical';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';
import type { Nodes as MarkdownNode } from 'mdast';
import { Icon } from '../ui/Icon';
import { COMPOSER_CONTROLS } from './ComposerControls';
import { EmailLinkControl } from './EmailLinkControl';
import { emailMarkdownIssue } from '../../../../shared/web/emailMarkdownPolicy';
import './emailCompose.css';

export interface EmailBodyEditorProps {
  markdown: string;
  /** Increment only when the parent intentionally replaces the editor's document. */
  externalVersion?: number;
  onChange: (markdown: string) => void;
  readOnly: boolean;
  error?: string | null;
  placeholder?: string | undefined;
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMdx);

/** Rich mode cannot safely round-trip these nodes; source mode keeps their exact text for correction. */
export function needsSourceMode(markdown: string): boolean {
  try {
    const pending: MarkdownNode[] = [parser.parse(markdown)];
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (emailMarkdownIssue(node)) return true;
      if ('children' in node) pending.push(...node.children);
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Material Symbols for every key the toolbar below, its menus, the link dialog and the table and
 * code-block editors ask for. Shared marks use the chat composers' icons.
 */
const MDX_ICONS: Partial<Record<IconKey, string>> = {
  undo: 'undo',
  redo: 'redo',
  format_bold: COMPOSER_CONTROLS.bold.icon,
  format_italic: COMPOSER_CONTROLS.italic.icon,
  strikeThrough: COMPOSER_CONTROLS.strike.icon,
  code: COMPOSER_CONTROLS.code.icon,
  format_list_bulleted: 'format_list_bulleted',
  format_list_numbered: 'format_list_numbered',
  link: COMPOSER_CONTROLS.link.icon,
  table: 'table',
  frame_source: COMPOSER_CONTROLS.block.icon,
  horizontal_rule: 'horizontal_rule',
  rich_text: 'text_fields',
  markdown: 'markdown',
  arrow_drop_down: 'arrow_drop_down',
  check: 'check',
  edit: 'edit',
  open_in_new: 'open_in_new',
  content_copy: 'content_copy',
  link_off: 'link_off',
  delete_small: 'delete',
  more_horiz: 'more_horiz',
  add_column: 'add_column_right',
  add_row: 'add_row_below',
  insert_col_left: 'add_column_left',
  insert_col_right: 'add_column_right',
  insert_row_above: 'add_row_above',
  insert_row_below: 'add_row_below',
  format_align_left: 'format_align_left',
  format_align_center: 'format_align_center',
  format_align_right: 'format_align_right',
};

/** Bundled icons for MDXEditor; a key the map does not name keeps MDXEditor's own inline SVG. */
export function mdxIconFor(name: IconKey): JSX.Element {
  const symbol = MDX_ICONS[name];
  return symbol ? <Icon name={symbol} size={20} className="email-body-editor__icon" /> : defaultSvgIcons[name];
}

const toolbarContents = (): JSX.Element => (
  <DiffSourceToggleWrapper options={['rich-text', 'source']}>
    <UndoRedo />
    <BlockTypeSelect />
    <BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
    <StrikeThroughSupSubToggles options={['Strikethrough']} />
    <CodeToggle />
    <ListsToggle options={['bullet', 'number']} />
    <EmailLinkControl />
    <InsertTable />
    <InsertCodeBlock />
    <InsertThematicBreak />
  </DiffSourceToggleWrapper>
);

// Blank Markdown lines do not create an editable paragraph before a leading quote.
// Keep an empty editor-only paragraph so initial root focus writes outside the original.
const replyParagraphPlugin = realmPlugin({
  init(realm) {
    realm.pub(addImportVisitor$, {
      testNode: 'blockquote',
      priority: 1,
      visitNode({ lexicalParent, actions }) {
        if ($isRootNode(lexicalParent) && lexicalParent.isEmpty()) lexicalParent.append($createParagraphNode());
        actions.nextVisitor();
      },
    });
  },
});

/** A failed rich import must leave the current source editable, including edits ahead of React state. */
const sourceRecoveryPlugin = realmPlugin({
  init(realm) {
    const recover = (): void => {
      queueMicrotask(() => {
        const error = realm.getValue(markdownProcessingError$);
        if (!error || realm.getValue(viewMode$) === 'source') return;
        realm.pubIn({
          [markdown$]: error.source,
          [markdownSourceEditorValue$]: error.source,
          [viewMode$]: 'source',
        });
      });
    };
    realm.sub(markdownProcessingError$, recover);
    realm.sub(viewMode$, (mode) => {
      if (mode === 'rich-text') recover();
    });
  },
});

export const EmailBodyEditor = forwardRef<MDXEditorMethods, EmailBodyEditorProps>(function EmailBodyEditor(
  { markdown, externalVersion = 0, onChange, readOnly, error, placeholder },
  forwardedRef,
): JSX.Element {
  const editor = useRef<MDXEditorMethods>(null);
  const lastEmitted = useRef<string | null>(null);
  const appliedExternalVersion = useRef(externalVersion);
  const [sourceFirst, setSourceFirst] = useState(() => needsSourceMode(markdown));
  useImperativeHandle(forwardedRef, () => editor.current!, [sourceFirst]);
  const plugins = useMemo(
    () => [
      headingsPlugin(),
      listsPlugin(),
      quotePlugin(),
      replyParagraphPlugin(),
      thematicBreakPlugin(),
      linkPlugin(),
      tablePlugin(),
      codeBlockPlugin({ defaultCodeBlockLanguage: 'txt' }),
      codeMirrorPlugin({ codeBlockLanguages: { txt: 'Plain text' } }),
      diffSourcePlugin({ viewMode: sourceFirst ? 'source' : 'rich-text' }),
      sourceRecoveryPlugin(),
      toolbarPlugin({ toolbarContents }),
    ],
    [sourceFirst],
  );

  useEffect(() => {
    // Parent state may trail several Lexical edits. Only an explicit replacement may write back into the editor.
    if (appliedExternalVersion.current === externalVersion) return;
    const source = needsSourceMode(markdown);
    if (source !== sourceFirst) {
      setSourceFirst(source);
      return;
    }
    appliedExternalVersion.current = externalVersion;
    lastEmitted.current = null;
    if (editor.current?.getMarkdown() !== markdown) editor.current?.setMarkdown(markdown);
  }, [markdown, externalVersion, sourceFirst]);

  return (
    <div className="email-body-editor" aria-invalid={error ? true : undefined}>
      <div className="email-body-editor__label" id="email-body-label">
        Message body
      </div>
      <div
        className="email-body-editor__surface"
        role="textbox"
        aria-label="Message body"
        aria-multiline="true"
        aria-readonly={readOnly}
        aria-describedby={error ? 'email-body-error' : undefined}
      >
        <MDXEditor
          key={sourceFirst ? 'source' : 'rich'}
          ref={editor}
          markdown={markdown}
          onChange={(next, initialMarkdownNormalize) => {
            if (initialMarkdownNormalize || next === markdown) return;
            lastEmitted.current = next;
            onChange(next);
          }}
          readOnly={readOnly}
          plugins={plugins}
          iconComponentFor={mdxIconFor}
          className="email-body-editor__mdx"
          placeholder={placeholder ?? null}
          contentEditableClassName="email-body-editor__content"
        />
      </div>
      {error ? (
        <p className="email-body-editor__error" id="email-body-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});
