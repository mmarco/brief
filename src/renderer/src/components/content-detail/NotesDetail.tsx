/** An Apple Notes note: its folder and import details, then the body. */
import type { AppleNotesDetail } from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { DetailHeader, ImportDetails, OpenInSource, Parties } from './DetailParts';
import { formatRecordDate } from '../../lib/listDate';
import '../../styles/document-event-readers.css';

/** A stored timestamp reads as a date; any other value stays as stored. */
const factValue = (value: string): string => {
  const ms = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? formatRecordDate(ms, false) : value;
};

export function AppleNotesDetailView({
  detail,
  onOpenExternal,
}: {
  detail: AppleNotesDetail;
  onOpenExternal: (uri: string) => void;
}): JSX.Element {
  const documentFacts = detail.fields.filter((field) => /^(folder|created|modified|pinned)$/i.test(field.label));
  return (
    <article className="source-document-reader source-document-reader--notes">
      <DetailHeader
        source={detail.source}
        accountLabel={detail.accountLabel}
        context={detail.context}
        title={detail.title || '(No title)'}
        timestamp={detail.timestamp}
      />
      {documentFacts.length ? (
        <dl className="source-document-reader__facts" data-testid="notes-facts">
          {documentFacts.map((field, index) => (
            <div key={`${field.label}-${index}`}>
              <dt>{field.label}</dt>
              <dd>{factValue(field.value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {detail.participants.length ? (
        <section
          className="source-document-reader__participants"
          data-testid="notes-participants"
          aria-label="Participants"
        >
          <Parties rows={detail.participants.map((name) => ['Participant', name])} />
        </section>
      ) : null}
      <OpenInSource uri={detail.deepLinkUri} source={detail.source} onOpen={onOpenExternal} />
      <section className="source-document-reader__body" aria-label="Note">
        <ContentBody
          bodyMd={detail.bodyMd}
          status={detail.bodyStatus}
          dialect={bodyDialect(detail.source, detail.bodyFormat)}
        />
      </section>
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
