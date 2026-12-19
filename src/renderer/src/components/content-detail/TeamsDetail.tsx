/** A Microsoft Teams message in Content: its conversation and import details, then the body. */
import type { TeamsDetail } from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { DetailHeader, ImportDetails } from './DetailParts';
import '../../styles/document-event-readers.css';

const KIND = { direct: 'Chat', group: 'Group chat', meeting: 'Meeting chat', channel: 'Channel' } as const;

export function TeamsDetailView({ detail }: { detail: TeamsDetail }): JSX.Element {
  return (
    <article className="source-document-reader source-document-reader--teams">
      <DetailHeader
        source={detail.source}
        accountLabel={detail.accountLabel}
        context={detail.context}
        title={detail.conversation.name}
        timestamp={detail.timestamp}
      />
      <dl className="source-document-reader__facts" data-testid="teams-facts">
        <div>
          <dt>{KIND[detail.conversation.kind]}</dt>
          <dd>{detail.conversation.name}</dd>
        </div>
        <div>
          <dt>Direction</dt>
          <dd>{detail.direction === 'outgoing' ? 'Sent' : 'Received'}</dd>
        </div>
        {detail.parent !== null ? (
          <div>
            <dt>Thread</dt>
            <dd>Reply to a channel post</dd>
          </div>
        ) : null}
      </dl>
      <section className="source-document-reader__body" aria-label="Message">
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
