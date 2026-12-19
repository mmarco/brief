import { brief } from '../../lib/brief.js';
import { useMemo } from 'react';
import { Button } from '../ui/button';
import { Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription, DialogClose } from '../ui/dialog';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import type { Root } from 'hast';
import { TOAST_EVENT, type ToastDetail } from '../../lib/openInSource.js';
import { CitePill } from '../ask/AnswerPresentation.js';
import { citationHref, protectCitations, type MarkdownCitations } from './citations.js';
import { markdownPlugins } from './markdown.js';
import { sourceBodyMarkdown, type BodyDialect } from '../../../../shared/web/sourceBody/index.js';
import type { SourceEmojiMap } from '../../../../shared/web/sourceEmoji.js';
import { remarkSourceEmoji, SourceEmojiImage } from './sourceEmoji.js';
import { ContactProfileHover } from '../ContactProfileHover.js';
import { tagAnswerContacts, type AnswerContact } from './contactTags.js';

async function openMarkdownLink(uri: string): Promise<void> {
  try {
    await brief().openExternal(uri);
  } catch {
    const detail: ToastDetail = { message: `Could not open ${uri}` };
    window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail }));
  }
}

/** Library URL filtering plus an absolute HTTPS requirement; main remains authoritative. */
function externalLink(href: string | undefined): boolean {
  if (!href || defaultUrlTransform(href) !== href) return false;
  try {
    return new URL(href).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Elements that read nothing from the document. Each keeps one component identity across parses, so a new parse
 * (a re-read, new link targets, a streaming answer) keeps their DOM nodes and a focused code block or table.
 */
const documentIndependentComponents = {
  a: ({ href, children }) =>
    externalLink(href) ? (
      <button className="markdown-link" type="button" title={href} onClick={() => void openMarkdownLink(href!)}>
        {children}
      </button>
    ) : (
      <span>{children}</span>
    ),
  pre: ({ children }) => (
    <pre tabIndex={0} aria-label="Code block">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="markdown-table" tabIndex={0} role="region" aria-label="Markdown table">
      <table>{children}</table>
    </div>
  ),
} satisfies Components;

/** Messages and answers can contain HTTP addresses. Keep the original visible and never send it to the shell. */
export function httpsAlternative(href: string | undefined): string | null {
  if (!href || !/^http:\/\//i.test(href) || defaultUrlTransform(href) !== href) return null;
  try {
    const url = new URL(href);
    if (url.username || url.password) return null;
    url.protocol = 'https:';
    return url.href;
  } catch {
    return null;
  }
}

export function HttpLinkReview({ address, alternative }: { address: string; alternative: string }) {
  return (
    <DialogContent>
      <DialogTitle>Open the HTTPS version?</DialogTitle>
      <DialogDescription>Brief can only open secure web links. The original address uses HTTP.</DialogDescription>
      <p style={{ overflowWrap: 'anywhere', userSelect: 'text' }}>{address}</p>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <DialogClose asChild>
          <Button variant="secondary" type="button">
            Cancel
          </Button>
        </DialogClose>
        <DialogClose asChild>
          <Button type="button" onClick={() => void openMarkdownLink(alternative)}>
            Open HTTPS version
          </Button>
        </DialogClose>
      </div>
    </DialogContent>
  );
}

const SourceLink: NonNullable<Components['a']> = (props) => {
  const alternative = httpsAlternative(props.href);
  if (!alternative) return documentIndependentComponents.a(props);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button className="markdown-link" type="button" title={props.href}>
          {props.children}
        </button>
      </DialogTrigger>
      <HttpLinkReview address={props.href!} alternative={alternative} />
    </Dialog>
  );
};

/**
 * A live Obsidian note's resolved wikilinks (D97, D103): the body link number
 * the grammar gives each wikilink and embed, mapped to the note it opens.
 * Only the live Content reader passes this; saved copies and Ask answers never
 * do, so their wikilinks stay labels.
 */
export interface WikilinkTargets {
  resolved: ReadonlyMap<number, { title: string }>;
  open(index: number): void;
}

/**
 * react-markdown is synchronous: the adapter collects precisely the chips rendered in this pass.
 * A `dialect` marks a source body: its text is converted to display Markdown
 * first, and each line break shows (preserve-source-formatting D4). No dialect
 * is an Ask answer, which renders as standard Markdown.
 */
export function renderMarkdownDocument(
  text: string,
  citations?: MarkdownCitations,
  wikilinks?: WikilinkTargets,
  dialect?: BodyDialect,
  emoji?: SourceEmojiMap,
  contacts?: readonly AnswerContact[],
) {
  // A record's saved custom emoji (add-slack-custom-emoji-images D6). With no map, nothing changes.
  const hasEmoji = emoji !== undefined && Object.keys(emoji).length > 0;
  const markdown = dialect === undefined ? text : sourceBodyMarkdown(text, dialect);
  const adapter = citations ? protectCitations(markdown, citations) : undefined;
  const content = ReactMarkdown({
    children: adapter?.text ?? markdown,
    remarkPlugins: hasEmoji ? [...markdownPlugins(dialect), remarkSourceEmoji(emoji)] : markdownPlugins(dialect),
    rehypePlugins:
      adapter || contacts?.length
        ? [
            () => (tree: Root) => {
              adapter?.transform(tree);
              if (contacts?.length) tagAnswerContacts(tree, contacts);
            },
          ]
        : [],
    skipHtml: true,
    disallowedElements: ['img'],
    components: {
      ...documentIndependentComponents,
      a: SourceLink,
      span: ({ node, children }) => {
        const contactId = node?.properties.briefContact;
        const contact = typeof contactId === 'string' ? contacts?.find(({ id }) => id === contactId) : undefined;
        if (contact) return <ContactProfileHover contacts={[contact]}>{children}</ContactProfileHover>;
        const emojiName = node?.properties.briefEmoji;
        if (typeof emojiName === 'string') {
          const found = emoji && Object.hasOwn(emoji, emojiName) ? emoji[emojiName] : undefined;
          return found ? <SourceEmojiImage name={emojiName} emoji={found} /> : <span>{children}</span>;
        }
        const link = node?.properties.briefWikilink;
        if (typeof link === 'number') {
          const embed = node?.properties.briefEmbed === true;
          const target = wikilinks?.resolved.get(link);
          return target ? (
            <button
              className="markdown-link wikilink"
              type="button"
              title={`Open note ${target.title}`}
              onClick={() => wikilinks!.open(link)}
            >
              {children}
            </button>
          ) : (
            <span className={embed ? 'wikiembed' : 'wikilink'}>{children}</span>
          );
        }
        const number = node?.properties.briefCitation;
        const id = typeof number === 'number' ? adapter?.order[number - 1] : undefined;
        return id !== undefined && citations ? (
          <CitePill
            citationId={id}
            number={Number(number)}
            title={citations.titleById.get(id)!}
            href={citationHref(id, citations.hrefById)}
          />
        ) : (
          <span>{children}</span>
        );
      },
    },
  });
  return { content, cited: adapter?.order ?? [] };
}
export type MarkdownDocument = ReturnType<typeof renderMarkdownDocument>;
export function useMarkdownDocument(
  text: string,
  citations?: MarkdownCitations,
  wikilinks?: WikilinkTargets,
  contacts?: readonly AnswerContact[],
): MarkdownDocument {
  // Ask recreates its branch maps on each delta, including for older answers.
  // Their contents authorize this document; fresh Map identities do not.
  const citationKey = citations
    ? JSON.stringify([
        citations.streaming,
        [...citations.titleById],
        citations.hrefById ? [...citations.hrefById] : null,
      ])
    : null;
  const contactKey = contacts ? JSON.stringify(contacts) : null;
  return useMemo(
    () => renderMarkdownDocument(text, citations, wikilinks, undefined, undefined, contacts),
    [text, citationKey, wikilinks, contactKey],
  );
}
export function MarkdownViewer({
  text,
  document,
  wikilinks,
  className = '',
  dialect,
  emoji,
}: {
  text?: string;
  document?: MarkdownDocument;
  wikilinks?: WikilinkTargets | undefined;
  className?: string;
  /** How a source body is read. Omit it for an Ask answer. A prepared `document` ignores it. */
  dialect?: BodyDialect | undefined;
  /** The record's saved custom emoji. Only a live source body passes it; an Ask answer and a saved copy never do. */
  emoji?: SourceEmojiMap | undefined;
}): JSX.Element {
  // A read returns a new map object each time; its contents decide whether the document is the same.
  const emojiKey = emoji ? JSON.stringify(emoji) : '';
  const parsed = useMemo(
    () => document ?? renderMarkdownDocument(text ?? '', undefined, wikilinks, dialect, emoji),
    // `emojiKey` stands for `emoji` in the dependencies.
    [document, text, wikilinks, dialect, emojiKey],
  );
  return (
    <div className={`markdown-viewer ${className}`} data-dialect={document ? undefined : dialect}>
      {parsed.content}
    </div>
  );
}
