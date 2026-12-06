import { Button } from '../ui/button';
/**
 * An Obsidian note (add-obsidian-source): its folder, note date and where it
 * came from, times, context, tags, properties (invalid ones labelled), the
 * Markdown body, its links grouped by how they resolved, and a banner when
 * the note left its vault. A resolved wikilink opens the linked note's live
 * record (D103); no path is ever shown.
 */
import { brief } from '../../lib/brief.js';
import { useMemo, useState } from 'react';
import type {
  ObsidianDetail,
  ObsidianDetailLink,
  ObsidianDetailProperty,
} from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import type { WikilinkTargets } from '../markdown/MarkdownViewer.js';
import { DetailHeader, ImportDetails, Parties, type OnAttachment, ReaderSourceLink } from './DetailParts';
import '../../styles/document-event-readers.css';
import { ContentMedia } from './ContentMedia';
import { formatRecordDate } from '../../lib/listDate.js';

const DATE_SOURCE: Record<ObsidianDetail['dateSource'], string> = {
  property: 'from a date property',
  'inline-field': 'from an inline field',
  'file-name': 'from the file name',
  modified: 'the day it was last modified',
};
const CONTEXT: Record<ObsidianDetail['context'], string> = { work: 'Work', personal: 'Personal', ambiguous: 'Mixed' };
const GROUPS: Array<[ObsidianDetailLink['resolution'], string]> = [
  ['resolved', 'Linked notes and files'],
  ['unresolved', 'Not found in the vault'],
  ['ambiguous', 'More than one match'],
  ['excluded', 'Excluded in Obsidian'],
];

function propertyText(p: ObsidianDetailProperty): string {
  if (p.value === null) return '(empty)';
  if (Array.isArray(p.value))
    return p.value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ');
  return typeof p.value === 'object' ? JSON.stringify(p.value) : String(p.value);
}
const OPEN_UNAVAILABLE: Record<NonNullable<ObsidianDetail['openInObsidian']['reason']>, string> = {
  'not-installed': "Obsidian isn't installed on this Mac.",
  removed: 'This note is no longer in the vault.',
  'vault-unavailable': 'The vault is not available to Brief right now.',
};

/** Asks main to open this note in the Obsidian app; main builds the request from the stored note (D103). */
function OpenInObsidian({ detail }: { detail: ObsidianDetail }): JSX.Element {
  const [message, setMessage] = useState<string | null>(null);
  const { available, reason } = detail.openInObsidian;
  const open = async (): Promise<void> => {
    setMessage(null);
    try {
      const result = await brief().openInObsidian(detail.id);
      if (!result.ok) setMessage(result.error);
    } catch {
      setMessage('macOS could not open the note in Obsidian.');
    }
  };
  const button = (
    <Button
      type="button"
      disabled={!available}
      aria-describedby={available ? undefined : 'obsidian-open-reason'}
      onClick={() => void open()}
      data-testid="open-in-obsidian"
    >
      Open in Obsidian
    </Button>
  );
  return (
    <div className="content-detail__actions">
      {/* In the shared reader frame an available link is on the frame's first line; an unavailable one stays here with
          its reason (unify-inbox-reader-headers D1). */}
      {available ? (
        <ReaderSourceLink label="Open in Obsidian" onOpen={() => void open()} testId="open-in-obsidian">
          {button}
        </ReaderSourceLink>
      ) : (
        button
      )}
      {!available && reason ? (
        <span id="obsidian-open-reason" className="muted" data-testid="open-in-obsidian-reason">
          {OPEN_UNAVAILABLE[reason]}
        </span>
      ) : null}
      {message ? (
        <p role="alert" data-testid="open-in-obsidian-error">
          {message}
        </p>
      ) : null}
    </div>
  );
}

const linkLabel = (l: ObsidianDetailLink): string =>
  (l.embed ? 'Embedded: ' : '') + (l.display ?? (l.subpath ? `${l.target}#${l.subpath}` : l.target));

export function ObsidianDetailView({
  detail,
  onOpenRecord,
  onAttachment,
}: {
  detail: ObsidianDetail;
  onOpenRecord: (recordId: string) => void;
  onAttachment?: OnAttachment | undefined;
}): JSX.Element {
  // Only a live note's resolved links navigate, and only inside Brief.
  // A re-read returns new objects with the same links: their contents decide whether the targets changed,
  // so an equal re-read does not parse the body again. `bodyLinksKey` and `removed` stand for `detail` here.
  const bodyLinksKey = JSON.stringify(detail.bodyLinks);
  const removed = detail.removed !== null;
  const wikilinks = useMemo<WikilinkTargets | undefined>(
    () =>
      removed
        ? undefined
        : {
            resolved: new Map(detail.bodyLinks.map((l) => [l.index, { title: l.title }])),
            open: (index) => {
              const link = detail.bodyLinks.find((l) => l.index === index);
              if (link) onOpenRecord(link.recordId);
            },
          },
    [bodyLinksKey, removed, onOpenRecord],
  );
  const rows: Array<[string, string]> = [
    ['Folder', detail.folder || 'Vault root'],
    ['Note date', `${detail.noteDate} (${DATE_SOURCE[detail.dateSource]})`],
    ['Context', CONTEXT[detail.context]],
  ];
  return (
    <article className="source-document-reader source-document-reader--obsidian">
      <DetailHeader
        source={detail.source}
        accountLabel={detail.accountLabel}
        context={detail.context}
        title={detail.title || '(No title)'}
        timestamp={detail.timestamp}
        allDay
      />
      <div className="source-document-reader__facts">
        <Parties rows={rows} />
        {detail.tags.length ? (
          <p className="source-document-reader__tags" data-testid="obsidian-tags">
            {detail.tags.map((tag) => `#${tag}`).join('  ')}
          </p>
        ) : null}
        <OpenInObsidian detail={detail} />
      </div>
      {detail.removed ? (
        <p role="status" className="content-detail__notice content-detail__notice--warn" data-testid="obsidian-removed">
          {detail.removed.reason === 'excluded' ? 'Excluded in Obsidian' : 'No longer in the vault'} since{' '}
          {formatRecordDate(detail.removed.at, false)}. This is the last text Brief stored; Search and Ask no longer use
          it.
        </p>
      ) : null}
      {detail.propertiesState === 'invalid' ? (
        <p className="content-detail__notice content-detail__notice--warn" data-testid="obsidian-properties-invalid">
          This note's properties could not be read (invalid YAML). Its text is shown in full.
        </p>
      ) : null}
      {detail.properties.length ? (
        <details className="source-document-reader__properties" data-testid="obsidian-properties">
          <summary>Properties ({detail.properties.length})</summary>
          <dl className="content-inspector__participants">
            {detail.properties.map((p) => (
              <div key={p.name}>
                <dt>{p.name}</dt>
                <dd>
                  {propertyText(p)} <span className="muted">({p.type})</span>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      {/* Embedded images and videos, read from the vault while this detail is open (D104); the body keeps a labelled reference. */}
      {detail.links.some((l) => l.embed && l.file) ? (
        <ContentMedia
          recordId={detail.id}
          accountId={detail.accountId}
          fileState={`${detail.removed ? 'removed' : 'live'}:${detail.openInObsidian.reason ?? ''}`}
          onReveal={onAttachment ? (id) => onAttachment(id, 'reveal') : undefined}
        />
      ) : null}
      <section className="source-document-reader__body" aria-label="Note">
        <ContentBody
          bodyMd={detail.bodyMd}
          status={detail.bodyStatus}
          wikilinks={wikilinks}
          dialect={bodyDialect(detail.source, detail.bodyFormat)}
        />
      </section>
      {detail.links.length ? (
        <section className="source-document-reader__links" aria-label="Links" data-testid="obsidian-links">
          <h2>Linked notes and files</h2>
          {GROUPS.map(([resolution, heading]) => {
            const group = detail.links.filter((l) => l.resolution === resolution);
            if (!group.length) return null;
            return (
              <div key={resolution} data-testid={`obsidian-links-${resolution}`}>
                <h3>{heading}</h3>
                <ul>
                  {group.map((l, i) => (
                    <li key={i}>
                      {l.note && !detail.removed ? (
                        <button type="button" className="markdown-link" onClick={() => onOpenRecord(l.note!.recordId)}>
                          {linkLabel(l)}
                        </button>
                      ) : (
                        <span>
                          {linkLabel(l)}
                          {l.file ? ` (${l.file})` : ''}
                        </span>
                      )}
                      {l.origin === 'property' ? <span className="muted"> · in properties</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      ) : null}
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
